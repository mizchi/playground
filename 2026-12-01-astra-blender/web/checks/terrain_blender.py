"""Check a browser-exported terrain OBJ using Blender's default import settings."""

import argparse
from collections import Counter
import json
import math
from pathlib import Path
import sys

import bpy
from mathutils import Euler, Vector


WORLD_HALF = 512_000
PATCH_HALF = 2_000
CELLS = 128
parser = argparse.ArgumentParser(description=__doc__)
parser.add_argument("obj", type=Path)
parser.add_argument("--world", action="store_true", help="Check a full-world LOD export")
parser.add_argument("--camera", nargs=2, type=float, metavar=("X", "Z"))
parser.add_argument("--save-blend", type=Path, metavar="FILE")
args = parser.parse_args(sys.argv[sys.argv.index("--") + 1:])


def read_obj(path):
    # Preserve exported altitudes and sRGB to test Blender's axis and color conversion.
    samples = {}
    metadata = {}
    with path.open() as lines:
        for line in lines:
            if line.startswith("# "):
                key, *values = line[2:].split()
                if key in {"world_lod", "focus_xz_m", "lod_anchor_xz_m", "center_xz_m"}:
                    metadata[key] = tuple(map(float, values))
            elif line.startswith("v "):
                x, height, z, r, g, b = map(float, line.split()[1:])
                assert (x, z) not in samples, ("Duplicate horizontal coordinate", x, z)
                samples[x, z] = (height, (r, g, b))
    return metadata, samples


def validate_location(metadata):
    assert ("world_lod" in metadata) == args.world, "Unexpected OBJ kind"
    if args.world:
        focus = metadata["focus_xz_m"]
        # Math.round at half-integers rounds towards positive infinity in JS.
        anchor = tuple(math.floor(v / 250 + 0.5) * 250 for v in focus)
        assert anchor == metadata["lod_anchor_xz_m"], (focus, anchor)
        if args.camera:
            assert math.dist(focus, args.camera) < 0.001, (focus, args.camera)
        return focus
    center = metadata["center_xz_m"]
    limit = WORLD_HALF - PATCH_HALF
    assert len(center) == 2 and all(abs(v) <= limit for v in center), center
    if args.camera:
        expected = tuple(max(-limit, min(limit, v)) for v in args.camera)
        assert math.dist(center, expected) < 0.001, (center, expected)
    return center


def validate_vertices(obj, samples):
    mesh = obj.data
    color = mesh.color_attributes.active_color
    assert color and color.domain == "POINT", "Missing vertex colors"
    local_xy = []
    altitudes = []
    for vertex in mesh.vertices:
        world = obj.matrix_world @ vertex.co
        # Both grids use exact quarter metres. The importer rotates in float32,
        # which can move Z by up to 4 cm at the far edge of this 1024 km world.
        x = round(world.x * 4) / 4
        z = round(-world.y * 4) / 4
        height, rgb = samples[x, z]
        tolerance = 0.05 if args.world else 0.005
        assert math.dist(world, (x, -z, height)) < tolerance, (vertex.index, world)
        assert math.dist(color.data[vertex.index].color_srgb[:3], rgb) < 0.001, vertex.index
        local_xy.append((x, -z))
        altitudes.append(world.z)
    assert len(set(local_xy)) == len(samples) == len(mesh.vertices), "Missing or duplicate vertices"
    return local_xy, altitudes


def validate_topology(obj, xy, half):
    mesh = obj.data
    normal_matrix = obj.matrix_world.to_3x3().inverted().transposed()
    edges = Counter()
    projected_area = 0
    for face in mesh.polygons:
        assert len(face.vertices) == 3 and (normal_matrix @ face.normal).z > 0, face.index
        a, b, c = (xy[v] for v in face.vertices)
        area2 = (b[0]-a[0]) * (c[1]-a[1]) - (b[1]-a[1]) * (c[0]-a[0])
        assert area2 > 0, ("Degenerate or downward triangle", face.index)
        projected_area += area2 / 2
        edges.update(face.edge_keys)

    border = holes = nonmanifold = 0
    for (a, b), count in edges.items():
        ax, ay = xy[a]
        bx, by = xy[b]
        exterior = ((ax == bx and abs(ax) == half) or (ay == by and abs(ay) == half))
        if exterior and count == 1:
            border += 1
        elif count == 1:
            holes += 1
        elif count != 2 or exterior:
            nonmanifold += 1
    assert holes == nonmanifold == 0, (holes, nonmanifold)
    assert len(edges) == len(mesh.edges), "Loose edges"
    assert len({v for edge in edges for v in edge}) == len(xy), "Unused vertices"
    assert len(xy) - len(edges) + len(mesh.polygons) == 1, "Invalid disk topology"
    assert projected_area == (2 * half) ** 2, projected_area
    return {"projected_area_m2": projected_area, "boundary_edges": border,
            "interior_boundary_edges": holes, "nonmanifold_edges": nonmanifold}


