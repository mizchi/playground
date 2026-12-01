"""Three pressed-aluminium blades in a spun-wire safety cage."""
import math

import bpy
from mathutils import Vector


def enamel(name, color, metallic=0, roughness=.34):
    m = bpy.data.materials.new(name)
    m.diffuse_color = (*color,1)
    m.use_nodes = True
    p = m.node_tree.nodes.get("Principled BSDF")
    p.inputs["Base Color"].default_value = m.diffuse_color
    p.inputs["Metallic"].default_value = metallic
    p.inputs["Roughness"].default_value = roughness
    return m


def oval(name, xyz, radii, material):
    bpy.ops.mesh.primitive_uv_sphere_add(segments=56, ring_count=28, location=xyz)
    o = bpy.context.object
    o.name, o.scale = name, radii
    o.data.materials.append(material)
    for poly in o.data.polygons:
        poly.use_smooth = True
    return o


def wires(name, paths, gauge, material):
    data = bpy.data.curves.new(name, "CURVE")
    data.dimensions = '3D'
    data.resolution_u = 1
    data.bevel_depth, data.bevel_resolution = gauge, 3
    data.use_fill_caps = True
    for points, closed in paths:
        spl = data.splines.new("POLY")
        spl.points.add(len(points)-1)
        for point, xyz in zip(spl.points, points):
            point.co = (*xyz,1)
        spl.use_cyclic_u = closed
    o = bpy.data.objects.new(name, data)
    bpy.context.collection.objects.link(o)
    data.materials.append(material)
    bpy.context.view_layer.objects.active = o
    o.select_set(True)
    for other in list(bpy.context.selected_objects):
        if other != o:
            other.select_set(False)
    bpy.ops.object.convert(target="MESH")
    for poly in o.data.polygons:
        poly.use_smooth = True
    return o


def build():
    mint = enamel("Celadon stove enamel", (.175,.49,.405),.30)
    green = enamel("Deep green trim", (.039,.132,.110),.38)
    nickel = enamel("Brushed nickel", (.46,.52,.51),.78)
    blade = enamel("Warm brushed aluminium", (.63,.49,.29),.61)
    ivory = enamel("Ivory switch", (.87,.75,.52))
    rubber = enamel("Graphite rubber", (.022,.028,.029),0,.65)
    z = .244
    tau = math.tau
    def radial(radius, angle, y):
        return (radius*math.cos(angle), y, z+radius*math.sin(angle))
    def ring(radius,y):
        return ([radial(radius,tau*i/96,y) for i in range(96)],True)

    oval("Rubber foot", (0,.014,.008), (.083,.079,.008), rubber)
    oval("Cast pedestal", (0,.014,.020), (.085,.080,.019),mint)
    oval("Switch escutcheon", (0,-.040,.034),(.018,.013,.003),green)
    oval("Two speed rocker", (0,-.042,.037),(.009,.009,.005),ivory)
    oval("Cast upright", (0,.047,.105),(.023,.021,.090),mint)
    oval("Swivel block", (0,.048,.175),(.037,.021,.030),green)
    arms=[]
    for sign in [-1,1]:
        arm=[(.021,.163),(.039,.171),(.060,.190),(.068,.207),(.068,.244)]
        arms.append(([(sign*x,.047,h) for x,h in arm],False))
        oval("Tilt knob",(sign*.068,.047,z),(.011,.013,.013),nickel)
    wires("Tubular cradle",arms,.0052,mint)
    oval("Motor casting",(0,.069,z),(.065,.058,.059),mint)
    wires("Drive spindle",[([(0,0,z),(0,.030,z)],False)],.008,nickel)
    for y,r in [(.107,.049),(.114,.042),(.119,.034)]:
        wires("Motor cooling band",[ring(r,y)],.0017,green)
    oval("Oscillation selector", (0,.076,z+.054),(.008,.008,.009),ivory)

    # At both faces the concentric wires lie on a shallow dished surface.
    def face_y(r,side):
        return side*(.016+.030*(1-(r/.137)**2))
    hoops=[ring(.138,-.012),ring(.138,.012)]
    spokes=[]
    for side in [-1,1]:
        for r in ([.045,.072,.099,.121,.136] if side < 0 else [.068,.099,.121,.136]):
            hoops.append(ring(r,face_y(r,side)))
        for i in range(20):
            angle = tau*i/20
            path=[]
            for j in range(19):
                t=j/18
                root = .022 if side < 0 else .068
                r=root+(.138-root)*t
                path.append(radial(r,angle+.16*(1-t),face_y(r,side)))
            path.append(radial(.138,angle,.012*side))
            spokes.append((path,False))
    wires("Guard",hoops,.00135,nickel)
    wires("Guard radial stays",spokes,.00110,nickel)
    for i in range(4):
        a=tau*(i+.5)/4
        wires("Rim clasp",[([radial(.138,a,y) for y in [-.014,.014]],False)],.0027,green)
    oval("Maker's badge", (0,-.046,z),(.025,.005,.025),mint)
    wires("Badge bezel",[ring(.023,-.048)],.00125,nickel)
    # A raised pair of wing-shaped strokes forms the badge emblem.
    wires("Wing emblem",[([(-.012,-.051,z+.004),(-.003,-.052,z-.003),
                            (.012,-.051,z+.008)],False),
                          ([(-.007,-.051,z-.003),(-.002,-.052,z-.007),
                            (.008,-.051,z+.001)],False)],.0012,ivory)
    rotor=oval("Rotor",(0,0,z),(.022,.014,.022),green)
    bpy.context.view_layer.objects.active=rotor
    bpy.ops.object.transform_apply(location=False,rotation=False,scale=True)
    # Spanwise profile has zero chord at the rounded tip and twist along the span.
    for i in range(3):
        verts=[]
        faces=[]
        for j in range(33):
            t=j/32
            r=.014+.112*t
            mid=tau*i/3+.68*t
            half=.40*(math.sin(math.pi*t)**.57)+.20*(1-t)+.008
            for k in range(9):
                u=(k-4)/4
                a=mid+u*half
                verts.append((r*math.cos(a),u*(.003+.004*t)+.002*(1-u*u),r*math.sin(a)))
            if j:
                for k in range(8):
                    n=(j-1)*9+k
                    faces.append((n,n+9,n+10,n+1))
        mesh=bpy.data.meshes.new("Formed blade")
        mesh.from_pydata(verts,[],faces)
        mesh.update()
        o=bpy.data.objects.new("Swept blade",mesh)
        bpy.context.collection.objects.link(o)
        o.parent=rotor
        mesh.materials.append(blade)
        for poly in mesh.polygons:
            poly.use_smooth=True
        solid=o.modifiers.new("Hem thickness","SOLIDIFY")
        solid.thickness=.001
    dot=oval("Blade inspection seal",(.092*math.cos(.45),-.002,z+.092*math.sin(.45)),
             (.004,.001,.004),green)
    dot.location.z-=z
    dot.parent=rotor
    for f,a in [(1,0),(17,math.pi),(33,tau)]:
        rotor.rotation_euler.y=a
        rotor.keyframe_insert(data_path="rotation_euler",frame=f)
    action=rotor.animation_data.action
    for layer in action.layers:
        for strip in layer.strips:
            for bag in strip.channelbags:
                for curve in bag.fcurves:
                    for key in curve.keyframe_points:
                        key.interpolation="LINEAR"
    bpy.context.scene.frame_set(1)
