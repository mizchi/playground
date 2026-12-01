"""Keep comparable photographs of each site at the same viewport."""
from pathlib import Path
import sys
from PIL import Image, ImageChops, ImageDraw, ImageStat

source, output = map(Path, sys.argv[1:])
sites = ["origin", "east", "seed717"]
types = ["alpine", "canyon", "volcanic"]
w, h = 500, 230
sheet = Image.new("RGB", (w * 3, (h + 30) * 3), "#f4f4ed")
draw = ImageDraw.Draw(sheet)
for row, terrain in enumerate(types):
    original = None
    for col, site in enumerate(sites):
        with Image.open(source / f"{terrain}-{site}.jpg") as shot:
            image = shot.convert("RGB")
        crop = image.crop((image.width//8, image.height//6, 7*image.width//8, 5*image.height//6))
        assert max(ImageStat.Stat(crop).stddev) > 10, (terrain, site, "insufficient variation")
        if original is None:
            original = crop
        else:
            assert max(ImageStat.Stat(ImageChops.difference(original, crop)).mean) > 3, (terrain, site)
        x, y = col * w, row * (h + 30)
        draw.text((x + 10, y + 9), terrain.upper() + "    " + ["ORIGIN / 42", "256 KM EAST / 42", "ORIGIN / 717"][col], fill="#203b36")
        image.thumbnail((w, h))
        sheet.paste(image, (x + (w - image.width)//2, y + 29))
sheet.save(output / "comparison.jpg", quality=91)
