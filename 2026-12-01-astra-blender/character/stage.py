"""Light the clay fox and render the contact pose and a two-second looping preview."""
from math import radians
from pathlib import Path
import subprocess
import tempfile

import bpy
from mathutils import Vector


def _material(name, rgb, roughness=.75, emission=0):
    mat = bpy.data.materials.new(name)
    mat.diffuse_color = (*rgb, 1)
    mat.use_nodes = True
    shader = mat.node_tree.nodes.get('Principled BSDF')
    shader.inputs['Base Color'].default_value = (*rgb, 1)
    shader.inputs['Roughness'].default_value = roughness
    if emission:
        shader.inputs['Emission Color'].default_value = (*rgb, 1)
        shader.inputs['Emission Strength'].default_value = emission
    return mat


def _move_to(obj, collection):
    for original in list(obj.users_collection):
        original.objects.unlink(obj)
    collection.objects.link(obj)


def _aim(obj, point):
    obj.rotation_euler = (Vector(point) - obj.location).to_track_quat('-Z', 'Y').to_euler()


def build_stage():
    scene = bpy.context.scene
    studio = bpy.data.collections.new('Studio • sea glass')
    scene.collection.children.link(studio)
    firefly = bpy.data.collections.new('Firefly • reach marker')
    scene.collection.children.link(firefly)

    floor = _material('Cyclorama • deep teal', (.034, .103, .112))
    celadon = _material('Stoneware • celadon', (.106, .236, .218))
    dark = _material('Stoneware • foot', (.060, .134, .130))
    amber = _material('Firefly • amber lantern', (1, .40, .045), .32, 4.5)
    wing = _material('Firefly • opal wings', (.70, .87, .65), .32, .22)
    bronze = _material('Firefly • bronze', (.30, .125, .045), .45)

    bpy.ops.mesh.primitive_plane_add(size=200, location=(0, 0, -.12))
    ground = bpy.context.object
    ground.name = 'Seamless backdrop'
    ground.data.materials.append(floor)
    _move_to(ground, studio)

    def platter(name, radius, bottom, top, bevel, material):
        bpy.ops.mesh.primitive_cylinder_add(vertices=128, radius=radius, depth=top-bottom,
                                            location=(0, 0, (bottom+top)/2))
        obj = bpy.context.object
        obj.name = name
        obj.data.materials.append(material)
        edge = obj.modifiers.new('Rolled edge', 'BEVEL')
        edge.width, edge.segments = bevel, 5
        for poly in obj.data.polygons:
            poly.use_smooth = True
        obj.modifiers.new('Flat top', 'WEIGHTED_NORMAL')
        _move_to(obj, studio)

    platter('Low pottery foot', .95, -.119, -.044, .031, dark)
    platter('Celadon display turntable', 1.08, -.069, .045, .045, celadon)

    # The left edge of the firefly's lit abdomen meets the specified fingertip.
    contact = Vector((.72, -.09, 1.48))

    def bead(name, offset, radii, material, tilt=0):
        bpy.ops.mesh.primitive_uv_sphere_add(segments=32, ring_count=20,
                                             location=contact+Vector(offset))
        obj = bpy.context.object
        obj.name, obj.scale = name, radii
        obj.rotation_euler.y = tilt
        obj.data.materials.append(material)
        for poly in obj.data.polygons:
            poly.use_smooth = True
        _move_to(obj, firefly)

    bead('Amber lantern', (.039, 0, .002), (.040, .027, .027), amber)
    bead('Firefly head', (.078, -.002, .014), (.020, .019, .019), bronze)
    bead('Opal wing • far', (.062, .014, .050), (.013, .009, .044), wing, -.28)
    bead('Opal wing • near', (.093, -.003, .048), (.015, .009, .042), wing, .73)

    def lamp(name, kind, pos, watts, color, size):
        data = bpy.data.lights.new(name, kind)
        data.energy, data.color = watts, color
        obj = bpy.data.objects.new(name, data)
        studio.objects.link(obj)
        obj.location = pos
        if kind == 'AREA':
            data.shape, data.size = 'DISK', size
            _aim(obj, (0, 0, .93))
        else:
            data.shadow_soft_size = size

    lamp('Silk • warm key', 'AREA', (-3.2, -3.6, 4.7), 420, (1, .86, .72), 3.1)
    lamp('Bounce • cool fill', 'AREA', (3.1, -2.3, 2.8), 195, (.68, .86, 1), 2.7)
    lamp('Strip • honey rim', 'AREA', (.8, 2.4, 3.8), 460, (1, .83, .62), 2.0)
    lamp('Lantern spill', 'POINT', contact+Vector((.035, -.04, .015)), 1.1,
         (1, .45, .12), .06)

    if scene.world is None:
        scene.world = bpy.data.worlds.new('Studio ambience')
    scene.world.use_nodes = True
    sky = scene.world.node_tree.nodes.get('Background')
    sky.inputs['Color'].default_value = (.34, .51, .54, 1)
    sky.inputs['Strength'].default_value = .28

    camera = bpy.data.cameras.new('Portrait • orthographic')
    cam = bpy.data.objects.new('Portrait camera', camera)
    studio.objects.link(cam)
    cam.location = (1.05, -6.4, 2.78)
    _aim(cam, (0, 0, .99))
    camera.type, camera.ortho_scale = 'ORTHO', 3.39
    camera.lens = 55
    camera.passepartout_alpha = .92
    scene.camera = cam

    scene.render.engine = 'CYCLES'
    scene.cycles.device = 'CPU'
    scene.cycles.samples = 32
    scene.cycles.use_denoising = True
    scene.cycles.max_bounces = 4
    scene.render.use_persistent_data = True
    scene.view_settings.view_transform = 'AgX'
    scene.view_settings.look = 'AgX - Medium High Contrast'
    compositor = bpy.data.node_groups.new('Lantern glow', 'CompositorNodeTree')
    scene.compositing_node_group = compositor
    compositor.interface.new_socket(name='Image', in_out='OUTPUT', socket_type='NodeSocketColor')
    layers = compositor.nodes.new('CompositorNodeRLayers')
    glow = compositor.nodes.new('CompositorNodeGlare')
    glow.inputs['Type'].default_value = 'Fog Glow'
    glow.inputs['Threshold'].default_value = 1.4
    glow.inputs['Strength'].default_value = .42
    glow.inputs['Size'].default_value = .35
    output = compositor.nodes.new('NodeGroupOutput')
    compositor.links.new(layers.outputs['Image'], glow.inputs['Image'])
    compositor.links.new(glow.outputs['Image'], output.inputs['Image'])
    scene.render.resolution_x, scene.render.resolution_y = 900, 750
    scene.render.resolution_percentage = 100
    scene.render.film_transparent = False
    scene.render.image_settings.file_format = 'PNG'
    scene.render.image_settings.color_mode = 'RGB'
    scene.render.filepath = '//fox.png'
    scene.render.fps, scene.render.fps_base = 24, 1
    scene.frame_start, scene.frame_end = 1, 49
    scene.frame_set(25)

    bpy.ops.object.select_all(action='DESELECT')
    target = bpy.data.objects.get('ReachTarget')
    if target:
        target.select_set(True)
        bpy.context.view_layer.objects.active = target
    for screen in bpy.data.screens:
        for area in screen.areas:
            if area.type == 'VIEW_3D':
                view = area.spaces.active
                view.region_3d.view_perspective = 'CAMERA'
                view.region_3d.view_camera_zoom = 8
                view.overlay.show_overlays = False
                view.shading.type = 'SOLID'
                view.shading.color_type = 'MATERIAL'
                view.shading.light = 'STUDIO'
                view.shading.studiolight_rotate_z = radians(22)
    return cam


