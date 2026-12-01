"""Hand-shaped clay fox head. Run build_head() from Blender's Python."""
import math

import bpy


def _clay(name, rgb):
    mat = bpy.data.materials.new(name)
    mat.diffuse_color = (*rgb, 1)
    mat.use_nodes = True
    shader = mat.node_tree.nodes.get("Principled BSDF")
    shader.inputs["Base Color"].default_value = (*rgb, 1)
    shader.inputs["Roughness"].default_value = 0.72
    return mat


def _smooth(obj, mat):
    obj.data.materials.append(mat)
    for poly in obj.data.polygons:
        poly.use_smooth = True


def _oval(parent, name, center, radii, mat, tilt=0):
    bpy.ops.mesh.primitive_uv_sphere_add(segments=40, ring_count=24)
    obj = bpy.context.object
    obj.name = name
    obj.parent = parent
    obj.location = center
    obj.scale = radii
    obj.rotation_euler.y = tilt
    _smooth(obj, mat)
    return obj


def _ear(parent, side, inset, mat):
    # Rounded horizontal sections converge into a soft pointed tip.
    rings = [(0, .90), (.10, 1), (.27, .91), (.56, .64),
             (.78, .40), (.94, .17), (.99, .06)]
    size = .72 if inset else 1
    verts, faces = [], []
    for t, width in rings:
        cx = side * (.245 + .085*t)
        cz = (.235 if inset else .215) + (.31 if inset else .395)*t
        cy = (.019 if not inset else -.067) + .024*t
        for i in range(32):
            theta = math.tau*i/32
            verts.append((cx + .14*size*width*math.cos(theta),
                          cy + (.031 if inset else .108)*width*math.sin(theta), cz))
    for j in range(len(rings)-1):
        for i in range(32):
            a = j*32+i
            b = j*32+(i+1)%32
            faces.append((a, b, b+32, a+32))
    faces.extend([tuple(reversed(range(32))), tuple(range(len(verts)-32, len(verts)))])
    mesh = bpy.data.meshes.new("Rounded ear")
    mesh.from_pydata(verts, [], faces)
    obj = bpy.data.objects.new(("Ear lining" if inset else "Ear") + (".L" if side<0 else ".R"), mesh)
    bpy.context.collection.objects.link(obj)
    obj.parent = parent
    _smooth(obj, mat)
    subdiv = obj.modifiers.new("Soft clay edge", 'SUBSURF')
    subdiv.levels = 2


def _stroke(parent, name, points, radius, mat):
    data = bpy.data.curves.new(name, 'CURVE')
    data.dimensions = '3D'
    data.bevel_depth = radius
    data.bevel_resolution = 3
    spl = data.splines.new('BEZIER')
    spl.bezier_points.add(len(points)-1)
    for bp, pt in zip(spl.bezier_points, points):
        bp.co = pt
        bp.handle_left_type = bp.handle_right_type = 'AUTO'
    obj = bpy.data.objects.new(name, data)
    bpy.context.collection.objects.link(obj)
    obj.parent = parent
    data.materials.append(mat)


def _sculpt(head, strength, weight):
    mask = head.data.attributes.get(".sculpt_mask")
    if mask is None:
        mask = head.data.attributes.new(".sculpt_mask", 'FLOAT', 'POINT')
    for v in head.data.vertices:
        x, y, z = v.co
        mask.data[v.index].value = 1-weight(x,z) if y < 0 else 1
    head.data.update()
    area = next(a for a in bpy.context.screen.areas if a.type == 'VIEW_3D')
    region = next(r for r in area.regions if r.type == 'WINDOW')
    with bpy.context.temp_override(area=area, region=region):
        # Sculpt undo expects an initialized undo stack, including in background mode.
        bpy.ops.ed.undo_push(message="Fox clay baseline")
        bpy.ops.object.mode_set(mode='SCULPT')
        bpy.ops.sculpt.mesh_filter(type='INFLATE', strength=strength, deform_axis={'Y'})
        bpy.ops.object.mode_set(mode='OBJECT')


def _paint_cheeks(head, fur, cream):
    # Signed distances interpolate across triangles before the renderer mixes pigments.
    field = head.data.attributes.new("Cheek boundary", 'FLOAT', 'POINT')
    for vertex in head.data.vertices:
        x, y, z = vertex.co
        edge = -.035 + .082*(abs(x)/.42)**1.8 - .023*math.exp(-((abs(x)-.12)/.08)**2)
        field.data[vertex.index].value = min(edge-z, .07-y)
    for index, base in enumerate((fur, cream)):
        mat = base.copy()
        mat.name = "Fox face • " + base.name
        if index == 0:
            head.data.materials[0] = mat
        else:
            head.data.materials.append(mat)
        tree = mat.node_tree
        attribute = tree.nodes.new('ShaderNodeAttribute')
        attribute.attribute_name = field.name
        blend = tree.nodes.new('ShaderNodeMapRange')
        blend.interpolation_type = 'SMOOTHERSTEP'
        blend.inputs['From Min'].default_value = -.004
        blend.inputs['From Max'].default_value = .004
        mix = tree.nodes.new('ShaderNodeMixRGB')
        mix.inputs[1].default_value = fur.diffuse_color
        mix.inputs[2].default_value = cream.diffuse_color
        tree.links.new(attribute.outputs['Fac'], blend.inputs['Value'])
        tree.links.new(blend.outputs['Result'], mix.inputs[0])
        tree.links.new(mix.outputs[0], tree.nodes['Principled BSDF'].inputs['Base Color'])
    # The solid viewport uses material slot colors.
    for poly in head.data.polygons:
        poly.material_index = int(sum(field.data[i].value for i in poly.vertices) > 0)


def build_head():
    fur = _clay("Fox • burnt sienna", (.62,.195,.065))
    cream = _clay("Fox • buttermilk", (.96,.76,.52))
    lining = _clay("Fox • rosewood", (.41,.11,.075))
    ink = _clay("Fox • pine ink", (.023,.047,.043))
    glint = _clay("Fox • pearl", (1,.93,.76))
    bpy.ops.mesh.primitive_uv_sphere_add(segments=160, ring_count=96, location=(0,0,1.62))
    head = bpy.context.object
    head.name = "FoxHead"
    for v in head.data.vertices:
        v.co.x *= .42
        v.co.y *= .34
        v.co.z *= .35
    head.data.update()
    _smooth(head, fur)
    _sculpt(head, -.044, lambda x,z: math.exp(-((abs(x)-.15)/.090)**2-((z-.07)/.070)**2))
    _sculpt(head, .072, lambda x,z: math.exp(-(x/.145)**2-((z+.08)/.09)**2))
    head.data.attributes.remove(head.data.attributes[".sculpt_mask"])
    _paint_cheeks(head, fur, cream)
    for side in (-1,1):
        _ear(head,side,False,fur)
        _ear(head,side,True,lining)
        _oval(head,"Fox eye", (side*.15,-.278,.071),(.051,.038,.060),ink,side*.12)
        _oval(head,"Eye glint",(side*.15-.011,-.312,.092),(.012,.006,.013),glint)
        _oval(head,"Brow tuft",(side*.152,-.269,.148),(.040,.022,.015),cream,-side*.19)
        _stroke(head,"Smile",[(0,-.376,-.108),(side*.025,-.371,-.132),
                              (side*.050,-.362,-.130),(side*.067,-.356,-.119)],.0044,ink)
    _oval(head,"Fox nose",(0,-.392,-.079),(.052,.031,.036),ink)
    bpy.context.view_layer.update()
    return head
