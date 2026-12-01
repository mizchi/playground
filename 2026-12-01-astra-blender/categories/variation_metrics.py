"""Measurements of the visible props, petals, bell and rotating fan after evaluation."""
import math
import bpy
from mathutils import Vector


def world(name):
    return bpy.data.objects[name].evaluated_get(bpy.context.evaluated_depsgraph_get()).matrix_world.copy()


def span(objects, axes):
    points = []
    graph = bpy.context.evaluated_depsgraph_get()
    for obj in objects:
        obj = obj.evaluated_get(graph)
        mesh = obj.to_mesh()
        try:
            points.extend(obj.matrix_world @ v.co for v in mesh.vertices)
        finally:
            obj.to_mesh_clear()
    return max(max(p[i] for p in points)-min(p[i] for p in points) for i in axes)


def measure(kind, limits, spec, record):
    scene = bpy.context.scene
    start,end = spec['frames']
    frames = (start,spec['hero_frame'],end)
    if kind in ('cellist','porter','bellows'):
        name = {'cellist':'Bow','porter':'Parcel','bellows':'LensBoard'}[kind]
        positions, widths = [], []
        for frame in frames:
            scene.frame_set(frame)
            positions.append(world(name).translation.copy())
            if kind=='bellows':
                widths.append(span([bpy.data.objects['Bellows']],(1,)))
        first,mid,last = positions
        delta = mid-first
        travel = {'cellist':abs(delta.x),'porter':delta.z,'bellows':-delta.y}[kind]
        drift = (last-first).length
        record('prop_travel',travel>=limits['min_travel_m'],travel_m=travel)
        record('return',drift<=limits['max_return_m'],error_m=drift)
        if kind=='bellows':
            extension = widths[1]-widths[0]
            record('pleats_extend',extension>=limits['min_extension_m'],extension_m=extension)
            return [('前板の移動',travel*1000,'mm'),('蛇腹の伸び',extension*1000,'mm')]
        return [('弓の移動' if kind=='cellist' else '荷物の上昇',travel*100,'cm'),('復帰誤差',drift*1000,'mm')]
    if kind in ('jelly','poppy'):
        targets = [bpy.data.objects['Bell']] if kind=='jelly' else [
            o for o in bpy.data.collections['Subject'].objects if o.name.startswith('Petal.')]
        widths = []
        for frame in frames:
            scene.frame_set(frame)
            widths.append(span(targets,(0,1)))
        first,mid,last = widths
        ratio = mid/first
        passed = ratio>=limits['min_open_ratio'] if kind=='poppy' else ratio<=limits['max_pulse_ratio']
        record('deformation',passed,initial_m=first,peak_m=mid,ratio=ratio)
        record('return',abs(last-first)<=limits['max_return_m'],error_m=abs(last-first))
        return [('花径の変化',ratio,'倍') if kind=='poppy' else ('傘の収縮率',(1-ratio)*100,'%'),
                ('最大幅',max(widths)*100,'cm')]
    if kind!='fan':
        raise ValueError(kind)
    scene.frame_set(start)
    original = world('Rotor').to_quaternion()
    guard = world('Guard')
    turn = drift = guard_motion = 0
    for frame in range(start,end+1):
        scene.frame_set(frame)
        angle = math.degrees(2*math.acos(min(1,abs(original.dot(world('Rotor').to_quaternion())))))
        if frame==spec['hero_frame']:
            turn=angle
        if frame==end:
            drift=angle
        # Four independent local points detect both rotation and translation of the cage.
        now=world('Guard')
        for local in ((0,0,0),(.1,0,0),(0,.1,0),(0,0,.1)):
            p=Vector(local)
            guard_motion=max(guard_motion,(now@p-guard@p).length)
    record('rotor_turn',turn>=limits['min_half_turn_deg'],peak_deg=turn)
    record('fixed_guard',guard_motion<=limits['max_guard_motion_m'],motion_m=guard_motion)
    record('return',drift<=limits['max_return_deg'],error_deg=drift)
    return [('中間の回転角',turn,'°'),('復帰誤差',drift,'°')]
