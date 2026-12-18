from pathlib import Path

import blf
import bpy
import gpu
from bpy.app.handlers import persistent
from bpy_extras.io_utils import ImportHelper
from mathutils import Vector

from .live import Watch, reap_workers


def path_batches(lines):
    fmt = gpu.types.GPUVertFormat()
    pos = fmt.attr_add(id='pos', comp_type='F32', len=3, fetch_mode='FLOAT')
    chunk_bytes = 8192 * 12
    for rgb, points in lines.items():
        color = tuple(byte / 255 for byte in rgb.to_bytes(3, 'big')) + (1,)
        for start in range(0, len(points), chunk_bytes):
            chunk = points[start:start + chunk_bytes]
            count = len(chunk) // 12
            vertices = gpu.types.GPUVertBuf(fmt, count)
            vertices.attr_fill(pos, chunk.cast('f', shape=(count, 3)))
            yield color, gpu.types.GPUBatch(type='LINES', buf=vertices)


class Overlay:
    def __init__(self, geometry):
        self.name, self.status, self.lines, self.bounds = geometry
        self.batches = []
        self.upload = None
        self.upload_progress = False

    def draw(self):
        if not self.lines or not bpy.context.space_data.overlay.show_overlays:
            return
        if not self.batches:
            self.shader = gpu.shader.from_builtin('POLYLINE_UNIFORM_COLOR')
            self.upload = path_batches(self.lines)
        if self.upload is not None:
            # Bound Python packing and first GPU use per draw, even for long paths.
            for _ in range(3):
                batch = next(self.upload, None)
                if batch is None:
                    self.upload = None
                    break
                self.batches.append(batch)
                self.upload_progress = True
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
frame_target = None


def viewport_target(context):
    area, window = context.area, context.window
    if window and area and area.type == 'VIEW_3D':
        view = context.region_data or area.spaces.active.region_3d
        return tuple(item.as_pointer() for item in (window, window.screen, area, view))


def view_lock(space):
    if space.lock_object:
        return 'Clear Lock to Object.'
    if space.lock_cursor:
        return 'Uncheck To 3D Cursor.'


def fit(area, view, bounds, *, automatic=False):
    space = area.spaces.active
    if view_lock(space):
        return False
    regions = [r for r in area.regions if r.type == 'WINDOW']
    region = next((r for r in regions if r.data == view), regions[0] if len(regions) == 1 else None)
    if not region or min(region.width, region.height) <= 0:
        return False
    if view.view_perspective == 'CAMERA':
        if automatic:
            return False
        view.view_perspective = 'PERSP'
    low, high = map(Vector, bounds)
    view.view_location = (low + high) / 2
    aspect = max(region.width, region.height) / min(region.width, region.height)
    radius = max((high - low).length / 2 * 1.1, .01)
    view.view_distance = radius * (1 + (aspect * space.lens / 30) ** 2) ** .5
    near, far = view.view_distance - radius, view.view_distance + radius
    if space.clip_end <= far:
        space.clip_end = far * 1.01
    if space.clip_start >= near:
        space.clip_start = near * .99
    area.tag_redraw()
    return True


def frame_first(context, target, bounds):
    window_id, screen_id, area_id, view_id = target
    for window in context.window_manager.windows:
        if window.as_pointer() != window_id or window.screen.as_pointer() != screen_id:
            continue
        for area in window.screen.areas:
            if area.as_pointer() != area_id or area.type != 'VIEW_3D':
                continue
            space = area.spaces.active
            for view in space.region_quadviews or (space.region_3d,):
                if view.as_pointer() == view_id:
                    fit(area, view, bounds, automatic=True)
                    return


def poll_watch():
    global overlay, watch_status, frame_target
    update = watch.poll()
    if update is not None:
        watch_status, result = update
        overlay = Overlay(result) if result is not None else None
        if frame_target and overlay and overlay.bounds:
            frame_first(bpy.context, frame_target, overlay.bounds)
            frame_target = None
        redraw(bpy.context)
    if watch.closed:
        schedule_reap()
        return None
    if overlay and overlay.upload is not None and overlay.upload_progress:
        overlay.upload_progress = False
        redraw(bpy.context)
        return 0.01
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
    global overlay, frame_target
    stop_watch()
    overlay = frame_target = None


