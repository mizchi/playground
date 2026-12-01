"""Render the saved scene, including its authored motion."""
from pathlib import Path
import sys

import bpy

sys.dont_write_bytecode = True
sys.path.insert(0, str(Path(__file__).resolve().parent))
from stage import render_preview

render_preview(Path(bpy.data.filepath).parent)
