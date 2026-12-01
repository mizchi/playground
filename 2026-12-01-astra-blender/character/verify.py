"""Measure the reopened Blender scene against goal.json. Run as a Blender script."""
import json
import math
from pathlib import Path
import sys

import bpy
from mathutils import Vector
from mathutils.bvhtree import BVHTree


HERE = Path(__file__).resolve().parent
sys.dont_write_bytecode = True
sys.path.insert(0, str(HERE))
from sculpt_study import draw_study

GOAL = json.loads((HERE / "goal.json").read_text())
scene = bpy.context.scene
checks = {}


def evaluated(obj):
    return obj.evaluated_get(bpy.context.evaluated_depsgraph_get())


def surface(obj):
    obj = evaluated(obj)
    mesh = obj.to_mesh()
    try:
        return BVHTree.FromPolygons(
            [obj.matrix_world @ v.co for v in mesh.vertices],
            [tuple(p.vertices) for p in mesh.polygons],
        )
    finally:
        obj.to_mesh_clear()


def check(name, passed, **measurements):
    checks[name] = dict(passed=bool(passed), **measurements)


def sculpt():
    spec = GOAL["sculpt"]
    head = bpy.data.objects[spec["head_object"]]
    tree = surface(head)
    count = len(evaluated(head).data.vertices)
    check("head_resolution", count >= spec["min_head_vertices"], vertices=count)
    cx, cy, cz = spec["base_center"]
    rx, ry, rz = spec["base_radii"]
    radius = spec["probe_patch_radius_m"]
    backs = []
    for probe in spec["probes"]:
        x0, z0 = probe["xz"]
        deltas = []
        for dx, dz in ((0, 0), (radius, 0), (-radius, 0), (0, radius), (0, -radius)):
            x, z = x0 + dx, z0 + dz
            half = ry * math.sqrt(1 - ((x - cx) / rx)**2 - ((z - cz) / rz)**2)
            front = tree.ray_cast((x, cy - 2, z), (0, 1, 0))[0]
            back = tree.ray_cast((x, cy + 2, z), (0, -1, 0))[0]
            if front is None or back is None:
                raise ValueError(f"No paired head intersections for {probe['label']} at {x}, {z}")
            deltas.append(cy - half - front.y)
            backs.append(abs(back.y - (cy + half)))
        lo, hi = probe["outward_range_m"]
        check(probe["label"], all(lo <= d <= hi for d in deltas), outward_m=deltas)
    check("back_surface", max(backs) <= spec["back_max_error_m"], max_error_m=max(backs))
    draw_study(tree, spec, Path(bpy.data.filepath).with_name("sculpt-study.png"))


def skin_tip(obj, group_index):
    obj = evaluated(obj)
    total, center = 0, Vector((0, 0, 0))
    mesh = obj.to_mesh()
    try:
        for vert in mesh.vertices:
            for member in vert.groups:
                if member.group == group_index and member.weight > 0:
                    center += (obj.matrix_world @ vert.co) * member.weight
                    total += member.weight
    finally:
        obj.to_mesh_clear()
    if total == 0:
        raise ValueError("No skin vertices in the paw-tip landmark")
    return center / total


