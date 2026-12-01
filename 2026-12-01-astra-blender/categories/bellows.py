"""A mahogany field camera on a brass focusing rack. Dimensions in metres."""
import math

import bpy
from mathutils import Vector


def finish(name, rgb, metal=0, rough=.42):
    m = bpy.data.materials.new(name)
    m.diffuse_color = (*rgb, 1)
    m.use_nodes = True
    p = m.node_tree.nodes.get("Principled BSDF")
    p.inputs["Base Color"].default_value = m.diffuse_color
    p.inputs["Metallic"].default_value = metal
    p.inputs["Roughness"].default_value = rough
    return m


def assign(o, name, mat, bevel=0):
    o.name = name
    o.data.materials.append(mat)
    if bevel:
        b = o.modifiers.new("Soft machined edges", "BEVEL")
        b.width, b.segments = bevel, 3
        o.modifiers.new("Face normals", "WEIGHTED_NORMAL")
    return o


def box(name, pos, dims, mat, bevel=.001):
    bpy.ops.mesh.primitive_cube_add(size=1, location=pos)
    o = bpy.context.object
    o.dimensions = dims
    bpy.ops.object.transform_apply(location=False, rotation=False, scale=True)
    return assign(o, name, mat, bevel)


def axle(name, a, b, radius, mat):
    a, b = Vector(a), Vector(b)
    bpy.ops.mesh.primitive_cylinder_add(vertices=64, radius=radius, depth=(b-a).length,
                                        location=(a+b)/2)
    o = bpy.context.object
    o.rotation_euler = (b-a).to_track_quat('Z','Y').to_euler()
    return assign(o, name, mat, min(.00045, radius/5))


def build():
    wood = finish("Polished mahogany", (.24,.058,.024))
    darkwood = finish("End grain", (.115,.025,.012))
    gold = finish("Lacquered brass", (.67,.39,.13), .72, .29)
    black = finish("Blackened brass", (.043,.037,.031), .56)
    leather = finish("Oxblood bellows leather", (.105,.021,.020), 0, .58)
    glass = finish("Blue coated optical glass", (.018,.092,.132), .68,.12)
    ground = finish("Ground glass", (.28,.37,.35), .16,.48)
    z = .098
    box("Cherry focusing bed", (0,-.018,.012), (.128,.198,.019), wood,.003)
    for x in [-.055,.055]:
        box("Bed runner", (x,-.018,.003), (.013,.194,.006), darkwood)
        box("Brass focusing rail", (x,-.018,.024), (.007,.188,.006), gold)
    box("Rear standard", (0,.065,z), (.160,.019,.144), wood,.003)
    box("Film back rebate", (0,.077,z), (.140,.009,.124), darkwood)
    box("Frosted focusing screen", (0,.082,z), (.120,.002,.101), ground)
    for x in [-.075,.075]:
        box("Rear upright binding", (x,.065,z), (.005,.021,.142), gold)
        axle("Tilt lock", (x,.059,.044), (x+math.copysign(.009,x),.059,.044), .007,gold)

    rear, front = .056, -.016
    verts, faces = [], []
    edge_wax = finish("Waxed leather fold edges", (.055,.010,.009), 0,.46)
    rings = [(0,0)]
    for fold in range(12):
        rings.extend([((fold+.10)/12,.001), ((fold+.50)/12,.006), ((fold+.90)/12,.001),
                      ((fold+1)/12,0)])
    for i, (t, inset) in enumerate(rings):
        w = .070-.019*t - inset
        h = .062-.017*t - inset
        chamfer = .006
        ring = [(-w+chamfer,-h), (w-chamfer,-h), (w,-h+chamfer),
                (w,h-chamfer), (w-chamfer,h), (-w+chamfer,h),
                (-w,h-chamfer), (-w,-h+chamfer)]
        for x, height in ring:
            verts.append((x,(front-rear)*t,height))
        if i:
            for j in range(8):
                a = (i-1)*8+j
                b = (i-1)*8+(j+1)%8
                faces.append((a,b,b+8,a+8))
    mesh = bpy.data.meshes.new("Hand folded leather")
    mesh.from_pydata(verts, [], faces)
    mesh.update()
    folds = bpy.data.objects.new("Bellows", mesh)
    bpy.context.collection.objects.link(folds)
    folds.location = (0,rear,z)
    mesh.materials.append(leather)
    mesh.materials.append(edge_wax)
    for poly in mesh.polygons:
        if poly.index//8 % 4 in (0,3):
            poly.material_index = 1
    board = box("LensBoard", (0,front-.004,z), (.113,.009,.100), wood,.0025)

    def mounted(o):
        o.location -= board.location
        o.parent = board
        return o

    mounted(box("Lens mounting plate", (0,front-.010,z), (.087,.004,.082), black,.003))
    for x in [-.050,.050]:
        mounted(box("Rise slide", (x,front-.011,.083), (.006,.004,.114), gold))
        for height in [.061,.135]:
            mounted(axle("Standard screw",(x,front-.013,height),(x,front-.015,height),.0024,black))
    mounted(box("Travel carriage", (0,front,.029), (.121,.019,.008), black))
    for x in [-.054,.054]:
        mounted(axle("Rise support", (x,front,.032),(x,front,.067),.004,gold))
    mounted(axle("Focusing thumbwheel", (.061,front,.030),(.069,front,.030),.009,gold))
    for name, start, end, radius, mat in [
        ("Lens flange",.011,.015,.032,gold), ("Shutter case",.015,.027,.030,black),
        ("Aperture ring",.027,.031,.0265,gold), ("Lens barrel",.031,.044,.023,black),
        ("Lens hood",.044,.048,.025,gold), ("Optical surround",.048,.049,.022,black),
        ("Front element",.049,.0496,.0176,glass)]:
        mounted(axle(name,(0,front-start,z),(0,front-end,z),radius,mat))
    bpy.ops.mesh.primitive_uv_sphere_add(segments=48,ring_count=24,location=(0,front-.0496,z))
    element = bpy.context.object
    element.scale = (.0175,.003,.0175)
    for poly in element.data.polygons:
        poly.use_smooth = True
    mounted(assign(element,"Convex optical element",glass))
    mounted(axle("Shutter release", (.018,front-.022,z+.020),(.028,front-.022,z+.032),.0017,gold))
    for frame, extension in [(1,0),(17,.047),(33,0)]:
        board.location.y = front-.004-extension
        board.keyframe_insert(data_path="location",frame=frame)
        folds.scale.y = 1+extension/(rear-front)
        folds.keyframe_insert(data_path="scale",frame=frame)
    bpy.context.scene.frame_set(1)
