"""A chamber musician seated on a walnut recital chair."""
from math import cos, sin, tau

import bpy
from mathutils import Vector


def paint(name, color, metal=0):
    mat = bpy.data.materials.new(name)
    mat.diffuse_color = (*color, 1)
    mat.use_nodes = True
    shader = mat.node_tree.nodes.get("Principled BSDF")
    shader.inputs["Base Color"].default_value = mat.diffuse_color
    shader.inputs["Roughness"].default_value = .42
    shader.inputs["Metallic"].default_value = metal
    return mat


def finish(name, mat, smooth=True):
    obj = bpy.context.object
    obj.name = name
    obj.data.materials.append(mat)
    if smooth:
        for face in obj.data.polygons:
            face.use_smooth = True
    return obj


def oval(name, pos, radii, mat):
    bpy.ops.mesh.primitive_uv_sphere_add(segments=24, ring_count=16, location=pos)
    obj = finish(name, mat)
    obj.scale = radii
    return obj


def box(name, pos, dims, mat, bevel=.008):
    bpy.ops.mesh.primitive_cube_add(size=1, location=pos)
    obj = finish(name, mat, False)
    obj.dimensions = dims
    bpy.ops.object.transform_apply(location=False, rotation=False, scale=True)
    mod = obj.modifiers.new("Rounded edges", "BEVEL")
    mod.width, mod.segments = bevel, 3
    bpy.ops.object.modifier_apply(modifier=mod.name)
    mod = obj.modifiers.new("Corner normals", "WEIGHTED_NORMAL")
    bpy.ops.object.modifier_apply(modifier=mod.name)
    return obj


def aim(obj, start, end):
    start, end = Vector(start), Vector(end)
    axis = end - start
    obj.location = (start + end) / 2
    obj.rotation_euler = axis.to_track_quat('Z', 'Y').to_euler()
    obj.scale.z = axis.length


def rod(name, start, end, r1, r2, mat):
    bpy.ops.mesh.primitive_cone_add(vertices=24, radius1=r1, radius2=r2, depth=1)
    obj = finish(name, mat)
    aim(obj, start, end)
    return obj


def loft(name, rows, mat):
    n = 32
    verts = [(x+rx*cos(tau*j/n), y+ry*sin(tau*j/n), z)
             for x, y, z, rx, ry in rows for j in range(n)]
    faces = [tuple(reversed(range(n)))]
    for i in range(len(rows)-1):
        for j in range(n):
            k, m = i*n+j, i*n+(j+1)%n
            faces.append((k, m, m+n, k+n))
    faces.append(tuple(range(len(verts)-n, len(verts))))
    mesh = bpy.data.meshes.new(name)
    mesh.from_pydata(verts, [], faces)
    mesh.update()
    obj = bpy.data.objects.new(name, mesh)
    bpy.context.collection.objects.link(obj)
    mesh.materials.append(mat)
    for face in mesh.polygons:
        face.use_smooth = True
    return obj


def portrait(y, z, skin, dark, lips):
    # The local origin is the chin. Nose, eyelids and ears follow the jaw profile.
    rows = [(0,-.018,.031,.042),(.018,-.016,.060,.062),
            (.056,-.008,.081,.076),(.10,0,.091,.083),
            (.15,.004,.092,.085),(.19,.008,.078,.075),(.215,.009,.045,.052)]
    loft("Head", [(0,y+dy,z+h,rx,ry) for h,dy,rx,ry in rows], skin)
    oval("Nose bridge", (0,y-.078,z+.092), (.014,.019,.029), skin)
    oval("Nose tip", (0,y-.091,z+.081), (.020,.018,.012), skin)
    for s in (-1,1):
        oval("Ear", (s*.088,y+.001,z+.091), (.016,.015,.028), skin)
        oval("Eye", (s*.038,y-.075,z+.105), (.012,.005,.005), dark)
        brow = oval("Brow", (s*.04,y-.075,z+.122), (.022,.005,.004), dark)
        brow.rotation_euler.y = s*.10
    oval("Mouth", (0,y-.077,z+.047), (.023,.004,.0035), lips)


