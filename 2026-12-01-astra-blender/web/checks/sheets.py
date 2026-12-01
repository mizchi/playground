"""Create contact sheets from real canvas screenshots and check motion in the same view."""
import json
import sys
from pathlib import Path
from PIL import Image, ImageChops, ImageDraw, ImageStat

root = Path(__file__).resolve().parents[1]
shots, out = map(Path,sys.argv[1:])
catalog = json.loads((root/'catalog.json').read_text())
views = [('front',1),('hero',17),('side',17),('back',9)]
def delta(a,b):
    difference = ImageChops.difference(a.convert('RGB'), b.convert('RGB'))
    return ImageStat.Stat(difference).mean
for group,name in [('人物','people'),('自然物','nature'),('人工物','objects')]:
    entries = [m for m in catalog if m['group']==group]
    for source in ('browser','blender'):
        sheet = Image.new('RGB',(1120,235*len(entries)), '#f3f4ed')
        draw = ImageDraw.Draw(sheet)
        for row,m in enumerate(entries):
            mid=m['id']
            if source=='browser':
                with Image.open(shots/f'{mid}-start.png') as a, Image.open(shots/f'{mid}-hero.png') as b, Image.open(shots/f'{mid}-end.png') as c:
                    motion = sum(delta(a,b))/3
                    drift = sum(delta(a,c))/3
                    if motion < .025 or drift > max(.35,motion*.25):
                        raise ValueError(f'{mid}: browser motion or return failed ({motion=:.3f}, {drift=:.3f})')
                    print(f'{mid}: pixel change {motion:.3f}, return {drift:.3f}')
            for col,(view,frame) in enumerate(views):
                file = shots/f'{mid}-{view}.png' if source=='browser' else root/f'public/images/{mid}/{view}.jpg'
                with Image.open(file) as im:
                    if source=='browser':
                        # Trim the wide canvas margins, retaining the full character height.
                        width = min(im.width,round(im.height*1.32))
                        x=(im.width-width)//2
                        im=im.crop((x,0,x+width,im.height))
                    im.thumbnail((276,211))
                    sheet.paste(im,(col*280+(280-im.width)//2,row*235+20))
                draw.text((col*280+5,row*235+2),f"{m['en']} / {view} / F{frame:02}",fill='#203b36')
        sheet.save(out/f'{source}-{name}.jpg',quality=90)