def save_scene(obj, other_objects, path, half, focus, samples, middle):
    for other in other_objects:
        bpy.data.objects.remove(other, do_unlink=True)
    bpy.context.view_layer.objects.active = obj
    bpy.ops.object.transform_apply(location=True, rotation=True, scale=True)
    obj.select_set(False)
    scene = bpy.context.scene
    scene.unit_settings.system = "METRIC"
    scene.unit_settings.length_unit = "METERS"
    scene.display.shading.color_type = "VERTEX"
    for screen in bpy.data.screens:
        for area in screen.areas:
            if area.type != "VIEW_3D":
                continue
            space = area.spaces.active
            space.clip_end = half * 12
            space.clip_start = 1
            space.shading.type = "SOLID"
            space.shading.color_type = "VERTEX"
            space.overlay.show_overlays = False
            view = space.region_3d
            view.view_perspective = "ORTHO"
            view.view_distance = half * 3.4
            view.view_location = (0, 0, middle)
            view.view_rotation = Euler((math.radians(20), 0, 0)).to_quaternion()

    if args.world:
        # Numpad 0 opens an oblique close-up of the most detailed LOD.
        x, z = min(samples, key=lambda p: (p[0]-focus[0])**2 + (p[1]-focus[1])**2)
        target = Vector((x, -z, samples[x, z][0]))
        camera_data = bpy.data.cameras.new("LOD focus")
        camera_data.clip_start = 10
        camera_data.clip_end = 200_000
        camera_data.lens = 36
        camera = bpy.data.objects.new("LOD focus", camera_data)
        scene.collection.objects.link(camera)
        camera.location = target + Vector((4_000, -7_000, 4_500))
        camera.rotation_euler = (target - camera.location).to_track_quat("-Z", "Y").to_euler()
        scene.camera = camera
        scene.render.engine = "BLENDER_WORKBENCH"
    bpy.ops.wm.save_as_mainfile(filepath=str(path.resolve()), compress=True)


metadata, source = read_obj(args.obj)
focus = validate_location(metadata)
before = set(bpy.context.scene.objects)
bpy.ops.wm.obj_import(filepath=str(args.obj.resolve()))
obj, = set(bpy.context.scene.objects) - before
mesh = obj.data
half = WORLD_HALF if args.world else PATCH_HALF
if args.world:
    assert 0 < len(mesh.polygons) <= 120_000, len(mesh.polygons)
else:
    grid = [i * (2 * half / CELLS) - half for i in range(CELLS + 1)]
    assert source.keys() == {(x, z) for x in grid for z in grid}, "Incomplete 4 km grid"
    assert len(mesh.polygons) == CELLS ** 2 * 2, len(mesh.polygons)

xy, altitudes = validate_vertices(obj, source)
xs, ys = zip(*xy)
assert (min(xs), max(xs), min(ys), max(ys)) == (-half, half, -half, half)
topology = validate_topology(obj, xy, half)
min_height, max_height = min(altitudes), max(altitudes)
assert max_height - min_height > 0.001, "Terrain has no measurable relief"
result = {
    "file": args.obj.name,
    "focus_xz_m" if args.world else "center_xz_m": focus,
    "width_m": max(xs) - min(xs),
    "depth_m": max(ys) - min(ys),
    "altitude_range_m": [round(min_height, 3), round(max_height, 3)],
    "vertices": len(mesh.vertices),
    "duplicate_xz_vertices": 0,
    "triangles_facing_up": len(mesh.polygons),
    "srgb_vertices_checked": len(mesh.color_attributes.active_color.data),
    **topology,
}
if args.save_blend:
    save_scene(obj, before, args.save_blend, half, focus, source, (min_height + max_height) / 2)
    result["blend"] = str(args.save_blend)
print(json.dumps(result))
