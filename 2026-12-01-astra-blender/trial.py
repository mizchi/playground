"""Run with Blender --background --factory-startup --python-exit-code 1 --python trial.py."""
import json
import math
from pathlib import Path

import bmesh
import bpy
from mathutils import Vector
from mathutils.bvhtree import BVHTree

OUT = Path(__file__).resolve().parent / "sample"
WIDTH, DEPTH, THICKNESS = 80, 50, 6  # millimetres in model coordinates
HOLE_RADIUS, X_PITCH_HALF, Y_PITCH_HALF = 3, 30, 15
CHAMFER = 0.8
HOLES = [(x, y) for x in (-X_PITCH_HALF, X_PITCH_HALF)
         for y in (-Y_PITCH_HALF, Y_PITCH_HALF)]


def aim(camera, position):
    camera.location = position
    camera.rotation_euler = (Vector((0, 0, 0)) - camera.location).to_track_quat('-Z', 'Y').to_euler()


def make_scene():
    bpy.ops.wm.read_factory_settings(use_empty=True)
    scene = bpy.context.scene
    scene.unit_settings.system = 'METRIC'
    scene.unit_settings.scale_length = 0.001
    scene.unit_settings.length_unit = 'MILLIMETERS'
    bpy.ops.mesh.primitive_cube_add(size=1)
    plate = bpy.context.object
    plate.name = "Plate"
    plate.dimensions = (WIDTH, DEPTH, THICKNESS)
    bpy.ops.object.transform_apply(location=False, rotation=False, scale=True)
    bevel = plate.modifiers.new("Outside chamfer", 'BEVEL')
    bevel.width = CHAMFER
    bevel.segments = 1
    for x, y in HOLES:
        bpy.ops.mesh.primitive_cylinder_add(vertices=96, radius=HOLE_RADIUS,
                                            depth=THICKNESS * 3, location=(x, y, 0))
        cutter = bpy.context.object
        cutter.name = f"Hole ({x}, {y})"
        cutter.hide_render = True
        cutter.hide_set(True)
        modifier = plate.modifiers.new(cutter.name, 'BOOLEAN')
        modifier.operation = 'DIFFERENCE'
        modifier.solver = 'EXACT'
        modifier.object = cutter
    bpy.ops.object.camera_add()
    camera = bpy.context.object
    camera.name = "Inspection camera"
    camera.data.type = 'ORTHO'
    camera.data.ortho_scale = max(WIDTH, DEPTH) * 1.38
    camera.data.clip_end = 1000
    aim(camera, (80, -110, 90))
    scene.camera = camera
    scene.render.engine = 'CYCLES'
    scene.cycles.samples = 6
    scene.cycles.use_denoising = True
    scene.render.resolution_x, scene.render.resolution_y = 880, 640
    scene.render.resolution_percentage = 100
    scene.world = bpy.data.worlds.new("Studio")
    scene.world.color = (0.34, 0.38, 0.46)
    bpy.ops.object.light_add(type='AREA', location=(-45, -70, 100))
    light = bpy.context.object
    aim(light, light.location.copy())
    light.data.energy, light.data.shape, light.data.size = 170000, 'DISK', 90
    mat = bpy.data.materials.new("Blue anodized finish")
    mat.diffuse_color = (0.12, 0.39, 0.56, 1)
    plate.data.materials.append(mat)
    bpy.ops.object.select_all(action='DESELECT')
    plate.select_set(True)
    bpy.context.view_layer.objects.active = plate
    for area in bpy.context.screen.areas:
        if area.type == 'VIEW_3D':
            region = area.spaces.active.region_3d
            region.view_distance = 120
            region.view_rotation = camera.rotation_euler.to_quaternion()
            area.spaces.active.overlay.show_overlays = False
    bpy.context.preferences.filepaths.save_version = 0
    bpy.ops.wm.save_as_mainfile(filepath=str(OUT / "plate.blend"))


def inspect():
    plate = bpy.data.objects["Plate"].evaluated_get(bpy.context.evaluated_depsgraph_get())
    mesh = bmesh.new()
    mesh.from_mesh(plate.data)
    tree = BVHTree.FromBMesh(mesh)

    def distance(origin, direction):
        return tree.ray_cast(origin, direction)[3]

    dims = [max(v.co[i] for v in mesh.verts) - min(v.co[i] for v in mesh.verts)
            for i in range(3)]
    assert all(abs(a-b) < 0.001 for a, b in zip(dims, (WIDTH, DEPTH, THICKNESS)))
    bad = sum(not e.is_manifold for e in mesh.edges)
    assert bad == 0
    checks = []
    for x, y in HOLES:
        clear = distance((x, y, THICKNESS), (0, 0, -1)) is None
        radii = []
        material = []
        for dx, dy in ((1, 0), (-1, 0), (0, 1), (0, -1)):
            radii.append(distance((x, y, 0), (dx, dy, 0)))
            material.append(distance((x + dx*(HOLE_RADIUS+1), y + dy*(HOLE_RADIUS+1),
                                      THICKNESS), (0, 0, -1)))
        assert clear and all(abs(r-HOLE_RADIUS) < 0.001 for r in radii)
        assert all(abs(d-THICKNESS/2) < 0.001 for d in material)
        checks.append(dict(center_mm=[x, y], through=clear, radial_distances_mm=radii,
                           surrounding_top_depths_mm=material))
    # At half the chamfer width from the side, a 45-degree face is half its width below the top.
    drop = distance((WIDTH/2-CHAMFER/2, 0, THICKNESS), (0, 0, -1)) - THICKNESS/2
    assert abs(drop-CHAMFER/2) < 0.001
    result = dict(blender=bpy.app.version_string, dimensions_mm=dims, non_manifold_edges=bad,
                  chamfer_midpoint_drop_mm=drop, holes=checks)
    mesh.free()
    (OUT / 'measurements.json').write_text(json.dumps(result, indent=2) + '\n')


OUT.mkdir(exist_ok=True)
make_scene()
bpy.ops.wm.open_mainfile(filepath=str(OUT / "plate.blend"))
inspect()
scene = bpy.context.scene
for name, position in [('oblique', (80, -110, 90)), ('top', (0, 0, 130))]:
    aim(scene.camera, position)
    scene.render.filepath = str(OUT / f"{name}.png")
    bpy.ops.render.render(write_still=True)
