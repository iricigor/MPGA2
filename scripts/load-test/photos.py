"""Makes the 40 photos that the load test copies: python scripts/load-test/photos.py <folder>

Needs numpy, pillow and pillow-heif. The page makes 25 copies of each for an album of 1,000 photos with about 10 GB. Each copy
gets its own date, written over the one below, and so its own fingerprint and its own place in the album.
"""
import json
import os
import sys

import numpy as np
from PIL import Image
import pillow_heif

pillow_heif.register_heif_opener()

date = b"2026:07:01 18:30:00"
# How many, the ending, the size in pixels, the quality, and how much grain. More grain makes a larger file.
kinds = [
    (16, "jpg", 4032, 3024, 92, 16),
    (12, "jpg", 5712, 4284, 90, 16),
    (6, "jpg", 8160, 6120, 88, 17),
    (4, "heic", 4032, 3024, 60, 6),
    (2, "heic", 8064, 6048, 55, 6),
]


def make(path, width, height, quality, grain, random):
    def shapes(columns, rows):
        """A smooth surface of random colors with this number of cells."""
        cells = Image.fromarray(random.integers(0, 256, (rows, columns, 3), dtype=np.uint8))
        return cells.resize((width, height), Image.Resampling.BICUBIC)

    # Large and medium shapes everywhere, and fine structure in the lower part, like trees below a sky.
    picture = Image.blend(shapes(5, 4), shapes(40, 30), random.uniform(0.1, 0.4))
    fine = Image.blend(picture, shapes(400, 300), random.uniform(0.03, 0.2))
    horizon = int(height * random.uniform(0.2, 0.7))
    picture.paste(fine.crop((0, horizon, width, height)), (0, horizon))
    for top in range(0, height, 256):
        box = (0, top, width, min(top + 256, height))
        part = np.asarray(picture.crop(box), dtype=np.int16)
        noise = random.normal(0, grain, (*part.shape[:2], 1)).astype(np.int16)
        picture.paste(Image.fromarray(np.clip(part + noise, 0, 255).astype(np.uint8)), box[:2])
    exif = Image.Exif()
    exif[0x010F] = "Generated"
    exif[0x0110] = "Load test"
    exif.get_ifd(0x8769)[0x9003] = date.decode()
    picture.save(path, quality=quality, exif=exif.tobytes())


folder = sys.argv[1]
os.makedirs(folder, exist_ok=True)
photos = []
for count, ending, width, height, quality, grain in kinds:
    for number in range(count):
        random = np.random.default_rng(len(photos) + 1)
        name = f"{len(photos) + 1:02}.{ending}"
        path = os.path.join(folder, name)
        # Every third photo is upright, and the grain differs, so the files have different sizes.
        size = (height, width) if number % 3 == 2 else (width, height)
        make(path, *size, quality, grain * random.uniform(0.75, 1.25), random)
        with open(path, "rb") as file:
            data = file.read()
        if data.count(date) != 1:
            raise SystemExit(f"{name} must contain its date exactly once.")
        photos.append({"name": name, "date": data.find(date), "bytes": len(data)})
        print(f"{name}: {size[0]} x {size[1]}, {len(data) / 1e6:.1f} MB", flush=True)
with open(os.path.join(folder, "photos.json"), "w") as file:
    json.dump(photos, file)
print(f"{len(photos)} photos with {sum(photo['bytes'] for photo in photos) / len(photos) / 1e6:.1f} MB on average")