def key(obj, frame, fields=("location",)):
    for field in fields:
        obj.keyframe_insert(data_path=field, frame=frame)


def build():
    skin = paint("Warm umber", (.48,.23,.14))
    hair = paint("Dark walnut curls", (.046,.022,.021))
    lips = paint("Madder", (.32,.078,.062))
    coat = paint("Midnight blue velvet", (.04,.09,.19))
    trouser = paint("Twilight wool", (.033,.046,.072))
    white = paint("Ecru silk", (.87,.79,.63))
    wood = paint("Varnished maple", (.49,.141,.035))
    rib = paint("Red mahogany", (.24,.059,.021))
    ebony = paint("Ebony", (.018,.015,.018))
    gold = paint("Antique brass", (.65,.37,.10), .63)
    wire = paint("Silver winding", (.65,.66,.62), .72)
    box("Chair seat", (0,.13,.455), (.43,.39,.055), rib,.023)
    for s in (-1,1):
        for y in (-.008,.275):
            rod("Chair leg",(s*.18,y,0),(s*.16,y,.45),.015,.022,rib)
        rod("Chair stile",(s*.17,.28,.45),(s*.17,.31,.86),.013,.018,rib)
    box("Curved chair back",(0,.31,.81),(.37,.046,.103),rib,.024)
    for s in (-1,1):
        hip=(s*.10,.09,.54)
        knee=(s*.24,-.225,.48)
        ankle=(s*.255,-.18,.085)
        rod("Trouser thigh",hip,knee,.094,.071,trouser)
        oval("Bent knee",knee,(.071,.073,.072),trouser)
        rod("Trouser shin",knee,ankle,.069,.044,trouser)
        box("Oxford sole",(s*.255,-.235,.018),(.108,.219,.036),ebony,.016)
        oval("Oxford upper",(s*.255,-.23,.052),(.053,.106,.050),ebony)
    loft("Dinner jacket",[(0,y,z,rx,ry) for z,y,rx,ry in [
        (.485,.105,.165,.117),(.56,.09,.178,.122),(.70,.065,.137,.103),
        (.82,.041,.144,.106),(.924,.025,.182,.113),(.989,.02,.18,.092),
        (1.023,.014,.084,.072)]],coat)
    oval("Shirt bib",(0,-.070,.957),(.080,.026,.069),white)
    for s in (-1,1):
        bowtie=oval("Bow tie",(s*.024,-.094,1.00),(.031,.014,.015),ebony)
        bowtie.rotation_euler.y=s*-.24
    rod("Neck",(0,.013,1.00),(0,-.003,1.089),.056,.047,skin)
    portrait(-.009,1.061,skin,hair,lips)
    oval("Pinned hair",(0,.012,1.236),(.095,.087,.068),hair)
    oval("Chignon",(0,.084,1.215),(.061,.058,.065),hair)
    for i in range(9):
        a=tau*i/9
        oval("Waved locks",(.078*cos(a),.012+.067*sin(a),1.218+.009*cos(a)),(.024,.022,.032),hair)
    # The scroll leans back toward the left hand as the lower bout rests between knees.
    outline=[(.19,.023),(.202,.093),(.225,.141),(.26,.174),(.30,.183),
             (.353,.176),(.39,.149),(.419,.122),(.439,.129),(.445,.146),
             (.46,.117),(.482,.105),(.512,.106),(.536,.124),(.553,.139),
             (.555,.121),(.58,.142),(.612,.147),(.645,.137),(.675,.105),
             (.696,.066),(.704,.039)]
    def cy(z):
        return -.30+.26*(z-.19)
    loft("Cello ribs",[(0,cy(z),z,w,.074) for z,w in outline],rib)
    for side in (-1,1):
        loft("Carved cello plate",[(0,cy(z)+side*.051,z,w*1.018,.034) for z,w in outline],wood)
    rod("Endpin",(0,-.348,.006),(0,cy(.21),.215),.003,.009,wire)
    oval("Rubber spike stop",(0,-.348,.007),(.010,.010,.007),ebony)
    rod("Maple neck",(0,cy(.68),.68),(0,cy(1.05),1.05),.035,.022,wood)
    rod("Fingerboard",(0,cy(.58)-.091,.58),(0,cy(1.054)-.027,1.054),.028,.019,ebony)
    oval("Scroll",(0,cy(1.074),1.074),(.031,.031,.047),wood)
    for s in (-1,1):
        for z in (1.022,1.059):
            rod("Tuning peg",(0,cy(z),z),(s*.049,cy(z),z+.006),.006,.006,ebony)
            oval("Peg paddle",(s*.048,cy(z),z+.006),(.012,.009,.014),ebony)
    bridge_y=cy(.461)-.105
    box("Bridge",(0,bridge_y+.009,.46),(.077,.02,.027),white,.004)
    rod("Tailpiece",(0,cy(.223)-.078,.223),(0,cy(.352)-.091,.352),.012,.027,ebony)
    for j in range(4):
        x=(j-1.5)*.010
        rod("Lower string",(x,cy(.338)-.095,.338),(x,bridge_y-.006,.475),.0013,.0013,wire)
        rod("Playing string",(x,bridge_y-.006,.475),(x*.75,cy(1.04)-.047,1.04),.0013,.0013,wire)
    for s in (-1,1):
        points=[(s*x,cy(z)-.080,z) for x,z in ((.074,.516),(.085,.512),(.083,.499),(.073,.48),(.067,.461),(.061,.452),(.054,.453))]
        for a,b in zip(points,points[1:]):
            rod("Sound hole",a,b,.0032,.0032,ebony)
        for pt in (points[0],points[-1]):
            oval("Sound hole eye",pt,(.006,.003,.006),ebony)
    left=[(.16,.005,.96),(.285,-.062,.77),(.039,cy(.91)-.022,.91)]
    oval("Fingering shoulder",left[0],(.059,.060,.059),coat)
    rod("Fingering sleeve",*left[:2],.058,.046,coat)
    oval("Fingering elbow",left[1],(.046,.046,.046),coat)
    rod("Raised forearm",*left[1:],.044,.028,coat)
    oval("Fingering hand",left[2],(.029,.028,.044),skin)
    for j in range(4):
        oval("Stopped finger",(.019,cy(.927-j*.012)-.044,.927-j*.012),(.023,.009,.006),skin)
    y=bridge_y+.004
    bow=box("Bow",(-.045,y-.012,.524),(.61,.008,.010),rib,.003)
    frog=box("Bow frog",(-.305,y-.004,.518),(.052,.021,.022),ebony,.003)
    ribbon=box("Horsehair",(-.041,y,.512),(.593,.005,.004),white,.001)
    tip=rod("Bow tip",(.254,y,.513),(.257,y-.012,.524),.003,.005,rib)
    hand=oval("Bow hand",(-.306,y-.005,.529),(.037,.029,.033),skin)
    mobile=[bow,frog,ribbon,tip,hand]
    for j in range(4):
        mobile.append(oval("Bow fingers",(-.325+j*.012,y-.020,.517),(.006,.012,.014),skin))
    starts=[o.location.copy() for o in mobile]
    shoulder=(-.165,.006,.97)
    oval("Bowing shoulder",shoulder,(.059,.060,.059),coat)
    upper=rod("Bowing sleeve",shoulder,(-.38,-.1,.7),.059,.047,coat)
    lower=rod("Bowing forearm",(-.38,-.1,.7),hand.location,.046,.028,coat)
    elbow=oval("Bowing elbow",(-.38,-.1,.7),(.048,.049,.048),coat)
    for frame in range(1,34):
        dx=-.0515*(1-cos(tau*(frame-1)/32))
        for obj, start in zip(mobile,starts):
            obj.location=start+Vector((dx,0,0))
            key(obj,frame)
        pivot=(-.35+dx*.67,-.109,.71+dx*.16)
        elbow.location=pivot
        key(elbow,frame)
        aim(upper,shoulder,pivot)
        aim(lower,pivot,hand.location)
        for obj in (upper,lower):
            key(obj,frame,("location","rotation_euler","scale"))
