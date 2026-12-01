"""Atelier No. 3 • a dancer in a jade wrap tunic and stirrup tights."""
import bpy
import math
from mathutils import Vector, Quaternion
from math import sin, cos, pi

def build():
    def paint(name, rgb, metal=0):
        m=bpy.data.materials.new(name)
        m.diffuse_color=(*rgb,1)
        m.use_nodes=True
        bs=m.node_tree.nodes.get("Principled BSDF")
        bs.inputs["Base Color"].default_value=(*rgb,1)
        bs.inputs["Roughness"].default_value=.44
        bs.inputs["Metallic"].default_value=metal
        return m

    skin=paint("Terracotta porcelain",(.48,.196,.112))
    lip=paint("Burnt sienna",(.255,.054,.037))
    hair=paint("Espresso lacquer",(.039,.018,.025))
    braid=paint("Chestnut thread",(.102,.039,.039))
    jade=paint("Viridian jersey",(.023,.245,.225))
    deep=paint("Petrol seams",(.016,.102,.115))
    tight=paint("Midnight dance tights",(.053,.088,.143))
    white=paint("Parchment piping",(.89,.77,.53))
    gold=paint("Brushed brass",(.81,.39,.092),.65)
    shoe=paint("Ox-blood leather",(.33,.072,.049))
    mesh_objects=[]

    def loft(name, rings, mat, n=32, bone=None, sides=None):
        verts=[]; faces=[]
        for x,y,z,rx,ry in rings:
            for j in range(n):
                a=2*pi*j/n
                verts.append((x+rx*cos(a),y+ry*sin(a),z))
        faces.append(tuple(reversed(range(n))))
        for i in range(len(rings)-1):
            for j in range(n):
                k=i*n+j; l=i*n+(j+1)%n
                faces.append((k,l,l+n,k+n))
        faces.append(tuple(range(len(verts)-n,len(verts))))
        me=bpy.data.meshes.new(name); me.from_pydata(verts,[],faces); me.update()
        o=bpy.data.objects.new(name,me); bpy.context.collection.objects.link(o)
        o.data.materials.append(mat)
        for p in me.polygons: p.use_smooth=True
        if sides:
            stripe,segments=sides
            o.data.materials.append(stripe)
            for p in me.polygons[1:-1]:
                if (p.index-1)%n in segments: p.material_index=1
        mesh_objects.append((o,bone))
        return o

    def line(name, pts, radius, mat, bone=None):
        cu=bpy.data.curves.new(name,"CURVE"); cu.dimensions="3D"
        cu.bevel_depth=radius; cu.bevel_resolution=3
        sp=cu.splines.new("BEZIER"); sp.bezier_points.add(len(pts)-1)
        for bp,pt in zip(sp.bezier_points,pts):
            bp.co=pt; bp.handle_left_type=bp.handle_right_type="AUTO"
        o=bpy.data.objects.new(name,cu); bpy.context.collection.objects.link(o)
        o.data.materials.append(mat); mesh_objects.append((o,bone))
        return o

    def oval(name,pos,scale,mat,bone=None):
        bpy.ops.mesh.primitive_uv_sphere_add(segments=24,ring_count=16,location=pos)
        o=bpy.context.object; o.name=name; o.scale=scale
        bpy.ops.object.transform_apply(location=True, rotation=False, scale=True)
        o.data.materials.append(mat)
        for p in o.data.polygons: p.use_smooth=True
        mesh_objects.append((o,bone))
        return o

    def body(name,rows,mat,bone):
        return loft(name,[(0,y,z,rx,ry) for z,y,rx,ry in rows],mat,bone=bone)

    arm=bpy.data.armatures.new("Dancer skeleton")
    rig=bpy.data.objects.new("DancerRig",arm); bpy.context.collection.objects.link(rig)
    bpy.context.view_layer.objects.active=rig; rig.select_set(True)
    bpy.ops.object.mode_set(mode="EDIT")
    def bone(name,start,end,parent=None):
        b=arm.edit_bones.new(name); b.head=start; b.tail=end
        if parent: b.parent=arm.edit_bones[parent]
    bone("Pelvis",(0,0,.91),(0,0,1.04))
    bone("Spine",(0,0,1.04),(0,0,1.40),"Pelvis")
    bone("Head",(0,0,1.40),(0,0,1.68),"Spine")
    for s,t in [(1,".L"),(-1,".R")]:
        bone("Thigh"+t,(s*.092,0,.91),(s*.208,-.073,.505),"Pelvis")
        bone("Shin"+t,(s*.208,-.073,.505),(s*.276,0,.095),"Thigh"+t)
        bone("UpperArm"+t,(s*.163,0,1.37),(s*.344,-.025,1.175),"Spine")
        bone("Forearm"+t,(s*.344,-.025,1.175),(s*.45,-.104,1.016),"UpperArm"+t)
    bpy.ops.object.mode_set(mode="OBJECT")
    for s,t in [(1,".L"),(-1,".R")]:
        target=bpy.data.objects.new("AnkleTarget"+t,None); bpy.context.collection.objects.link(target)
        target.location=(s*.276,0,.095); target.empty_display_size=.025
        pb=rig.pose.bones["Shin"+t]; con=pb.constraints.new("IK"); con.target=target; con.chain_count=2; con.use_stretch=False
        rows=[(.060,.276,.00,.033,.035),(.095,.276,.00,.038,.041),(.17,.262,-.006,.037,.044),(.27,.246,-.008,.048,.057),(.36,.233,-.024,.057,.069),(.438,.221,-.052,.050,.057),(.505,.208,-.073,.054,.059),(.563,.190,-.060,.059,.067),(.65,.166,-.044,.074,.083),(.75,.138,-.029,.082,.093),(.835,.113,-.014,.081,.096),(.91,.092,0,.073,.088),(.95,.088,.002,.062,.069)]
        o=loft("Leg"+t,[(s*x,y,z,rx,ry) for z,x,y,rx,ry in rows],tight,sides=(jade,[0,31] if s==1 else [15,16]))
        a=o.vertex_groups.new(name="Thigh"+t); b=o.vertex_groups.new(name="Shin"+t)
        for v in o.data.vertices:
            w=min(1,max(0,(v.co.z-.43)/.15))
            a.add([v.index],w,"REPLACE"); b.add([v.index],1-w,"REPLACE")
        mod=o.modifiers.new("Danced silhouette","ARMATURE"); mod.object=rig; mod.use_deform_preserve_volume=True
        # Turned-out slippers share a flat, stationary sole.
        sh=loft("Shoe"+t,[(s*.309,-.062,0,.061,.120),(s*.309,-.062,.013,.063,.122),(s*.309,-.061,.030,.061,.119),(s*.299,-.039,.048,.053,.099),(s*.282,-.01,.067,.042,.062),(s*.276,0,.093,.040,.043)],shoe)
        for v in sh.data.vertices: v.co.x-=s*.30*(v.co.y+.018)
        footwear=[sh]
        for dz in [0,.018]:
            ribbon=line("Crossed instep ribbon"+t,[(s*.243,-.035,.10+dz),(s*.277,-.047,.084+dz),(s*.313,-.010,.065+dz)],.0055,white)
            footwear.append(ribbon)
        bpy.context.view_layer.update()
        for part in footwear:
            part.parent=target
            part.matrix_parent_inverse=target.matrix_world.inverted()
        loft("Sleeve"+t,[(s*x,y,z,rx,ry) for z,x,y,rx,ry in [(1.178,.342,-.025,.036,.041),(1.22,.308,-.018,.047,.046),(1.28,.260,-.008,.059,.056),(1.345,.203,0,.061,.068),(1.39,.169,.005,.043,.059),(1.403,.155,0,.025,.037)]],jade,bone="UpperArm"+t)
        loft("Bare forearm"+t,[(s*x,y,z,rx,ry) for z,x,y,rx,ry in [(1.01,.45,-.104,.023,.024),(1.08,.412,-.082,.028,.031),(1.135,.371,-.048,.040,.038),(1.18,.341,-.025,.037,.039),(1.20,.33,-.019,.033,.035)]],skin,bone="Forearm"+t)
        loft("Cuff"+t,[(s*.352,-.032,1.165,.039,.043),(s*.341,-.025,1.185,.041,.044)],white,bone="UpperArm"+t)
        loft("Palm"+t,[(s*.476,-.124,.955,.029,.014),(s*.469,-.119,.977,.031,.019),(s*.458,-.110,1.004,.025,.022),(s*.45,-.104,1.018,.022,.023)],skin,bone="Forearm"+t)
        for j in range(4):
            x=.454+.014*j; z=.961+.003*j
            line("Finger"+t,[(s*x,-.124,z),(s*(x+.007),-.128,z-.020),(s*(x+.009),-.140,z-.031-.006*(j in (1,2)))],.0065,skin,"Forearm"+t)
        line("Thumb"+t,[(s*.447,-.117,.985),(s*.433,-.129,.968),(s*.432,-.138,.953)],.009,skin,"Forearm"+t)

    body("Fitted wrap tunic",[(.873,.004,.168,.109),(.919,.006,.165,.109),(.975,.005,.140,.094),(1.046,.002,.117,.080),(1.11,0,.113,.080),(1.18,-.002,.134,.091),(1.245,-.005,.153,.104),(1.30,0,.164,.102),(1.355,.002,.177,.086),(1.387,.004,.148,.071),(1.403,0,.074,.057)],jade,"Spine")
    body("Obi",[(1.041,.002,.121,.084),(1.062,.002,.122,.085),(1.10,0,.119,.083),(1.115,0,.117,.082)],deep,"Spine")
    line("Wrap collar",[(-.077,-.047,1.397),(-.085,-.072,1.36),(-.043,-.100,1.30),(.018,-.110,1.25),(.084,-.081,1.19),(.104,-.045,1.113)],.0085,white,"Spine")
    line("Fold",[(.075,-.045,1.397),(.060,-.080,1.355),(.007,-.102,1.306),(-.030,-.106,1.281)],.005,deep,"Spine")
    for i in range(3):
        oval("Sash stud",(.048+.016*i,-.077+.006*i,1.08),(.006,.004,.006),gold,"Spine")
    body("Neck",[(1.376,0,.064,.054),(1.419,0,.049,.049),(1.465,-.003,.044,.049),(1.493,-.006,.056,.058)],skin,"Head")
    portrait=body("Portrait",[(1.453,-.033,.021,.028),(1.468,-.026,.053,.051),(1.493,-.016,.073,.069),(1.526,-.010,.085,.078),(1.555,-.003,.092,.085),(1.597,.004,.092,.088),(1.632,.009,.086,.079),(1.66,.012,.067,.065),(1.676,.012,.037,.040)],skin,"Head")
    bpy.ops.object.select_all(action="DESELECT")
    portrait.select_set(True)
    bpy.context.view_layer.objects.active=portrait
    density=portrait.modifiers.new("Porcelain surface","SUBSURF")
    density.levels=2
    bpy.ops.object.modifier_apply(modifier=density.name)
    mask=portrait.data.attributes.new(".sculpt_mask","FLOAT","POINT")
    for v in portrait.data.vertices:
        x,y,z=v.co
        distance=((abs(x)-.048)/.037)**2+((z-1.531)/.025)**2
        influence=max(0,1-distance)**2 if y<-.045 else 0
        mask.data[v.index].value=1-influence
    portrait.shape_key_add(name="Basis")
    cheeks=portrait.shape_key_add(name="Cheek sculpt")
    cheeks.value=1
    portrait.active_shape_key_index=1
    area=next(a for a in bpy.context.screen.areas if a.type=="VIEW_3D")
    region=next(r for r in area.regions if r.type=="WINDOW")
    with bpy.context.temp_override(area=area,region=region):
        bpy.ops.ed.undo_push(message="Portrait before cheek sculpt")
        bpy.ops.object.mode_set(mode="SCULPT")
        bpy.ops.sculpt.mesh_filter(type="INFLATE",strength=.0055,iteration_count=1)
    bpy.ops.object.mode_set(mode="OBJECT")
    body("Sculpted nose",[(1.521,-.084,.012,.009),(1.530,-.088,.019,.015),(1.541,-.090,.016,.018),(1.551,-.085,.010,.016),(1.572,-.077,.008,.009)],skin,"Head")
    for s in [-1,1]:
        oval("Ear",(s*.09,.002,1.543),(.017,.016,.028),skin,"Head")
        oval("Brass drop",(s*.095,-.004,1.516),(.006,.007,.011),gold,"Head")
        line("Brow",[(s*.018,-.083,1.571),(s*.042,-.079,1.580),(s*.064,-.065,1.574)],.0047,hair,"Head")
        line("Eyelid",[(s*.018,-.083,1.554),(s*.039,-.082,1.549),(s*.060,-.071,1.555)],.0034,hair,"Head")
    line("Cupid bow",[(-.024,-.082,1.503),(-.009,-.089,1.506),(0,-.090,1.504),(.009,-.089,1.506),(.024,-.082,1.503)],.0037,lip,"Head")
    line("Lower lip",[(-.018,-.083,1.50),(0,-.090,1.496),(.018,-.083,1.50)],.0035,lip,"Head")
    cap=body("Swept hair cap",[(1.573,.008,.094,.089),(1.604,.008,.096,.094),(1.636,.009,.089,.087),(1.668,.015,.066,.069),(1.685,.021,.031,.038)],hair,"Head")
    for v in cap.data.vertices:
        if v.co.z<1.58: v.co.z+=-.036*(v.co.y/.095)+.06*v.co.x
    oval("Chignon",(0,.088,1.638),(.065,.064,.068),hair,"Head")
    for j in range(13):
        a=2*pi*j/13
        line("Combed ridges",[(.093*cos(a),.008+.089*sin(a),1.574-.034*sin(a)+.006*cos(a)),(.086*cos(a+.10),.010+.083*sin(a+.10),1.628),(.060*cos(a+.25),.025+.063*sin(a+.25),1.665),(.018*cos(a+.38),.061+.025*sin(a+.38),1.675)],.002,braid,"Head")
    bpy.context.view_layer.update()
    for o,b in mesh_objects:
        if b:
            world=o.matrix_world.copy()
            o.parent=rig; o.parent_type="BONE"; o.parent_bone=b
            # Bone parents use the tail as origin.
            m=arm.bones[b].matrix_local.copy()
            m.translation=arm.bones[b].tail_local
            o.matrix_parent_inverse=m.inverted()
            o.matrix_basis=world
    def rotate(name,axis,angle,frame):
        pb=rig.pose.bones[name]; basis=pb.bone.matrix_local.to_quaternion()
        pb.rotation_quaternion=Quaternion(basis.inverted()@Vector(axis), math.radians(angle))
        pb.keyframe_insert(data_path="rotation_quaternion",frame=frame)
    for f,v in [(1,0),(17,1),(33,0)]:
        p=rig.pose.bones["Pelvis"]; p.location=(0,-.167*v,0); p.keyframe_insert(data_path="location",frame=f)
        rotate("Spine",(1,0,0),5*v,f); rotate("Head",(1,0,0),-6*v,f)
        for s,t in [(1,".L"),(-1,".R")]:
            rotate("UpperArm"+t,(0,1,0),-s*(35+8*s)*v,f)
            rotate("Forearm"+t,(0,1,0),-s*(14+5*s)*v,f)
    bpy.context.scene.frame_set(1)
    return rig
