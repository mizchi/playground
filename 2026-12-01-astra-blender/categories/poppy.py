"""Papaver with four crumpled petals and a nodding unopened bud."""
import math
import bpy
from mathutils import Vector

PI = math.pi
HEIGHT = .48


def material(name, color):
    mat = bpy.data.materials.new(name)
    mat.diffuse_color = (*color, 1)
    mat.use_nodes = True
    shader = mat.node_tree.nodes.get("Principled BSDF")
    shader.inputs["Base Color"].default_value = (*color, 1)
    shader.inputs["Roughness"].default_value = .66
    return mat


def surface(name, rings, mat):
    width = len(rings[0])
    faces = [(i*width+j, (i+1)*width+j, (i+1)*width+j+1, i*width+j+1)
             for i in range(len(rings)-1) for j in range(width-1)]
    mesh = bpy.data.meshes.new(name)
    mesh.from_pydata([p for ring in rings for p in ring], [], faces)
    mesh.update()
    obj = bpy.data.objects.new(name, mesh)
    bpy.context.collection.objects.link(obj)
    mesh.materials.append(mat)
    for poly in mesh.polygons:
        poly.use_smooth = True
    return obj


def stalk(name, points, radii, mat):
    rings = []
    for i, point in enumerate(points):
        direction = Vector(points[min(i+1,len(points)-1)])-Vector(points[max(0,i-1)])
        tangent = direction.normalized()
        across = tangent.cross(Vector((0,1,0))).normalized()
        normal = tangent.cross(across)
        rings.append([Vector(point)+radii[i]*(across*math.cos(j*PI/6)+normal*math.sin(j*PI/6))
                      for j in range(13)])
    return surface(name, rings, mat)


def ball(name, pos, scale, mat):
    bpy.ops.mesh.primitive_uv_sphere_add(segments=20, ring_count=12, location=pos)
    obj = bpy.context.object
    obj.name, obj.scale = name, scale
    obj.data.materials.append(mat)
    for poly in obj.data.polygons:
        poly.use_smooth = True
    return obj


def blade(t, v, index, opening):
    # Rotation about the base opens each naturally cupped, fan-shaped petal.
    spread = (.12+.78*math.sin(PI*t*.58)**.8)*v
    angle = index*PI/2 + spread + .075*math.sin(PI*t)
    length = (.064+.005*(index%2))*t*(1-.18*v*v)
    pleat = .0018*math.sin(19*v+2*t)+.0014*math.cos(29*v-4*t)
    tilt = .15 + opening*(1.26-.23*(index%2)) + .29*v*v + .12*math.sin(PI*t)
    radius = .004+length*math.sin(tilt) + .006*math.sin(PI*t)
    z = HEIGHT+length*math.cos(tilt)+t*t*(pleat+.006*v*v)
    return radius*math.cos(angle), radius*math.sin(angle), z


def build():
    green = material("Glaucous foliage", (.08,.22,.085))
    bud = material("Hairy calyx", (.18,.32,.09))
    black = material("Blackcurrant basal blotch", (.031,.008,.021))
    gold = material("Ochre pollen", (.62,.31,.045))
    red = [material("Vermilion", (.86,.036,.014)), material("Scarlet", (.71,.018,.012))]
    spine = [(.037*math.sin(PI*t)-.012*math.sin(2*PI*t), .011*math.sin(2*PI*t), HEIGHT*t)
             for t in (i/24 for i in range(25))]
    stalk("Sinuous stem", spine, [.0034-i*.000045 for i in range(25)], green)
    base = Vector(spine[11])
    points = [base+Vector((-.107*t,.021*t,.134*math.sin(PI*t*.79))) for t in (i/20 for i in range(21))]
    stalk("Bowing pedicel",points,[.0023]*21,green)
    obj = ball("Nodding bud",points[-1]+Vector((-.005,0,-.015)),(.011,.012,.021),bud)
    obj.rotation_euler.y = .35
    for k, idx in enumerate((4,8,13)):
        origin = Vector(spine[idx])
        heading = (-.75,2.8,.48)[k]
        axis = Vector((math.cos(heading), math.sin(heading), .54))
        side = Vector((-math.sin(heading), math.cos(heading), .38))
        rows = []
        for i in range(61):
            t = i/60
            center = origin+axis*(.124-.013*k)*t+Vector((0,0,.014*math.sin(PI*t)))
            lobe = (.17+.83*(.5+.5*math.cos(10*PI*t))**.65)*math.sin(PI*t)**.73
            rows.append([center+side*.022*v*lobe-axis*.013*abs(v)*lobe
                         -Vector((0,0,.005*abs(v)*lobe)) for v in (-1,0,1)])
        surface("Pinnatifid leaf",rows,green)
    for k in range(4):
        params = [[(i/22, j/18-1) for j in range(37)] for i in range(23)]
        obj = surface("Petal."+str(k+1), [[blade(t,v,k,0) for t,v in row] for row in params],red[k%2])
        obj.data.materials.append(black)
        for p in obj.data.polygons:
            i, j = divmod(p.index,36)
            if i/22 < .26-.17*((j+.5)/18-1)**2:
                p.material_index = 1
        obj.shape_key_add(name="Folded")
        key = obj.shape_key_add(name="Open")
        for vertex, (t,v) in zip(key.data, (pair for row in params for pair in row)):
            vertex.co = blade(t,v,k,1)
        for frame,value in ((1,0),(17,1),(33,0)):
            key.value = value
            key.keyframe_insert(data_path="value",frame=frame)
    ball("Capsule",(0,0,HEIGHT+.008),(.008,.008,.009),bud)
    for i in range(28):
        a = i*2*PI/28
        x,y = math.cos(a),math.sin(a)
        tip = (.014*x,.014*y,HEIGHT+.012+.002*math.sin(i*3))
        stalk("Filament",[(.006*x,.006*y,HEIGHT),tip],[.00055,.00045],black)
        ball("Anther",tip,(.0014,.0014,.002),gold)
    bpy.context.scene.frame_set(1)
