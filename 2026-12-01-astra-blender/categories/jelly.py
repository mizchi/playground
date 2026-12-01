"""A scalloped medusa with radial canals, pleated oral arms and trailing tentacles."""
import math
import bpy
from mathutils import Vector

PI = math.pi
EAVE = .22
RADIUS = .099


def material(name, color, pearl=0):
    mat = bpy.data.materials.new(name)
    mat.diffuse_color = (*color,1)
    mat.use_nodes = True
    shader = mat.node_tree.nodes.get("Principled BSDF")
    shader.inputs["Base Color"].default_value = (*color,1)
    shader.inputs["Roughness"].default_value = .33
    shader.inputs["Coat Weight"].default_value = pearl
    shader.inputs["Subsurface Weight"].default_value = .15
    shader.inputs["Subsurface Radius"].default_value = (.003,.003,.003)
    return mat


def animate_grid(name, rows, columns, position, mat, reverse=False):
    # Sampling both poses with identical topology carries every movement into glTF.
    params = [(i/rows,j/columns) for i in range(rows+1) for j in range(columns+1)]
    faces = []
    for i in range(rows):
        for j in range(columns):
            a = i*(columns+1)+j
            face = (a,a+columns+1,a+columns+2,a+1)
            faces.append(face[::-1] if reverse else face)
    mesh = bpy.data.meshes.new(name)
    mesh.from_pydata([position(t,v,0) for t,v in params],[],faces)
    mesh.update()
    obj = bpy.data.objects.new(name,mesh)
    bpy.context.collection.objects.link(obj)
    mesh.materials.append(mat)
    for polygon in mesh.polygons:
        polygon.use_smooth = True
    obj.shape_key_add(name="Rest")
    pulse = obj.shape_key_add(name="Pulse")
    for v,(t,s) in zip(pulse.data,params):
        v.co = position(t,s,1)
    for frame,value in ((1,0),(17,1),(33,0)):
        pulse.value = value
        pulse.keyframe_insert(data_path="value",frame=frame)
    return obj


def canopy(t, a, pulse):
    theta = t*1.64
    lobe = math.cos(12*a)
    span = RADIUS*(1-.22*pulse)*math.sin(theta)*(1+.026*lobe*t**3)
    z = EAVE+(.068+.012*pulse)*math.cos(theta)+.0036*lobe*t**7
    return Vector((span*math.cos(a),span*math.sin(a),z))


def tube(pos, tangent, angle, radius):
    tangent = tangent.normalized()
    side = tangent.cross(Vector((1,0,0)))
    if side.length < .001:
        side = tangent.cross(Vector((0,1,0)))
    side.normalize()
    return pos+radius*(side*math.cos(angle)+tangent.cross(side)*math.sin(angle))


def build():
    bell = material("Moonstone opal",(.24,.67,.78),.42)
    lilac = material("Violet canal",(.36,.21,.62),.31)
    pale = material("Luminous lip",(.58,.82,.85),.37)
    rose = material("Coral oral arms",(.72,.26,.45),.29)
    thread = material("Aubergine tentacles",(.34,.18,.45),.22)
    def envelope(t,v,p):
        a = 2*PI*v
        if t<=.8:
            return canopy(t/.8,a,p)
        u=(t-.8)/.2
        rim=canopy(1,a,p)
        return Vector((rim.x*(1-u),rim.y*(1-u),rim.z+.018*math.sin(u*PI/2)))
    animate_grid("Bell",35,120,envelope,bell)
    def lip(t,v,p):
        a=t*2*PI
        edge=canopy(1,a,p)
        normal=Vector((math.cos(a),math.sin(a),0))
        return edge+.0016*(normal*math.cos(2*PI*v)+Vector((0,0,math.sin(2*PI*v))))
    animate_grid("Scalloped margin",144,8,lip,pale)
    for i in range(12):
        a0 = i*PI/6
        def canal(t,v,p):
            s=.095+.887*t
            a=a0+.085*math.sin(PI*t)+(.009+.002*t)*(v*2-1)
            pos=canopy(s,a,p)
            return pos+Vector((math.sin(s*1.64)*math.cos(a),math.sin(s*1.64)*math.sin(a),math.cos(s*1.64)))*.00035
        animate_grid("Radial canal",30,2,canal,lilac)
        def tentacle_center(t,p):
            foot=canopy(1,a0,p)
            outward=.022*math.sin(PI*t)-.009*t
            wave=(.006+.007*t)*math.sin(2*PI*t+.66*i+p*1.15)*t
            return foot+Vector((outward*math.cos(a0)-wave*math.sin(a0),
                                outward*math.sin(a0)+wave*math.cos(a0),
                                -(.154+.036*(.5+.5*math.cos(i*2.2)))*t))
        def tentacle(t,v,p):
            center=tentacle_center(t,p)
            axis=tentacle_center(t+.0001,p)-center
            return tube(center,axis,v*2*PI,(.00155-.0012*t))
        animate_grid("Marginal tentacle",42,7,tentacle,thread)
    for i in range(4):
        a0=i*PI/2+.3
        def oral_arm(t,v,p):
            a=a0+.75*math.sin(4*t+p*.9)+4.8*t
            width=(.005+.007*math.sin(PI*t))*(1-.87*t**4)
            w=(v*2-1)*width
            r=.017+.009*math.sin(5*t+i)+p*.006*t
            ripple=.004*math.sin(39*t+v*3)*abs(v*2-1)
            return (r*math.cos(a0)+w*math.cos(a)-ripple*math.sin(a),
                    r*math.sin(a0)+w*math.sin(a)+ripple*math.cos(a),
                    EAVE+.023-(.13+.016*(i%2))*t+.002*math.sin(32*t)*abs(v*2-1))
        arm=animate_grid("Pleated oral arm",68,8,oral_arm,rose)
        arm.data.materials.append(pale)
        for poly in arm.data.polygons:
            if poly.index%8 in (0,7):
                poly.material_index=1
    bpy.context.scene.frame_set(1)
