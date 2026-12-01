"""Score an independently reopened scene in metres against goals.json."""
import json
import math
import re
import sys
from pathlib import Path

import bpy
from mathutils import Vector


root = Path(__file__).resolve().parent
goals = json.loads((root / 'goals.json').read_text())
common = goals['common']
scene = bpy.context.scene
kind = sys.argv[sys.argv.index('--') + 1]
limits = goals[kind]
start, end = common['frames']
peak = common['hero_frame']
checks = {}


def record(name, condition, **values):
    checks[name] = dict(passed=bool(condition), **values)


def obj(name):
    return bpy.data.objects[name].evaluated_get(bpy.context.evaluated_depsgraph_get())


def points(name):
    mesh = obj(name)
    return [mesh.matrix_world @ v.co for v in mesh.data.vertices]


def centroid(name, group=None):
    mesh = obj(name)
    if group is None:
        verts = mesh.data.vertices
    else:
        idx = mesh.vertex_groups[group].index
        verts = [v for v in mesh.data.vertices if any(g.group == idx and g.weight > .5 for g in v.groups)]
    if not len(verts):
        raise ValueError(f'Empty landmark: {name}/{group}')
    return mesh.matrix_world @ (sum((v.co for v in verts), Vector((0, 0, 0))) / len(verts))


def frame_range():
    for frame in range(start, end + 1):
        scene.frame_set(frame)
        yield frame


def human():
    height_samples = []
    for actor in bpy.data.collections['Subject'].all_objects:
        if actor.type == 'MESH' and not actor.hide_render:
            height_samples.extend(v.z for v in points(actor.name))
    height = max(height_samples) - min(height_samples)
    lo, hi = limits['height_m']
    record('standing_height', lo <= height <= hi, height_m=height)
    rig_name = 'DancerRig'
    soles, foot_start, bends, hips = {}, {}, {}, []
    floor_error = drift = ik_error = 0
    for side in ('L', 'R'):
        shoe = points('Shoe.' + side)
        bottom = min(v.z for v in shoe)
        soles[side] = [i for i, v in enumerate(shoe) if v.z <= bottom + .002]
        foot_start[side] = [shoe[i] for i in soles[side]]
        leg = bpy.data.objects['Leg.' + side]
        names = ['Thigh.' + side, 'Shin.' + side]
        groups = {leg.vertex_groups[n].index for n in names}
        blended = sum(len(groups & {g.group for g in v.groups if g.weight > .001}) == 2
                      for v in leg.data.vertices)
        bone = obj(rig_name).pose.bones[names[1]]
        live = any(c.type == 'IK' and c.chain_count == 2 and c.is_valid and not c.mute and
                   c.influence > .999 and c.target and c.target.original == bpy.data.objects['AnkleTarget.' + side]
                   for c in bone.constraints)
        skin = any(m.type == 'ARMATURE' and m.object == bpy.data.objects[rig_name]
                   and m.show_viewport and m.show_render for m in leg.modifiers)
        record('leg_rig_' + side, live and skin and bone.parent.name == names[0] and
               blended >= limits['min_blended_vertices_per_leg'], blended_vertices=blended, live_ik=live)
        bends[side] = []

    for frame in frame_range():
        rig = obj(rig_name)
        hips.append(rig.matrix_world @ rig.pose.bones['Pelvis'].head)
        for side in ('L', 'R'):
            thigh, shin = [rig.pose.bones[n + '.' + side] for n in ('Thigh', 'Shin')]
            bends[side].append(math.degrees((thigh.tail - thigh.head).angle(shin.tail - shin.head)))
            ankle = rig.matrix_world @ shin.tail
            ik_error = max(ik_error, (ankle - obj('AnkleTarget.' + side).matrix_world.translation).length)
            shoe = points('Shoe.' + side)
            floor_error = max(floor_error, abs(min(v.z for v in shoe)))
            drift = max(drift, max((shoe[i]-base).length for i, base in zip(soles[side], foot_start[side])))
    drop = hips[0].z - hips[peak-start].z
    record('pelvis_drop', drop >= limits['min_pelvis_drop_m'], drop_m=drop)
    gains = {s: a[peak-start]-a[0] for s, a in bends.items()}
    record('both_knees_bend', min(gains.values()) >= limits['min_knee_bend_change_deg'], gain_deg=gains)
    record('feet_planted', floor_error <= limits['max_floor_error_m'] and drift <= limits['max_sole_drift_m'],
           max_floor_error_m=floor_error, max_sole_vertex_drift_m=drift)
    record('ankles_track', ik_error <= limits['max_ankle_ik_error_m'], max_ik_error_m=ik_error)
    ret = (hips[-1]-hips[0]).length
    record('pelvis_returns', ret <= limits['max_return_error_m'], error_m=ret)
    extra = limits['supplemental']
    scene.frame_set(peak)
    nudge = Vector((extra['ankle_edit_m'],0,0))
    edit_errors = {}
    for side in ('L','R'):
        target = bpy.data.objects['AnkleTarget.' + side]
        original = target.matrix_world.copy()
        rig = obj(rig_name)
        before = rig.matrix_world @ rig.pose.bones['Shin.' + side].tail
        shoe = points('Shoe.' + side)
        moved = original.copy()
        moved.translation += nudge
        try:
            target.matrix_world = moved
            bpy.context.view_layer.update()
            rig = obj(rig_name)
            delta = rig.matrix_world @ rig.pose.bones['Shin.' + side].tail - before
            shoe_error = max((p-q-nudge).length for p,q in zip(points('Shoe.' + side),shoe))
            edit_errors[side] = max((delta-nudge).length,shoe_error)
        finally:
            target.matrix_world = original
            bpy.context.view_layer.update()
    record('editable_ankles', max(edit_errors.values()) <= extra['max_edit_error_m'],
           max_delta_error_m=edit_errors)
    keys = bpy.data.objects['Portrait'].data.shape_keys.key_blocks
    original, relief = keys['Basis'], keys['Cheek sculpt']
    peaks = {'L':0.0,'R':0.0}
    back_error = 0
    for a,b in zip(original.data,relief.data):
        delta = (b.co-a.co) * relief.value
        side = 'L' if a.co.x < 0 else 'R'
        peaks[side] = max(peaks[side], -delta.y)
        if a.co.y > 0:
            back_error = max(back_error,delta.length)
    lo, hi = extra['cheek_peak_outward_m']
    record('sculpted_cheeks', all(lo <= v <= hi for v in peaks.values()) and
           back_error <= extra['max_back_change_m'] and not relief.mute,
           peak_relief_m=peaks,max_back_change_m=back_error)


