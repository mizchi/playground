from pathlib import Path
import sys

import bpy

HERE = Path(__file__).resolve().parent
sys.dont_write_bytecode = True
sys.path.insert(0, str(HERE))
from rig import build_body_and_motion
from sculpt import build_head
from stage import build_stage


bpy.ops.wm.read_factory_settings(use_empty=True)
scene = bpy.context.scene
scene.unit_settings.system = 'METRIC'
rig = build_body_and_motion()
rig.show_in_front = True
head = build_head()
bpy.context.view_layer.update()
original_head = head.matrix_world.copy()
head.parent = rig
head.parent_type = 'BONE'
head.parent_bone = "Head"
bpy.context.view_layer.update()
head.matrix_world = original_head
build_stage()
scene.frame_set(scene.frame_start)
bpy.context.view_layer.update()
bpy.context.preferences.filepaths.save_version = 0
out = HERE / "output"
out.mkdir(exist_ok=True)
bpy.ops.wm.save_as_mainfile(filepath=str(out / "fox.blend"), compress=True)
