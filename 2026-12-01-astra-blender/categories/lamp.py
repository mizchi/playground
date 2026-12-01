"""Articulated reading lamp. Local +Z runs from the lower to upper pin of each link."""
import math

import bmesh
import bpy


def build():
    def material(name, color, metallic=0, roughness=.32):
        mat = bpy.data.materials.new(name)
        mat.diffuse_color = (*color, 1)
        mat.use_nodes = True
        shader = mat.node_tree.nodes.get("Principled BSDF")
        shader.inputs["Base Color"].default_value = mat.diffuse_color
        shader.inputs["Metallic"].default_value = metallic
        shader.inputs["Roughness"].default_value = roughness
        return mat

    butter = material("Saffron • oven enamel", (.92, .55, .12), .31)
    red = material("Vermilion • powder coat", (.62, .073, .033), .37)
    brass = material("Brushed brass", (.60, .32, .082), .83)
    dark = material("Graphite • bakelite", (.023, .028, .029), .15)
    rubber = material("Woven black flex", (.009, .012, .012), 0, .72)
    ivory = material("Reflector • warm ivory", (.94, .86, .68), .17)
    glow = material("Opal diffuser", (.98, .86, .65))
    bs = glow.node_tree.nodes.get("Principled BSDF")
    bs.inputs["Emission Color"].default_value = (1, .83, .55, 1)
    bs.inputs["Emission Strength"].default_value = 2.8

    def mount(o, name, parent, pos):
        o.name = name
        o.parent = parent
        o.location = pos
        return o

    def mesh(name, verts, faces, mat, parent, pos):
        data = bpy.data.meshes.new(name)
        data.from_pydata(verts, [], faces)
        data.update()
        obj = bpy.data.objects.new(name, data)
        bpy.context.collection.objects.link(obj)
        obj.data.materials.append(mat)
        return mount(obj, name, parent, pos)

    def lathe(name, profile, mat, parent=None, pos=(0, 0, 0)):
        # Bottom-to-top exterior, then return along the inner reflector surface.
        n = 80
        vs = [(r*math.cos(i*math.tau/n), r*math.sin(i*math.tau/n), z)
              for r, z in profile for i in range(n)]
        fs = [(j*n+i, j*n+(i+1)%n, (j+1)*n+(i+1)%n, (j+1)*n+i)
              for j in range(len(profile)-1) for i in range(n)]
        fs.extend([tuple(reversed(range(n))), tuple(range(len(vs)-n, len(vs)))])
        o = mesh(name, vs, fs, mat, parent, pos)
        for p in list(o.data.polygons)[:-2]:
            p.use_smooth = True
        return o

    def pin(name, r, depth, parent, pos, mat):
        bpy.ops.mesh.primitive_cylinder_add(vertices=48, radius=r, depth=depth)
        o = mount(bpy.context.object, name, parent, pos)
        o.rotation_euler.x = math.pi / 2
        o.data.materials.append(mat)
        for p in o.data.polygons:
            p.use_smooth = len(p.vertices) == 4
        bevel = o.modifiers.new("Machined edge", "BEVEL")
        bevel.width = .0007
        bevel.segments = 3
        o.modifiers.new("Face normals", "WEIGHTED_NORMAL")
        return o

    def flex(name, points, radius, parent, mat):
        data = bpy.data.curves.new(name, "CURVE")
        data.dimensions = "3D"
        data.resolution_u = 12
        data.bevel_depth = radius
        data.bevel_resolution = 3
        spline = data.splines.new("BEZIER")
        spline.bezier_points.add(len(points)-1)
        for b, p in zip(spline.bezier_points, points):
            b.co = p
            b.handle_left_type = b.handle_right_type = "AUTO"
        o = bpy.data.objects.new(name, data)
        bpy.context.collection.objects.link(o)
        o.parent = parent
        o.data.materials.append(mat)
        return o

    base = lathe("LampBase", [(.080,0),(.083,.002),(.083,.005),(.088,.006),
                             (.089,.009),(.088,.014),(.079,.022),(.069,.025),
                             (.032,.029),(.019,.030)], butter)
    lathe("Foot • reveal", [(.083,.001),(.084,.002),(.084,.0055)], dark, base)
    lathe("Pedestal casting", [(.023,0),(.027,.003),(.025,.008),(.019,.013),
                               (.015,.037),(.013,.041)], red, base, (0,0,.027))
    lathe("Switch bezel", [(.010,0),(.011,.002),(.009,.004)], brass, base, (.053,-.021,.023))
    lathe("Push switch", [(.0065,0),(.0065,.005),(.005,.006)], dark, base, (.053,-.021,.026))

    def arm(name, length, half_width, y, thickness, parent, pos, mat):
        # Two forged cheeks. Each enclosed axle bore has a complete circular inner wall.
        vs, fs = [], []
        groups = {"Start": [], "End": []}
        for side in (-1,1):
            for end, z in [("Start",0),("End",length)]:
                start = len(vs)
                n = 32
                for layer, radius in [(0, half_width), (1, half_width),
                                      (1, .005), (0, .005)]:
                    for i in range(n):
                        a = math.tau*i/n
                        vs.append((radius*math.cos(a),side*y+(layer-.5)*thickness,
                                   z+radius*math.sin(a)))
                groups[end].extend(range(start+2*n,start+4*n))
                for row in range(4):
                    for i in range(n):
                        fs.append(tuple(start+rr*n+ii for rr,ii in [
                            (row,i), (row,(i+1)%n), ((row+1)%4,(i+1)%n), ((row+1)%4,i)]))
            # Flared flat stamped rail terminating inside the rounded bearing bosses.
            outline = [(-half_width*.91,.004),(-half_width*.56,.034),
                       (-half_width*.48,length-.031),(-half_width*.90,length-.004),
                       (half_width*.90,length-.004),(half_width*.48,length-.031),
                       (half_width*.56,.034),(half_width*.91,.004)]
            k = len(vs)
            for face in (-1,1):
                vs.extend((x,side*y+face*thickness*.46,z) for x,z in outline)
            m = len(outline)
            fs.extend([tuple(k+i for i in range(m)),tuple(reversed(range(k+m,k+2*m)))])
            fs.extend((k+i,k+m+i,k+m+(i+1)%m,k+(i+1)%m) for i in range(m))
        o = mesh(name, vs, fs, mat, parent, pos)
        bm = bmesh.new()
        bm.from_mesh(o.data)
        bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
        bm.to_mesh(o.data)
        bm.free()
        for key, indices in groups.items():
            o.vertex_groups.new(name=key).add(indices,1,"REPLACE")
        return o

    la, lb = .265, .295
    a = arm("LinkA",la,.015,.013,.006,base,(0,0,.068),red)
    b = arm("LinkB",lb,.012,.0058,.004,a,(0,0,la),butter)
    for obj,z,label in [(a,0,"Foot"),(b,0,"Elbow"),(b,lb,"Head")]:
        pin(label+" • through axle",.006,.040,obj,(0,0,z),dark)
        for side in (-1,1):
            pin(label+" • thrust washer",.012,.0028,obj,(0,side*.0178,z),dark)
            pin(label+" • brass cap",.009,.003,obj,(0,side*.020,z),brass)
            flex(label+" • screw slot", [(-.003,side*.02155,z-.001),
                                         (.003,side*.02155,z+.001)],.00055,obj,dark)
    flex("Braided supply • lower",[(0,0,0),(.014,0,.024),(.016,0,.085),
                                   (.011,0,.221),(0,0,la)],.0024,a,rubber)
    flex("Braided supply • upper",[(0,0,0),(.014,0,.020),(.012,0,.16),
                                   (.009,0,.27),(0,0,lb)],.0023,b,rubber)
    flex("Mains lead", [(-.066,.038,.012),(-.102,.057,.004),
                        (-.143,.068,.003),(-.177,.105,.003)],.0027,base,rubber)
    # The rim folds back into the reflector; the last ring is also the actual mounting collar.
    profile = [(.012,-.012),(.022,-.021),(.028,-.031),(.035,-.043),
               (.063,-.056),(.088,-.069),(.093,-.075),(.093,-.078),
               (.091,-.080),(.087,-.079),(.085,-.075),(.060,-.061),
               (.032,-.048),(.022,-.037),(.008,-.032),(.008,0)]
    shade = lathe("Shade",profile,butter,b,(0,0,lb))
    shade.data.flip_normals()
    shade.vertex_groups.new(name="Hinge").add(list(range((len(profile)-1)*80,len(profile)*80)),1,"REPLACE")
    shade.data.materials.append(ivory)
    for p in shade.data.polygons:
        if 9*80 <= p.index < 14*80:
            p.material_index = 1
    lathe("Crown • socket housing",[(.019,-.029),(.019,-.017),(.016,-.013),
                                    (.010,-.011),(.010,.001)],red,shade)
    for i in range(3):
        lathe("Socket cooling fin",[(.020,-.001),(.021,0),(.020,.001)],
              dark,shade,(0,0,-.020-.003*i))
    lathe("Opal lens",[(.006,-.066),(.019,-.063),(.025,-.057),(.026,-.051),
                       (.021,-.047)],glow,shade)
    light = bpy.data.lights.new("Reading beam", "SPOT")
    light.energy = 9
    light.color = (1,.82,.60)
    light.spot_size = math.radians(87)
    light.spot_blend = .65
    light.shadow_soft_size = .019
    emitter = bpy.data.objects.new("Emitter",light)
    bpy.context.collection.objects.link(emitter)
    mount(emitter,"Emitter",shade,(0,0,-.073))
    # The self-levelling head is directly driven by both editable hinge angles.
    driver = shade.driver_add("rotation_euler",1).driver
    for key,obj in [("shoulder",a),("elbow",b)]:
        v = driver.variables.new()
        v.name = key
        v.targets[0].id = obj
        v.targets[0].data_path = "rotation_euler[1]"
    driver.expression = "-shoulder-elbow"
    for f, shoulder, elbow in [(1,-23,70),(17,-48,124),(33,-23,70)]:
        for obj,angle in [(a,shoulder),(b,elbow)]:
            obj.rotation_euler.y = math.radians(angle)
            obj.keyframe_insert("rotation_euler",index=1,frame=f)
    bpy.context.scene.frame_set(1)
    return base
