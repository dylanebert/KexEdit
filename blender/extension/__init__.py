import struct
from pathlib import Path

import bpy
import gpu
from bpy.app.handlers import persistent
from bpy_extras.io_utils import ImportHelper
from mathutils import Vector

from .live import Watch, reap_workers


class Overlay:
    def __init__(self, geometry):
        self.name, self.status, self.lines = geometry
        self.batches = []

    def prepare_batches(self):
        self.shader = gpu.shader.from_builtin('POLYLINE_UNIFORM_COLOR')
        fmt = gpu.types.GPUVertFormat()
        pos = fmt.attr_add(id='pos', comp_type='F32', len=3, fetch_mode='FLOAT')
        for rgb, points in self.lines.items():
            color = tuple(byte / 255 for byte in rgb.to_bytes(3, 'big')) + (1,)
            count = len(points) // 12
            vertices = gpu.types.GPUVertBuf(fmt, count)
            vertices.attr_fill(pos, points.cast('f', shape=(count, 3)))
            batch = gpu.types.GPUBatch(type='LINES', buf=vertices)
            self.batches.append((color, batch))

    def draw(self):
        if not self.lines or not bpy.context.space_data.overlay.show_overlays:
            return
        if not self.batches:
            self.prepare_batches()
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


def poll_watch():
    global overlay, watch_status
    update = watch.poll()
    if update is not None:
        watch_status, result = update
        overlay = Overlay(result) if result is not None else None
        redraw(bpy.context)
    if watch.closed:
        schedule_reap()
        return None
    return 0.01 if watch_status == 'Updating' else 0.1


def schedule_reap():
    if not bpy.app.timers.is_registered(reap_workers) and reap_workers() is not None:
        bpy.app.timers.register(reap_workers, first_interval=0.1, persistent=True)


def stop_watch():
    global watch, watch_status
    if watch is not None:
        watch.close()
        if bpy.app.timers.is_registered(poll_watch):
            bpy.app.timers.unregister(poll_watch)
        watch = watch_status = None
        schedule_reap()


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
        global watch, watch_status
        path = Path(bpy.path.abspath(self.filepath)).absolute()
        reset(None)
        watch = Watch(path)
        watch_status = 'Updating'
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
        low = [float('inf')] * 3
        high = [-float('inf')] * 3
        for points in overlay.lines.values():
            for point in struct.iter_unpack('=3f', points):
                for i, value in enumerate(point):
                    low[i] = min(low[i], value)
                    high[i] = max(high[i], value)
        low, high = Vector(low), Vector(high)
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
        if watch:
            layout.label(text=watch.target.name)
            if not overlay:
                layout.label(text=watch_status)
        if overlay:
            layout.label(text='Read-only overlay', icon='HIDE_OFF')
            layout.label(text=overlay.status)
            layout.label(text='Red: right     Green: up')
            if not context.space_data.overlay.show_overlays:
                layout.label(text='Viewport overlays hidden', icon='INFO')
        if overlay or watch:
            row = layout.row(align=True)
            row.operator('kexedit.frame_path', text='Fit Path')
            row.operator('kexedit.clear_path', text='Clear')


classes = (KEXEDIT_OT_open, KEXEDIT_OT_clear, KEXEDIT_OT_frame, KEXEDIT_PT_path)


def register():
    global handle
    for cls in classes:
        bpy.utils.register_class(cls)
    bpy.app.handlers.load_pre.append(reset)
    bpy.app.handlers.exit_pre.append(reset)
    handle = bpy.types.SpaceView3D.draw_handler_add(draw, (), 'WINDOW', 'POST_VIEW')


def unregister():
    bpy.types.SpaceView3D.draw_handler_remove(handle, 'WINDOW')
    bpy.app.handlers.load_pre.remove(reset)
    bpy.app.handlers.exit_pre.remove(reset)
    reset(None)
    for cls in reversed(classes):
        bpy.utils.unregister_class(cls)
