"""From a saved Blender scene, build its GLB, measurements and four reference views."""
import json
import math
import struct
import sys
import tempfile
from pathlib import Path

import bpy
from mathutils import Vector


here = Path(__file__).resolve().parent
kind = Path(bpy.data.filepath).stem
catalog = {m['id']:m for m in json.loads((here/'catalog.json').read_text())}
model = catalog[kind]
scene = bpy.context.scene
subject = bpy.data.collections['Subject']
models = here/'public/models'
images = here/'public/images'/kind
models.mkdir(parents=True,exist_ok=True)
images.mkdir(parents=True,exist_ok=True)


def bounds(objects):
    low, high = [math.inf]*3, [-math.inf]*3
    deps = bpy.context.evaluated_depsgraph_get()
    for o in objects:
        if o.type not in {'MESH','CURVE','SURFACE'} or o.hide_render:
            continue
        ev = o.evaluated_get(deps)
        if o.type != 'MESH':
            mesh = ev.to_mesh()
            try:
                pts = [ev.matrix_world @ v.co for v in mesh.vertices]
            finally:
                ev.to_mesh_clear()
        else:
            pts = [ev.matrix_world @ Vector(c) for c in ev.bound_box]
        for axis in range(3):
            low[axis] = min(low[axis],min(v[axis] for v in pts))
            high[axis] = max(high[axis],max(v[axis] for v in pts))
    return Vector(low),Vector(high)


def motion_measurements():
    data = json.loads(Path(bpy.data.filepath).with_name('metrics.json').read_text())
    if not data['passed']:
        raise ValueError('Saved model failed its motion checks')
    if 'measurements' in data:
        return data['measurements']
    checks = data['checks']
    if kind == 'human':
        return [('骨盤の下降', checks['pelvis_drop']['drop_m']*100, 'cm'),
                ('靴底の移動', checks['feet_planted']['max_sole_vertex_drift_m']*1000, 'mm')]
    if kind == 'fern':
        return [('羽片の対数', checks['paired_leaflets']['pairs'], '対'),
                ('葉先の変位',checks['tip_sways']['motion_m']*100,'cm')]
    return [('光源の下降',checks['shade_lowers']['drop_m']*100,'cm'),
            ('光軸の傾き',checks['downward_beam']['max_tilt_deg'],'°')]


rows = motion_measurements()
boxes = []
for frame in (1,9,17,25,33):
    scene.frame_set(frame)
    boxes.append(bounds(subject.objects))
low = Vector([min(b[0][i] for b in boxes) for i in range(3)])
high = Vector([max(b[1][i] for b in boxes) for i in range(3)])
center = (low+high)/2
size = high-low
camera = scene.camera
camera.data.type = 'ORTHO'
scene.render.resolution_x = scene.render.resolution_y = 540
scene.cycles.samples = 14
scene.render.image_settings.file_format = 'JPEG'
scene.render.image_settings.quality = 90
ax,az,ay = model['angle']
for label,frame,direction in [('front',1,(0,-1,.09)),('hero',17,(ax,-ay,az)),
                              ('side',17,(1,0,.12)),('back',9,(-.30,1,.20))]:
    scene.frame_set(frame)
    direction = Vector(direction).normalized()
    rot = (-direction).to_track_quat('-Z','Y')
    right, up = rot @ Vector((1,0,0)), rot @ Vector((0,1,0))
    half = size/2
    span = 2*max(sum(abs(v[i])*half[i] for i in range(3)) for v in (right,up))*1.13
    camera.location = center + direction*size.length*3.5
    camera.rotation_euler = rot.to_euler()
    camera.data.ortho_scale = span
    scene.render.filepath = str(images/f'{label}.jpg')
    bpy.ops.render.render(write_still=True)

# glTF has no general procedural colour input. Use the authored viewport pigment
# when a shader mixes geometric attributes (e.g. fern leaf faces).
for mat in bpy.data.materials:
    if not mat.node_tree:
        continue
    for node in mat.node_tree.nodes:
        if node.type != 'BSDF_PRINCIPLED':
            continue
        color = node.inputs['Base Color']
        if color.is_linked and color.links[0].from_node.type not in {'TEX_IMAGE','VERTEX_COLOR','ATTRIBUTE'}:
            mat.node_tree.links.remove(color.links[0])
            color.default_value = mat.diffuse_color
scene.frame_set(1)
with tempfile.TemporaryDirectory(dir=models) as tmp:
    path = Path(tmp)/f'{kind}.glb'
    bpy.ops.export_scene.gltf(filepath=str(path), export_format='GLB', collection='Subject',
        export_cameras=False, export_lights=True, export_animation_mode='SCENE',
        export_frame_range=True, export_force_sampling=True, export_bake_animation=True,
        export_anim_slide_to_zero=True, export_anim_scene_split_object=False,
        export_morph=True, export_morph_normal=False)
    with path.open('rb') as file:
        file.seek(12)
        length,typ = struct.unpack('<II',file.read(8))
        gltf = json.loads(file.read(length))
    if not gltf.get('meshes') or not gltf.get('animations'):
        raise RuntimeError('Missing glTF geometry or motion')
    path.replace(models/path.name)
data = {'center':[center.x,center.z,-center.y], 'size':[size.x,size.z,size.y],
        'frames':33,'fps':24,'measurements':rows}
(models/f'{kind}.json').write_text(json.dumps(data,ensure_ascii=False,indent=2)+'\n')