def fern():
    pairs = {}
    for mesh in bpy.data.collections['Subject'].all_objects:
        match = re.fullmatch(r'Leaflet\.([LR])\.(\d+)', mesh.name)
        if match and mesh.type == 'MESH' and not mesh.hide_render:
            side, num = match.groups()
            pairs.setdefault(int(num), {})[side] = mesh.name
    if len(pairs) < 3 or any(set(p) != {'L', 'R'} for p in pairs.values()):
        raise ValueError('Insufficient matched leaflets on the main frond')
    ordered = [pairs[k] for k in sorted(pairs)]
    spans = []
    for p in ordered:
        xs = [v.x for n in p.values() for v in points(n)]
        spans.append(max(xs)-min(xs))
    centers = [centroid(p['L']).x-centroid(p['R']).x for p in ordered]
    paired = all(x*centers[0] > 0 for x in centers)
    record('paired_leaflets', paired and len(pairs) >= limits['min_leaflet_pairs'],
           pairs=len(pairs), consistent_left_right=paired)
    mid = len(spans)//2
    ratio = (sum(spans[-2:])/2) / (sum(spans[mid-1:mid+2])/3)
    record('blade_taper', ratio <= limits['max_terminal_to_middle_span'], ratio=ratio)
    tip, base = (centroid('FernSpine', g) for g in ('Tip','Base'))
    height = tip.z - base.z
    lo, hi = limits['frond_height_m']
    record('frond_height', lo <= height <= hi, height_m=height)
    terminal = ordered[-1]
    leaf_start = {s:centroid(n) for s,n in terminal.items()}
    max_base = 0
    for frame in frame_range():
        shaft_tip = centroid('FernSpine','Tip')
        base_now = centroid('FernSpine','Base')
        max_base = max(max_base,(base_now-base).length)
        if frame in (peak, end):
            tip_delta = (shaft_tip-tip).length
            leaf_delta = {s:(centroid(n)-leaf_start[s]).length for s,n in terminal.items()}
            if frame == peak:
                record('tip_sways', tip_delta >= limits['min_tip_sway_m'], motion_m=tip_delta)
                record('leaflets_follow', min(leaf_delta.values()) >= limits['min_terminal_leaflet_sway_m'],
                       motion_m=leaf_delta)
            else:
                err = max(tip_delta, *leaf_delta.values())
                record('frond_returns', err <= limits['max_return_error_m'], max_error_m=err)
    record('root_stays', max_base <= limits['max_base_drift_m'], max_drift_m=max_base)


