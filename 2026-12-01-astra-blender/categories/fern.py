"""羽片・小羽片・葉軸を実寸で組み立てるシダ属の習作。"""
import math
import random

import bpy
from mathutils import Vector


def build():
    rng = random.Random(418)
    up = Vector((0, 0, 1))

    def material(name, color, roughness=.46):
        mat = bpy.data.materials.new(name)
        mat.diffuse_color = (*color, 1)
        mat.use_nodes = True
        shader = mat.node_tree.nodes.get("Principled BSDF")
        shader.inputs["Base Color"].default_value = (*color, 1)
        shader.inputs["Roughness"].default_value = roughness
        shader.inputs["Subsurface Weight"].default_value = .045
        return mat

    leaves = [material(n, c) for n, c in [
        ("深緑", (.027, .137, .042)), ("萌黄", (.116, .31, .056)),
        ("常緑", (.064, .223, .041)), ("葉裏", (.128, .255, .076)),
        ("羽軸", (.216, .31, .077)), ("葉脈", (.136, .259, .057)),
        ("若い葉軸", (.258, .366, .092)), ("鱗片", (.192, .078, .029))]]

    for mat in leaves[:3]:
        nodes = mat.node_tree.nodes
        links = mat.node_tree.links
        mix = nodes.new("ShaderNodeMixRGB")
        mix.inputs[1].default_value = mat.diffuse_color
        mix.inputs[2].default_value = leaves[3].diffuse_color
        links.new(nodes.new("ShaderNodeNewGeometry").outputs["Backfacing"], mix.inputs[0])
        links.new(mix.outputs[0], nodes.get("Principled BSDF").inputs["Base Color"])

    def geometry():
        return [], [], []

    def face(g, indices, mat):
        g[1].append(indices)
        g[2].append(mat)

    def tube(g, path, radii, mat, sides=6):
        start = len(g[0])
        for j, point in enumerate(path):
            tangent = (path[min(j+1, len(path)-1)] - path[max(j-1, 0)]).normalized()
            ref = Vector((0, 1, 0))
            if abs(tangent.dot(ref)) > .95:
                ref = up
            u = tangent.cross(ref).normalized()
            v = tangent.cross(u)
            for i in range(sides):
                a = 2*math.pi*i/sides
                g[0].append(point + radii[j]*(u*math.cos(a) + v*math.sin(a)))
                if j:
                    k = start + j*sides
                    h = (i+1) % sides
                    face(g, (k-sides+i, k-sides+h, k+h, k+i), mat)
        face(g, tuple(range(start+sides-1, start-1, -1)), mat)
        face(g, tuple(range(len(g[0])-sides, len(g[0]))), mat)

    def finish(name, g):
        mesh = bpy.data.meshes.new(name)
        mesh.from_pydata(g[0], [], g[1])
        mesh.update()
        obj = bpy.data.objects.new(name, mesh)
        bpy.context.collection.objects.link(obj)
        for mat in leaves:
            mesh.materials.append(mat)
        for poly, idx in zip(mesh.polygons, g[2]):
            poly.material_index = idx
            poly.use_smooth = True
        obj.shape_key_add(name="静止")
        key = obj.shape_key_add(name="風")
        for vert in key.data:
            x, y, z = vert.co
            bend = (max(z, 0)/.57)**1.8
            vert.co += Vector((.061*bend, .008*bend, -.012*bend))
        for frame, value in ((1, 0), (17, 1), (33, 0)):
            key.value = value
            key.keyframe_insert(data_path="value", frame=frame)
        return obj

    # 方向、地上高、張り出し、最大羽片長、葉の対数。
    fronds = [(5, .57, .053, .128, 16), (164, .365, .30, .098, 13),
              (12, .318, .314, .10, 14), (53, .451, .228, .090, 14),
              (135, .46, .22, .082, 15), (225, .205, .245, .081, 12),
              (319, .19, .234, .079, 13)]
    for number, (deg, height, reach, width, pairs) in enumerate(fronds):
        a = math.radians(deg)
        outward = Vector((math.cos(a), math.sin(a), 0))
        across = Vector((1, .11, 0)) if number == 0 else Vector((-math.sin(a), math.cos(a), 0))
        if number:
            across = (across + up*(.46 if number%2 else -.44)).normalized()

        def stem(t):
            return (outward*(reach*t**1.62) + up*(height*(1.58*t-.58*t*t))
                    + Vector((0, .019*math.sin(math.pi*t), 0))*t)

        g = geometry()
        path = [stem(i/40) for i in range(41)]
        tube(g, path, [.00038+.0026*(1-i/40)**.83 for i in range(41)], 4, 8)
        axis = finish("FernSpine" if not number else f"Frond.{number:02}.Spine", g)
        if not number:
            for name, offset in (("Base", 0), ("Tip", 40*8)):
                axis.vertex_groups.new(name=name).add(list(range(offset, offset+8)), 1, 'REPLACE')
        for i in range(pairs):
            q = i/(pairs-1)
            for s, side in [(-1, "L"), (1, "R")]:
                t = .17 + .81*q + (.006 if s > 0 else 0)
                root = stem(t)
                along = (stem(t+.001)-root).normalized()
                lateral = (across - along*along.dot(across)).normalized()*s
                normal = lateral.cross(along).normalized()
                if normal.y > 0:
                    normal.negate()
                length = width*(.07+.93*(1-q**1.49))*(.71+.29*math.sin(min(q*3.5,1)*math.pi/2))
                length *= rng.uniform(.96, 1.04)
                tilt = rng.uniform(.26, .40)+.23*q

                def rib(u):
                    return root + length*(lateral*u + along*(tilt*u+.15*u*u)
                                          + normal*(.10*math.sin(math.pi*u)-.05*u*u))
                g = geometry()
                steps = 12
                tube(g, [rib(j/steps) for j in range(steps+1)],
                     [length*(.009*(1-j/steps)+.0014) for j in range(steps+1)], 4)
                count = round(5+6*(1-q))
                shade = rng.choice([0, 2, 2, 2, 1]) if number else rng.choice([1, 2, 2])
                for j in range(count):
                    u = .045 + .89*j/count
                    for edge in [-1, 1]:
                        anchor = rib(u + (.018 if edge == 1 else 0))
                        finger = length*(.23*(1-u)**.67+.027)
                        heading = (edge*along + lateral*(.35+u*.9)).normalized()
                        transverse = normal.cross(heading).normalized()
                        start = len(g[0])
                        for k in range(12):
                            f = k/11
                            center = anchor + heading*finger*f + lateral*(finger*.17*f*f)
                            center += normal*(finger*.12*math.sin(math.pi*f))
                            half = finger*(.004+.208*math.sin(math.pi*f)**.71)
                            half *= 1 if k%2 else .77
                            g[0].extend([center-transverse*half, center+normal*half*.28, center+transverse*half])
                            if k:
                                v = start+3*k
                                face(g, (v-3,v,v+1,v-2), shade)
                                face(g, (v-2,v+1,v+2,v-1), shade)
                        # 細い隆起で羽片の折れ目と葉脈を表現。
                        pts = [g[0][start+k*3+1] for k in (0, 3, 6, 9)]
                        tube(g, pts, [finger*r for r in (.012, .009, .006, .002)], 5, 3)
                name = f"Leaflet.{side}.{i+1:02}" if not number else f"Frond.{number:02}.{side}.{i+1:02}"
                finish(name, g)

    for i, (x, h) in enumerate([(-.041, .178), (.035, .113)]):
        g = geometry()
        rad = h*.116
        center = Vector((x, -.029, h))
        path = [Vector((x*t**1.5 + rad*t*t, -.029*t, h*t)) for t in [j/26 for j in range(27)]]
        for j in range(1, 83):
            angle = j/82*math.pi*2.9
            r = rad*(1-.93*j/82)
            path.append(center + Vector((r*math.cos(angle), 0, r*math.sin(angle))))
        tube(g, path, [.0029*(1-.58*j/(len(path)-1)) for j in range(len(path))], 6, 10)
        finish(f"Crozier.{i+1:02}", g)
    bpy.context.scene.frame_set(1)
