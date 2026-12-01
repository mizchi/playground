"""Clay fox body, two-link reaching arm and contact animation."""
import math

import bpy
from mathutils import Vector


def build_body_and_motion():
    scene = bpy.context.scene
    if bpy.context.object and bpy.context.object.mode != 'OBJECT':
        bpy.ops.object.mode_set(mode='OBJECT')

    def clay(name, color):
        mat = bpy.data.materials.new(name)
        mat.diffuse_color = (*color, 1)
        mat.use_nodes = True
        shader = mat.node_tree.nodes.get('Principled BSDF')
        shader.inputs['Base Color'].default_value = (*color, 1)
        shader.inputs['Roughness'].default_value = .83
        return mat

    rust = clay('Fox • burnt sienna', (.62, .174, .047))
    ivory = clay('Fox • vanilla', (.97, .78, .52))
    cocoa = clay('Fox • dark paws', (.12, .048, .028))
    pad = clay('Fox • paw beans', (.42, .171, .104))
    line = clay('Fox • toe seams', (.065, .028, .020))
    shoulder = Vector((.30, 0, 1.28))
    elbow = Vector((.525, -.030, 1.035))
    rest = Vector((.72, -.09, .86))
    armature = bpy.data.armatures.new('Fox skeleton')
    rig = bpy.data.objects.new('FoxRig', armature)
    scene.collection.objects.link(rig)
    bpy.context.view_layer.objects.active = rig
    rig.select_set(True)
    bpy.ops.object.mode_set(mode='EDIT')

    def bone(name, head, tail, parent=None, connected=False):
        b = armature.edit_bones.new(name)
        b.head, b.tail = head, tail
        if parent:
            b.parent = armature.edit_bones[parent]
            b.use_connect = connected

    bone('Pelvis', (0, 0, .28), (0, 0, .71))
    bone('Spine', (0, 0, .71), (0, 0, 1.25), 'Pelvis', True)
    bone('Head', (0, 0, 1.25), (0, 0, 1.82), 'Spine', True)
    bone('Upper.Reach', shoulder, elbow, 'Spine')
    bone('Fore.Reach', elbow, rest, 'Upper.Reach', True)
    bone('Arm.Rest', (-.27, 0, 1.19), (-.33, -.18, .78), 'Spine')
    for side, x in [('L', -.21), ('R', .21)]:
        bone('Leg.' + side, (x, 0, .55), (x, -.10, .18), 'Pelvis')
    bone('Tail', (0, .16, .45), (-.60, .23, .60), 'Pelvis')
    bpy.ops.object.mode_set(mode='OBJECT')
    armature.display_type = 'OCTAHEDRAL'

    def mesh(name, verts, faces, mats):
        data = bpy.data.meshes.new(name)
        data.from_pydata(verts, [], faces)
        data.update()
        obj = bpy.data.objects.new(name, data)
        scene.collection.objects.link(obj)
        for mat in mats:
            data.materials.append(mat)
        for face in data.polygons:
            face.use_smooth = True
        return obj

    def bind(obj, name):
        group = obj.vertex_groups.new(name=name)
        group.add(list(range(len(obj.data.vertices))), 1, 'REPLACE')
        modifier = obj.modifiers.new('Skeleton', 'ARMATURE')
        modifier.object = rig
        obj.parent = rig
        return obj

    def oval(name, pos, radii, material, joint, tilt=0):
        bpy.ops.mesh.primitive_uv_sphere_add(segments=40, ring_count=24, location=pos)
        obj = bpy.context.object
        obj.name = name
        obj.scale = radii
        obj.rotation_euler.y = tilt
        bpy.ops.object.transform_apply(location=False, rotation=True, scale=True)
        obj.data.materials.append(material)
        for face in obj.data.polygons:
            face.use_smooth = True
        return bind(obj, joint)

    oval('Round haunch', (0, .035, .69), (.355, .295, .49), rust, 'Pelvis')
    oval('Chest', (0, .01, 1.02), (.32, .263, .36), rust, 'Spine')
    oval('Cream bib', (0, -.192, 1.08), (.222, .108, .275), ivory, 'Spine')
    for i, x in enumerate((-.11, 0, .11)):
        oval('Bib tuft ' + str(i), (x, -.232, .94 + abs(x)*.36),
             (.077, .056, .116), ivory, 'Spine', -x * 2)
    for side, x in [('L', -.205), ('R', .205)]:
        joint = 'Leg.' + side
        oval('Hind leg ' + side, (x, .025, .368), (.168, .17, .245), rust, joint)
        oval('Hind paw ' + side, (x, -.073, .164), (.148, .198, .13), cocoa, joint)
        for i, dx in enumerate((-.038, .038)):
            oval('Toe groove ' + side + str(i), (x+dx, -.247, .201),
                 (.005, .012, .020), line, joint)
    oval('Resting arm', (-.299, -.079, 1.003), (.104, .111, .226), rust, 'Arm.Rest', -.17)
    oval('Resting paw', (-.332, -.14, .845), (.104, .119, .127), cocoa, 'Arm.Rest', -.15)

    # Profiles are swept in the XZ plane. The first transverse axis is +Y.
    def sweep(name, centers, widths, depths, mats, selector, sides=40):
        verts, faces, indices = [], [], []
        for i, center in enumerate(centers):
            tangent = centers[min(i+1, len(centers)-1)] - centers[max(i-1, 0)]
            tangent.normalize()
            across = tangent.cross(Vector((0, 1, 0))).normalized()
            depth_axis = across.cross(tangent)
            for j in range(sides):
                angle = 2*math.pi*j/sides
                verts.append(center + across * (widths[i]*math.cos(angle))
                             + depth_axis * (depths[i]*math.sin(angle)))
            if i:
                for j in range(sides):
                    a, b = (i-1)*sides+j, (i-1)*sides+(j+1)%sides
                    faces.append((a, a+sides, b+sides, b))
                    indices.append(selector(i, j, sides))
        faces.extend((tuple(range(sides)), tuple(reversed(range(len(verts)-sides,len(verts))))))
        indices.extend((0, len(mats)-1))
        obj = mesh(name, verts, faces, mats)
        for face, index in zip(obj.data.polygons, indices):
            face.material_index = index
        return obj

    # A curled plume with a cream brush, broad near the bend and pointed at its tip.
    tail_profile = [
        ((.025,.19,.47),.051), ((-.12,.255,.39),.113), ((-.33,.26,.38),.153),
        ((-.51,.25,.435),.174), ((-.65,.225,.555),.164),
        ((-.716,.19,.689),.144), ((-.736,.161,.812),.117),
        ((-.757,.14,.919),.082), ((-.802,.122,1.013),.044),
        ((-.844,.115,1.066),.008)]
    tail = sweep('Tail plume', [Vector(p) for p, r in tail_profile],
                 [r for p,r in tail_profile], [r*.88 for p,r in tail_profile],
                 [rust,ivory], lambda i,j,n: int(i >= 6 + int(math.cos(6*math.pi*j/n)>.25)))
    sub = tail.modifiers.new('Round plume', 'SUBSURF')
    sub.levels = sub.render_levels = 2
    bind(tail, 'Tail')

    target = bpy.data.objects.new('ReachTarget', None)
    scene.collection.objects.link(target)
    target.empty_display_size = .065
    pole = bpy.data.objects.new('ReachPole', None)
    scene.collection.objects.link(pole)
    pole.location = (.83, .15, .75)
    pole.empty_display_size = .05
    ik = rig.pose.bones['Fore.Reach'].constraints.new('IK')
    ik.target, ik.pole_target, ik.chain_count = target, pole, 2
    for name in ('Upper.Reach', 'Fore.Reach'):
        rig.pose.bones[name].ik_stretch = 0

    # Choose roll that preserves the authored elbow bend at the start pose.
    target.location = rest
    def elbow_error(angle):
        ik.pole_angle = angle
        bpy.context.view_layer.update()
        return (rig.pose.bones['Upper.Reach'].tail - elbow).length
    angles = [math.radians(d) for d in range(-180, 180, 10)]
    angle = min(angles, key=elbow_error)
    angle = min((angle + math.radians(k/10) for k in range(-100,101)), key=elbow_error)
    ik.pole_angle = angle

    ts = [-.105, -.085, -.035] + [i/24 for i in range(25)] + [1+i/24 for i in range(1,25)]
    centers, widths, depths = [], [], []
    for t in ts:
        centers.append(shoulder.lerp(elbow,t) if t<=1 else elbow.lerp(rest,t-1))
        if t<0:
            r = .099 * math.sqrt(max(.006, 1-(t/.106)**2))
        elif t<=1:
            r = .100 - .027*t
        else:
            u = t-1
            r = (.074 + .014*math.exp(-((u-.63)/.24)**2)) * math.sqrt(min(1,max(.0004,(1-u)/.21)))
        widths.append(r)
        depths.append(r*.88)
    arm = sweep('ReachArm', centers,widths,depths,[rust,cocoa],
                lambda i,j,n: int(ts[i] > 1.44 + .035*math.cos(2*math.pi*j/n)))
    groups = [arm.vertex_groups.new(name=n) for n in ('Upper.Reach','Fore.Reach','PawTip')]
    for i,t in enumerate(ts):
        ids = list(range(i*40, (i+1)*40))
        blend = max(0,min(1,(t-.70)/.60))
        blend = blend*blend*(3-2*blend)
        if blend<1:
            groups[0].add(ids, 1-blend, 'REPLACE')
        if blend>0:
            groups[1].add(ids, blend, 'REPLACE')
        if i==len(ts)-1:
            groups[2].add(ids, 1, 'REPLACE')
    arm.parent = rig
    mod = arm.modifiers.new('Arm skin', 'ARMATURE')
    mod.object = rig
    mod.use_deform_preserve_volume = True
    lower = (rest-elbow).normalized()
    across = lower.cross(Vector((0,1,0))).normalized()
    for i,(u,offset,rad) in enumerate(((.63,0,.034),(.80,-.033,.016),(.86,0,.018),(.80,.033,.016))):
        pos = elbow.lerp(rest,u) + across*offset + Vector((0,-.067 if i==0 else -.059,0))
        oval('Reach paw pad ' + str(i), pos, (rad,.014,rad*.86), pad,'Fore.Reach')

    scene.frame_start, scene.frame_end, scene.render.fps = 1,49,24
    for frame, point in [(1,rest),(7,(.766,-.126,.984)),(13,(.792,-.157,1.265)),
                         (21,(.72,-.09,1.48)),(29,(.72,-.09,1.48)),
                         (37,(.795,-.136,1.28)),(43,(.77,-.105,1.005)),(49,rest)]:
        target.location = point
        target.keyframe_insert(data_path='location',frame=frame,group='Reach')
    action = target.animation_data.action
    action.name = 'Raise paw • touch • return'
    for layer in action.layers:
        for strip in layer.strips:
            for bag in strip.channelbags:
                for curve in bag.fcurves:
                    for key in curve.keyframe_points:
                        key.interpolation = 'BEZIER'
                        key.handle_left_type = key.handle_right_type = 'AUTO_CLAMPED'
    scene.frame_set(1)
    return rig