def lamp():
    reference_lengths, emitter_path = [], []
    max_gap = max_stretch = max_tilt = max_drift = 0
    base = points('LampBase')
    pivot = centroid('LinkA','Start')
    lamp = obj('Emitter')
    record('light_source', lamp.type == 'LIGHT' and lamp.data.type in ('AREA','SPOT') and
           lamp.data.energy > 0 and not lamp.hide_render, type=lamp.data.type, power_w=lamp.data.energy)
    for frame in frame_range():
        a0,a1,b0,b1 = [centroid(n,g) for n in ('LinkA','LinkB') for g in ('Start','End')]
        sh = centroid('Shade','Hinge')
        lengths = [(a1-a0).length,(b1-b0).length]
        if frame == start:
            reference_lengths = lengths
        max_stretch = max(max_stretch, *(abs(a-b) for a,b in zip(lengths,reference_lengths)))
        max_gap = max(max_gap,(a1-b0).length,(b1-sh).length)
        max_drift = max(max_drift,(a0-pivot).length, max((a-b).length for a,b in zip(base,points('LampBase'))))
        light = obj('Emitter').matrix_world
        ray = light.to_quaternion() @ Vector((0,0,-1))
        max_tilt = max(max_tilt, math.degrees(ray.angle(Vector((0,0,-1)))))
        emitter_path.append(light.translation.copy())
    record('rigid_links', min(reference_lengths) >= limits['min_link_length_m'] and
           max_stretch <= limits['max_link_length_change_m'],
           lengths_m=reference_lengths, max_length_change_m=max_stretch)
    record('connected_hinges', max_gap <= limits['max_pivot_gap_m'], max_gap_m=max_gap)
    drop = emitter_path[0].z - emitter_path[peak-start].z
    ret = (emitter_path[0]-emitter_path[-1]).length
    record('shade_lowers', drop >= limits['min_emitter_drop_m'], drop_m=drop)
    record('downward_beam', max_tilt <= limits['max_beam_tilt_deg'], max_tilt_deg=max_tilt)
    record('base_fixed', max_drift <= limits['max_base_drift_m'], max_drift_m=max_drift)
    record('lamp_returns', ret <= limits['max_return_error_m'], error_m=ret)


scene.frame_set(start)
record('timeline', (scene.frame_start,scene.frame_end) == (start,end) and
       scene.render.fps/scene.render.fps_base == common['fps'],
       checked_frames=end-start+1, fps=scene.render.fps/scene.render.fps_base)
original_categories = {'human': human, 'fern': fern, 'lamp': lamp}
rows = None
if kind in original_categories:
    original_categories[kind]()
else:
    sys.path.insert(0, str(root))
    sys.dont_write_bytecode = True
    from variation_metrics import measure
    rows = measure(kind, limits, common, record)
report = dict(category=kind, blender=bpy.app.version_string, passed=all(v['passed'] for v in checks.values()),
              checks=checks)
if rows:
    report['measurements'] = rows
Path(bpy.data.filepath).with_name('metrics.json').write_text(json.dumps(report,indent=2)+'\n')
for key, value in checks.items():
    print(f"{'PASS' if value['passed'] else 'FAIL'} {key} {value}")
if not report['passed']:
    raise RuntimeError(f'{kind} did not meet its acceptance criteria')
