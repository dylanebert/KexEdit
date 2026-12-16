import json
import subprocess
from pathlib import Path

import bpy
import gpu
from bpy.app.handlers import persistent
from bpy_extras.io_utils import ImportHelper
from gpu_extras.batch import batch_for_shader
from mathutils import Vector


class Overlay:
    def __init__(self, path, result):
        self.name = path.name
        self.status = f"{result['endReason']} at tick {result['endTick']}"
        # Right-handed Y-up, -Z forward to Blender Z-up, +Y forward.
        self.lines = {int(rgb): [(x, -z, y) for x, y, z in points]
                      for rgb, points in result['lines'].items()}
        self.batches = []

    def draw(self):
        if not bpy.context.space_data.overlay.show_overlays:
            return
        if not self.batches:
            self.shader = gpu.shader.from_builtin('POLYLINE_UNIFORM_COLOR')
            for rgb, points in self.lines.items():
                color = tuple(byte / 255 for byte in rgb.to_bytes(3, 'big')) + (1,)
                batch = batch_for_shader(self.shader, 'LINES', {'pos': points})
                self.batches.append((color, batch))
        self.shader.bind()
        self.shader.uniform_float('viewportSize', gpu.state.viewport_get()[2:])
        self.shader.uniform_float('lineWidth', 2.0)
        for color, batch in self.batches:
            self.shader.uniform_float('color', color)
            batch.draw(self.shader)


overlay = None
handle = None


def redraw(context):
    for window in context.window_manager.windows:
        for area in window.screen.areas:
            if area.type == 'VIEW_3D':
                area.tag_redraw()


@persistent
def reset(_):
    global overlay
    overlay = None


def draw():
    if overlay:
        overlay.draw()


class KEXEDIT_OT_open(bpy.types.Operator, ImportHelper):
    bl_idname = 'kexedit.open_path'
    bl_label = 'Open KexEdit Ride'
    filename_ext = '.json'
    filter_glob: bpy.props.StringProperty(default='*.ride.json', options={'HIDDEN'})

    def execute(self, context):
        global overlay
        path = Path(bpy.path.abspath(self.filepath)).absolute()
        solver = Path(__file__).with_name('kexedit-path')
        reset(None)
        redraw(context)
        try:
            # Blender's ZIP extraction can discard executable bits.
            if not solver.stat().st_mode & 0o100:
                solver.chmod(0o755)
            proc = subprocess.run([solver, path], capture_output=True, text=True, check=True)
            overlay = Overlay(path, json.loads(proc.stdout))
        except subprocess.CalledProcessError as error:
            self.report({'ERROR'}, error.stderr.strip() or str(error))
            return {'CANCELLED'}
        except (OSError, ValueError) as error:
            self.report({'ERROR'}, str(error))
            return {'CANCELLED'}
        if not overlay.lines:
            self.report({'WARNING'}, overlay.status)
        return {'FINISHED'}


class KEXEDIT_OT_clear(bpy.types.Operator):
    bl_idname = 'kexedit.clear_path'
    bl_label = 'Clear KexEdit Path'

    def execute(self, context):
        reset(None)
        redraw(context)
        return {'FINISHED'}


class KEXEDIT_OT_frame(bpy.types.Operator):
    bl_idname = 'kexedit.frame_path'
    bl_label = 'Fit KexEdit Path'

    @classmethod
    def poll(cls, context):
        return bool(overlay and overlay.lines and context.area and context.area.type == 'VIEW_3D')

    def execute(self, context):
        axes = list(zip(*(point for points in overlay.lines.values() for point in points)))
        low, high = (Vector([fn(axis) for axis in axes]) for fn in (min, max))
        space = context.space_data
        region = next(r for r in context.area.regions if r.type == 'WINDOW')
        view = space.region_3d
        if view.view_perspective == 'CAMERA':
            view.view_perspective = 'PERSP'
        view.view_location = (low + high) / 2
        aspect = max(region.width, region.height) / min(region.width, region.height)
        radius = (high - low).length / 2
        # Include the sphere's depth even at wide viewport lens angles.
        view.view_distance = radius * (1 + (aspect * space.lens / 30) ** 2) ** 0.5
        near = view.view_distance - radius
        far = view.view_distance + radius
        if space.clip_end <= far:
            space.clip_end = far * 1.01
        if space.clip_start >= near:
            space.clip_start = near * 0.99
        return {'FINISHED'}


class KEXEDIT_PT_path(bpy.types.Panel):
    bl_label = 'KexEdit Path'
    bl_space_type = 'VIEW_3D'
    bl_region_type = 'UI'
    bl_category = 'KexEdit'

    def draw(self, context):
        layout = self.layout
        layout.operator('kexedit.open_path', icon='FILE_FOLDER')
        if overlay:
            layout.label(text='Read-only overlay', icon='HIDE_OFF')
            layout.label(text=overlay.name)
            layout.label(text=overlay.status)
            layout.label(text='Red: right     Green: up')
            if not context.space_data.overlay.show_overlays:
                layout.label(text='Viewport overlays hidden', icon='INFO')
            row = layout.row(align=True)
            row.operator('kexedit.frame_path', text='Fit Path')
            row.operator('kexedit.clear_path', text='Clear')


classes = (KEXEDIT_OT_open, KEXEDIT_OT_clear, KEXEDIT_OT_frame, KEXEDIT_PT_path)


def register():
    global handle
    for cls in classes:
        bpy.utils.register_class(cls)
    bpy.app.handlers.load_pre.append(reset)
    handle = bpy.types.SpaceView3D.draw_handler_add(draw, (), 'WINDOW', 'POST_VIEW')


def unregister():
    bpy.types.SpaceView3D.draw_handler_remove(handle, 'WINDOW')
    bpy.app.handlers.load_pre.remove(reset)
    reset(None)
    for cls in reversed(classes):
        bpy.utils.unregister_class(cls)