def render_preview(output_dir):
    scene = bpy.context.scene
    dest = Path(output_dir).resolve()
    dest.mkdir(parents=True, exist_ok=True)
    render = scene.render
    original = render.filepath, render.resolution_percentage, scene.cycles.samples, scene.frame_current
    try:
        with tempfile.TemporaryDirectory(prefix='.fox-render-', dir=dest) as scratch:
            tmp = Path(scratch)
            scene.frame_set(25)
            render.filepath = str(tmp/'fox.png')
            bpy.ops.render.render(write_still=True)
            (tmp/'fox.png').replace(dest/'fox.png')

            # Same physical lights and geometry in both outputs. Keep the viewport-sized
            # animation inexpensive, with fixed sampling so held frames are identical.
            render.resolution_percentage = 64
            scene.cycles.samples = 8
            render.filepath = str(tmp/'frame-')
            bpy.ops.render.render(animation=True)
            subprocess.run([
                'ffmpeg', '-hide_banner', '-loglevel', 'error', '-framerate', '24',
                '-start_number', '1', '-i', str(tmp/'frame-%04d.png'), '-frames:v', '49',
                '-c:v', 'libx264', '-crf', '17', '-pix_fmt', 'yuv420p', '-movflags',
                '+faststart', str(tmp/'reach.mp4'),
            ], check=True)
            (tmp/'reach.mp4').replace(dest/'reach.mp4')
    finally:
        render.filepath, render.resolution_percentage, scene.cycles.samples, frame = original
        scene.frame_set(frame)
