import json
import subprocess
from pathlib import Path

import bpy
import gpu
from bpy.app.handlers import persistent
from bpy_extras.io_utils import ImportHelper
from gpu_extras.batch import batch_for_shader
from mathutils import Vector

from .live import Watch


class Overlay:
    def __init__(self, geometry):
        self.name, self.status, self.lines = geometry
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
watch = None
watch_status = None


def solver_path():
    solver = Path(__file__).with_name('kexedit-path')
    # Blender's ZIP extraction can discard executable bits.
    if not solver.stat().st_mode & 0o100:
        solver.chmod(0o755)
    return solver


def solve(name, path):
    try:
        proc = subprocess.run([solver_path(), path], capture_output=True,
                              encoding='utf-8', check=True, timeout=30)
    except subprocess.CalledProcessError as error:
        raise ValueError(error.stderr.strip() or str(error)) from error
    except subprocess.TimeoutExpired as error:
        raise ValueError('Ride solve timed out') from error
    return geometry(name, json.loads(proc.stdout))


def geometry(name, result):
    status = f"{result['endReason']} at tick {result['endTick']}"
    # Right-handed Y-up, -Z forward to Blender Z-up, +Y forward.
    lines = {int(rgb): [(x, -z, y) for x, y, z in points]
             for rgb, points in result['lines'].items()}
    return name, status, lines


def poll_watch():
    global overlay, watch_status
    update = watch.poll()
    if update is not None:
        watch_status, result = update
        overlay = Overlay(result) if result is not None else None
        redraw(bpy.context)
    return 0.01 if watch_status == 'Updating' else 0.1


def stop_watch():
    global watch, watch_status
    if watch is not None:
        watch.close()
        bpy.app.timers.unregister(poll_watch)
        watch = watch_status = None


def redraw(context):
    for window in context.window_manager.windows:
        for area in window.screen.areas:
            if area.type == 'VIEW_3D':
                area.tag_redraw()


@persistent
def reset(_):
    global overlay
    stop_watch()
    overlay = None


def draw():
    if overlay:
        overlay.draw()


class KEXEDIT_OT_open(bpy.types.Operator, ImportHelper):
    bl_idname = 'kexedit.open_path'
    bl_label = 'Open KexEdit Ride'
    filename_ext = '.kex'
    filter_glob: bpy.props.StringProperty(default='*.kex;*.ride.json', options={'HIDDEN'})

    def execute(self, context):
        global overlay
        path = Path(bpy.path.abspath(self.filepath)).absolute()
        try:
            snapshot = solve(path.name, path)
        except (OSError, ValueError) as error:
            self.report({'ERROR'}, str(error))
            return {'CANCELLED'}
        stop_watch()
        overlay = Overlay(snapshot)
        redraw(context)
        if not overlay.lines:
            self.report({'WARNING'}, overlay.status)
        return {'FINISHED'}


class KEXEDIT_OT_follow(bpy.types.Operator):
    bl_idname = 'kexedit.follow_host'
    bl_label = 'Follow Host'

    @classmethod
    def poll(cls, context):
        return bool(context.window_manager.kexedit_socket)

    def execute(self, context):
        global watch, watch_status
        target = str(Path(bpy.path.abspath(context.window_manager.kexedit_socket)).absolute())
        try:
            name = Path(target).name
            following = Watch(target, solver_path(), lambda result: geometry(name, result))
        except OSError as error:
            self.report({'ERROR'}, str(error))
            return {'CANCELLED'}
        reset(None)
        watch = following
        watch_status = 'Connecting'
        bpy.app.timers.register(poll_watch)
        redraw(context)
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
        host = layout.column(align=True)
        host.prop(context.window_manager, 'kexedit_socket', text='Socket')
        host.operator('kexedit.follow_host')
        if watch:
            host.label(text=f'{watch_status}: {Path(watch.target).name}')
        if overlay:
            layout.label(text='Read-only overlay', icon='HIDE_OFF')
            if not watch:
                layout.label(text=overlay.name)
            layout.label(text=overlay.status)
            layout.label(text='Red: right     Green: up')
            if not context.space_data.overlay.show_overlays:
                layout.label(text='Viewport overlays hidden', icon='INFO')
        if overlay or watch:
            row = layout.row(align=True)
            row.operator('kexedit.frame_path', text='Fit Path')
            row.operator('kexedit.clear_path', text='Clear')


classes = (KEXEDIT_OT_open, KEXEDIT_OT_follow, KEXEDIT_OT_clear, KEXEDIT_OT_frame, KEXEDIT_PT_path)


def register():
    global handle
    for cls in classes:
        bpy.utils.register_class(cls)
    bpy.types.WindowManager.kexedit_socket = bpy.props.StringProperty(
        name='Host Socket', options={'SKIP_SAVE'})
    bpy.app.handlers.load_pre.append(reset)
    bpy.app.handlers.exit_pre.append(reset)
    handle = bpy.types.SpaceView3D.draw_handler_add(draw, (), 'WINDOW', 'POST_VIEW')


def unregister():
    bpy.types.SpaceView3D.draw_handler_remove(handle, 'WINDOW')
    bpy.app.handlers.load_pre.remove(reset)
    bpy.app.handlers.exit_pre.remove(reset)
    reset(None)
    del bpy.types.WindowManager.kexedit_socket
    for cls in reversed(classes):
        bpy.utils.unregister_class(cls)
