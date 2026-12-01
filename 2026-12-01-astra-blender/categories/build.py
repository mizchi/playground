"""Build a category asset and frame the whole range of its motion in a studio."""
import importlib
import json
import sys
from pathlib import Path

import bpy
from mathutils import Vector


here = Path(__file__).resolve().parent
sys.dont_write_bytecode = True
sys.path.insert(0, str(here))
kind = sys.argv[sys.argv.index('--') + 1]
studios = {
    # Camera direction from the subject; floor colour in linear RGB.
    'human': ((.28, -1, .15), (.27, .17, .13)),
    'fern':  ((.13, -1, .23), (.35, .32, .23)),
    'lamp':  ((.30, -1, .23), (.048, .078, .095)),
    'cellist': ((.28, -1, .17), (.15, .19, .19)),
    'porter': ((.44, -1, .21), (.27, .20, .13)),
    'poppy': ((.27, -1, .39), (.12, .18, .13)),
    'jelly': ((.28, -1, .13), (.035, .085, .13)),
    'bellows': ((.63, -1, .42), (.10, .15, .15)),
    'fan': ((.37, -1, .17), (.20, .16, .12)),
}
direction, ground_color = studios[kind]
timing = json.loads((here/'goals.json').read_text())['common']
bpy.ops.wm.read_factory_settings(use_empty=True)
scene = bpy.context.scene
scene.unit_settings.system = 'METRIC'
scene.frame_start, scene.frame_end = timing['frames']
scene.render.fps = timing['fps']
importlib.import_module(kind).build()
subject = bpy.data.collections.new('Subject')
scene.collection.children.link(subject)
for ob in tuple(scene.objects):
    for collection in list(ob.users_collection):
        collection.objects.unlink(ob)
    subject.objects.link(ob)

direction = Vector(direction).normalized()
rotation = (-direction).to_track_quat('-Z', 'Y')
right, up = rotation @ Vector((1,0,0)), rotation @ Vector((0,1,0))
samples = []
for frame in (scene.frame_start, timing['hero_frame'], scene.frame_end):
    scene.frame_set(frame)
    deps = bpy.context.evaluated_depsgraph_get()
    for ob in subject.objects:
        if ob.type not in {'MESH','CURVE','SURFACE'} or ob.hide_render:
            continue
        ev = ob.evaluated_get(deps)
        if ob.type == 'MESH':
            samples.extend(ev.matrix_world @ Vector(corner) for corner in ev.bound_box)
        else:
            # A bevelled curve's bounding box can include its unscaled bevel extent.
            mesh = ev.to_mesh()
            try:
                samples.extend(ev.matrix_world @ v.co for v in mesh.vertices)
            finally:
                ev.to_mesh_clear()
if not samples:
    raise ValueError('The subject has no visible geometry')
def extent(axis):
    coords = [p.dot(axis) for p in samples]
    return min(coords), max(coords)

x0,x1 = extent(right)
y0,y1 = extent(up)
d0,d1 = extent(direction)
center = right*((x1+x0)/2) + up*((y1+y0)/2) + direction*((d1+d0)/2)
span = max(x1-x0, y1-y0) * 1.16
cam_data = bpy.data.cameras.new('Studio camera')
camera = bpy.data.objects.new('Studio camera', cam_data)
scene.collection.objects.link(camera)
camera.location = center + direction*(span*3)
camera.rotation_euler = rotation.to_euler()
cam_data.type, cam_data.ortho_scale, cam_data.clip_start = 'ORTHO', span, .002
scene.camera = camera

bpy.ops.mesh.primitive_plane_add(size=span*250, location=(0, 0, -.001))
floor = bpy.context.object
floor.name = 'Studio sweep'
mat = bpy.data.materials.new('Matte studio floor')
mat.diffuse_color = (*ground_color,1)
mat.use_nodes = True
surface = mat.node_tree.nodes.get('Principled BSDF')
surface.inputs['Base Color'].default_value = mat.diffuse_color
surface.inputs['Roughness'].default_value = .81
floor.data.materials.append(mat)

def softbox(name, offset, watts, color, radius):
    data = bpy.data.lights.new(name,'AREA')
    lamp = bpy.data.objects.new(name,data)
    scene.collection.objects.link(lamp)
    lamp.location = center + Vector(offset)*span
    lamp.rotation_euler = (center-lamp.location).to_track_quat('-Z','Y').to_euler()
    data.shape, data.size, data.energy, data.color = 'DISK', radius*span, watts*span**2, color

softbox('Window', (-1.30,-1.65,2.0), 193, (1,.89,.76), 1.2)
softbox('Fill', (1.15,-.8,.95), 70, (.74,.88,1), 1.0)
softbox('Back light', (.55,1.0,1.48), 155, (1,.92,.77), .9)
scene.world = bpy.data.worlds.new('Studio ambience')
scene.world.use_nodes = True
bg = scene.world.node_tree.nodes.get('Background')
bg.inputs['Color'].default_value = (.62,.69,.78,1)
bg.inputs['Strength'].default_value = .22
scene.render.engine = 'CYCLES'
scene.cycles.device = 'CPU'
scene.cycles.use_denoising = True
scene.cycles.samples = 32
scene.cycles.max_bounces = 4
scene.view_settings.view_transform = 'AgX'
scene.view_settings.look = 'AgX - Medium High Contrast'
scene.view_settings.exposure = -.6
scene.render.resolution_x = scene.render.resolution_y = 800
scene.render.resolution_percentage = 100
scene.render.image_settings.file_format = 'PNG'
scene.render.image_settings.color_mode = 'RGB'
scene.frame_set(timing['hero_frame'])
bpy.ops.object.select_all(action='DESELECT')
for area in bpy.context.screen.areas:
    if area.type == 'VIEW_3D':
        view = area.spaces.active
        view.region_3d.view_perspective = 'CAMERA'
        view.overlay.show_overlays = False
        view.shading.color_type = 'MATERIAL'
bpy.context.preferences.filepaths.save_version = 0
dest = here/'output'/kind
dest.mkdir(exist_ok=True, parents=True)
bpy.ops.wm.save_as_mainfile(filepath=str(dest/f'{kind}.blend'), compress=True)
