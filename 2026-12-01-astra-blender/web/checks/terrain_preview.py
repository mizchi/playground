"""Render the high-detail area from the saved world mesh using Blender vertex colours."""
import sys
from pathlib import Path

import bpy
from mathutils import Vector

out, focus_x, focus_z = sys.argv[sys.argv.index("--") + 1:]
scene = bpy.context.scene
terrain, = [obj for obj in scene.objects if obj.type == "MESH"]
assert abs(terrain.dimensions.x - 1024000) < 1 and abs(terrain.dimensions.y - 1024000) < 1
assert len(terrain.data.polygons) > 1000 and terrain.data.color_attributes.active_color

focus = Vector((float(focus_x), -float(focus_z), 30000))
local_origin = terrain.matrix_world.inverted() @ focus
found, point, _, _ = terrain.ray_cast(local_origin, Vector((0, 0, -1)))
assert found, "The exported terrain is missing at the focal point"
look = terrain.matrix_world @ point
lens = bpy.data.cameras.new("Terrain preview")
camera = bpy.data.objects.new("Terrain preview", lens)
scene.collection.objects.link(camera)
camera.location = look + Vector((-6000, -3700, 2600))
camera.rotation_euler = (look - camera.location).to_track_quat("-Z", "Y").to_euler()
lens.lens, lens.clip_start, lens.clip_end = 22, 15, 100000
scene.camera = camera
scene.render.engine = "CYCLES"
scene.cycles.samples = 4
scene.cycles.use_denoising = True
# A vertex-colour material makes the OBJ colour attribute visible in the offline render.
material = bpy.data.materials.new("Imported terrain colours")
if material.node_tree is None:
    material.use_nodes = True
nodes = material.node_tree.nodes
attr = nodes.new("ShaderNodeVertexColor")
attr.layer_name = terrain.data.color_attributes.active_color.name
material.node_tree.links.new(attr.outputs["Color"], nodes.get("Principled BSDF").inputs["Base Color"])
terrain.data.materials.clear()
terrain.data.materials.append(material)
sun = bpy.data.lights.new("Daylight", "SUN")
sun.energy, sun.angle = 2.7, .12
light = bpy.data.objects.new("Daylight", sun)
scene.collection.objects.link(light)
light.rotation_euler = Vector((.65, -.3, -.85)).to_track_quat("-Z", "Y").to_euler()
scene.world = bpy.data.worlds.new("Sky")
if scene.world.node_tree is None:
    scene.world.use_nodes = True
bg = scene.world.node_tree.nodes.get("Background")
bg.inputs[0].default_value = (.70, .83, .95, 1)
bg.inputs[1].default_value = .62
scene.view_settings.view_transform = "Standard"
scene.render.resolution_x, scene.render.resolution_y = 960, 480
scene.render.resolution_percentage = 100
scene.render.image_settings.file_format = "JPEG"
scene.render.image_settings.quality = 89
scene.render.filepath = str(Path(out).resolve())
bpy.ops.render.render(write_still=True)
