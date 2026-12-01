"""Render the hero pose, then encode every frame from the saved camera."""
import subprocess
import tempfile
from pathlib import Path

import bpy

scene = bpy.context.scene
out = Path(bpy.data.filepath).parent
with tempfile.TemporaryDirectory(prefix='.preview-', dir=out) as work:
    tmp = Path(work)
    scene.render.filepath = str(tmp/'still.png')
    bpy.ops.render.render(write_still=True)
    (tmp/'still.png').replace(out/'still.png')
    scene.render.resolution_percentage = 60
    scene.cycles.samples = 8
    scene.render.use_persistent_data = True
    scene.render.filepath = str(tmp/'frame-')
    bpy.ops.render.render(animation=True)
    subprocess.run([
        'ffmpeg', '-v','error','-framerate',str(scene.render.fps),'-start_number',
        str(scene.frame_start),'-i',str(tmp/'frame-%04d.png'),'-c:v','libx264',
        '-crf','17','-pix_fmt','yuv420p','-movflags','+faststart',str(tmp/'motion.mp4')
    ],check=True)
    (tmp/'motion.mp4').replace(out/'motion.mp4')