def draw():
    if overlay:
        overlay.draw()


class KEXEDIT_OT_open(bpy.types.Operator, ImportHelper):
    bl_idname = 'kexedit.open_path'
    bl_label = 'Open KexEdit Ride'
    filename_ext = '.kex'
    filter_glob: bpy.props.StringProperty(default='*.kex;*.ride.json', options={'HIDDEN'})

    def invoke(self, context, event):
        # Capture before ImportHelper switches context to the file browser.
        self.target = viewport_target(context)
        return ImportHelper.invoke(self, context, event)

    def execute(self, context):
        global watch, watch_status, frame_target
        path = Path(bpy.path.abspath(self.filepath)).absolute()
        reset(None)
        frame_target = getattr(self, 'target', viewport_target(context))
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
        space = context.space_data
        if unlock := view_lock(space):
            self.report({'WARNING'}, f'Fit Path needs an unlocked view. View > View Lock: {unlock}')
            return {'CANCELLED'}
        view = context.region_data or space.region_3d
        return {'FINISHED'} if fit(context.area, view, overlay.bounds) else {'CANCELLED'}


def diagnostic_rows(text, width, measure):
    # Keep sidebar height and work bounded, even for long unbroken values.
    rows = []
    rest = text[:1024]
    for _ in range(5):
        rest = rest.lstrip()
        if not rest:
            break
        line, newline, tail = rest.partition('\n')
        end = min(256, len(line))
        if measure(line[:end]) > width:
            low, high = 1, end
            while low < high:
                middle = (low + high + 1) // 2
                if measure(line[:middle]) <= width:
                    low = middle
                else:
                    high = middle - 1
            end = low
        if end < len(line):
            split = line.rfind(' ', 0, end + 1)
            end = split if split > 0 else end
            rows.append(line[:end])
            rest = line[end:] + newline + tail
        else:
            rows.append(line)
            rest = tail
    return rows, bool(rest.strip() or len(text) > 1024)


class KEXEDIT_OT_copy_diagnostic(bpy.types.Operator):
    bl_idname = 'kexedit.copy_path_diagnostic'
    bl_label = 'Copy Full Diagnostic'

    def execute(self, context):
        if not watch or overlay or watch_status in (None, 'Updating'):
            return {'CANCELLED'}
        context.window_manager.clipboard = watch_status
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
            layout.label(text=f"{'Selected' if watch.closed else 'Watching'}: {watch.target.name}")
        if overlay:
            space = context.space_data
            shown = space.overlay.show_overlays
            unlock = view_lock(space) if overlay.lines else None
            if not overlay.lines:
                layout.label(text='No solved path')
            elif not shown:
                layout.label(text='Viewport overlays hidden', icon='INFO')
            else:
                layout.label(text='Path loaded (read-only)' if unlock else 'Displayed path (read-only)')
            layout.label(text=overlay.status)
            if unlock:
                layout.label(text='Fit blocked by view lock', icon='INFO')
                layout.label(text='In View > View Lock:')
                layout.label(text=unlock)
            elif overlay.lines and shown:
                layout.label(text='Red: right     Green: up')
        elif watch and watch_status == 'Updating':
            layout.label(text='Updating path…')
        elif watch:
            layout.label(text='Path unavailable', icon='ERROR')
            scale = context.preferences.system.ui_scale
            blf.size(0, 13 * scale)
            width = max(1, context.region.width - 68 * scale)
            rows, more = diagnostic_rows(watch_status, width, lambda text: blf.dimensions(0, text)[0])
            for row in rows:
                layout.label(text=row)
            if more:
                layout.operator('kexedit.copy_path_diagnostic', icon='COPYDOWN')
            layout.label(text='Open the file again.' if watch.closed else 'Save a corrected file to retry.')
        if overlay or watch:
            row = layout.row(align=True)
            row.operator('kexedit.frame_path', text='Fit Path')
            row.operator('kexedit.clear_path', text='Clear')


classes = (KEXEDIT_OT_open, KEXEDIT_OT_clear, KEXEDIT_OT_frame, KEXEDIT_OT_copy_diagnostic, KEXEDIT_PT_path)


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
