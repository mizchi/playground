"""Front-view clay relief before/after, plus signed displacement in metres."""
import math

import bpy
import numpy as np
from mathutils import Vector


def draw_study(tree, spec, output):
    cx, cy, cz = spec["base_center"]
    rx, ry, rz = spec["base_radii"]
    width, height, scale = 300, 268, 0.0031
    canvas = np.empty((height, 3 * width, 4), dtype=np.float32)
    canvas[:] = (0.035, 0.052, 0.059, 1)
    key = Vector((-0.52, -0.70, 0.48)).normalized()
    neutral = np.array([0.60, 0.62, 0.58])
    negative = np.array([0.018, 0.18, 0.40])
    positive = np.array([0.78, 0.15, 0.026])
    for row in range(height):
        dz = (row + 0.5 - height/2) * scale
        for col in range(width):
            dx = (col + 0.5 - width/2) * scale
            q = 1 - (dx/rx)**2 - (dz/rz)**2
            if q <= 0:
                continue
            half = ry * math.sqrt(q)
            hit, normal, _, _ = tree.ray_cast((cx + dx, cy - 2, cz + dz), (0, 1, 0))
            if hit is None:
                continue
            base_normal = Vector((dx/rx**2, -half/ry**2, dz/rz**2)).normalized()
            for panel, n in enumerate((base_normal, normal)):
                shade = 0.11 + 0.68 * max(0, n.dot(key))
                canvas[row, panel*width + col, :3] = (shade, shade * .82, shade * .66)
            outward = cy - half - hit.y
            fraction = min(abs(outward) / 0.070, 1)
            ink = positive if outward > 0 else negative
            canvas[row, 2*width + col, :3] = (1-fraction)*neutral + fraction*ink
    image = bpy.data.images.new("Sculpt study", width=3*width, height=height, alpha=False)
    try:
        image.pixels.foreach_set(canvas.ravel())
        image.filepath_raw = str(output)
        image.file_format = 'PNG'
        image.save()
    finally:
        bpy.data.images.remove(image)