def skeleton_and_motion():
    spec, motion = GOAL["rig"], GOAL["motion"]
    rig = bpy.data.objects[spec["armature"]]
    arm = bpy.data.objects[spec["arm_mesh"]]
    target = bpy.data.objects[spec["target"]]
    tip_index = arm.vertex_groups[spec["tip_group"]].index
    upper = rig.pose.bones[spec["upper"]]
    lower = rig.pose.bones[spec["lower"]]
    skinned = any(m.type == 'ARMATURE' and m.object == rig and m.show_viewport and m.show_render
                  for m in arm.modifiers)
    ik = [c for c in lower.constraints if c.type == 'IK' and c.target == target
          and c.chain_count == 2 and c.is_valid and not c.mute and c.influence > 0.999]
    check("two_bone_ik", skinned and lower.parent == upper and bool(ik),
          armature_modifier=skinned, valid_constraints=len(ik))
    deform = {group.index for group in arm.vertex_groups
              if (bone := rig.data.bones.get(group.name)) and bone.use_deform}
    pair = {arm.vertex_groups[name].index for name in (upper.name, lower.name)}
    errors, blended = [], 0
    for v in arm.data.vertices:
        weights = {g.group: g.weight for g in v.groups}
        errors.append(abs(1 - sum(weights.get(i, 0) for i in deform)))
        blended += all(weights.get(i, 0) > 0.001 for i in pair)
    check("skin_weights", max(errors) <= spec["max_weight_sum_error"] and
          blended >= spec["min_blended_vertices"], blended_vertices=blended,
          vertices=len(errors), max_weight_sum_error=max(errors))

    def tip_position():
        ev = evaluated(rig)
        return ev.matrix_world @ ev.pose.bones[lower.name].tail

    first, last = motion["frames"]
    hold_start, hold_end = motion["hold"]
    fps = scene.render.fps / scene.render.fps_base
    check("timeline", (scene.frame_start, scene.frame_end) == (first, last) and fps == motion["fps"],
          frames=[scene.frame_start, scene.frame_end], fps=fps)
    landmark = Vector(motion["contact_world_m"])
    tips, ik_errors, skin_errors, contacts, surface_distances = [], [], [], [], []
    for frame in range(first, last + 1):
        scene.frame_set(frame)
        tip = tip_position()
        tips.append(tip)
        ik_errors.append((tip - evaluated(target).matrix_world.translation).length)
        skin_errors.append((skin_tip(arm, tip_index) - tip).length)
        if hold_start <= frame <= hold_end:
            contacts.append((tip - landmark).length)
            surface_distances.append(surface(arm).find_nearest(landmark)[3])
    check("ik_tracking", max(ik_errors) <= motion["max_ik_error_m"],
          frames_tested=len(tips), max_error_m=max(ik_errors))
    check("paw_skin_tracking", max(skin_errors) <= spec["max_tip_skin_error_m"],
          max_error_m=max(skin_errors))
    check("contact_hold", max(contacts) <= motion["max_contact_error_m"],
          frames_tested=len(contacts), max_error_m=max(contacts),
          max_distance_to_visible_skin_m=max(surface_distances))
    lift = max(p.z for p in tips) - tips[0].z
    loop = (tips[0] - tips[-1]).length
    check("lift", lift >= motion["min_lift_m"], lift_m=lift,
          max_frame_step_m=max((b-a).length for a, b in zip(tips, tips[1:])))
    check("return", loop <= motion["max_return_error_m"], error_m=loop)

    scene.frame_set((hold_start + hold_end)//2)
    nudge = Vector(spec["target_nudge_m"])
    before, skin_before = tip_position(), skin_tip(arm, tip_index)
    original = target.matrix_world.copy()
    moved = original.copy()
    moved.translation += nudge
    try:
        target.matrix_world = moved
        bpy.context.view_layer.update()
        bone_error = (tip_position() - before - nudge).length
        skin_error = (skin_tip(arm, tip_index) - skin_before - nudge).length
    finally:
        target.matrix_world = original
        scene.frame_set(first)
    check("editable_ik", max(bone_error, skin_error) <= spec["max_nudge_error_m"],
          bone_delta_error_m=bone_error, skin_delta_error_m=skin_error)


scene.frame_set(GOAL["motion"]["frames"][0])
sculpt()
skeleton_and_motion()
passed = all(c["passed"] for c in checks.values())
result = {"blender": bpy.app.version_string, "passed": passed, "checks": checks}
output = Path(bpy.data.filepath).parent / "measurements.json"
output.write_text(json.dumps(result, indent=2) + "\n")
for name, item in checks.items():
    print(f"{'PASS' if item['passed'] else 'FAIL'} {name}: {item}")
if not passed:
    raise RuntimeError("The scene failed the acceptance criteria in goal.json")
