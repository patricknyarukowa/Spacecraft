"""Regenerates server/tests/Spacecraft.Api.IntegrationTests/Fixtures/room.heic.

The fixture is drawn here (no third-party image), so it carries no licence. It holds made-up GPS EXIF so the
tests can prove HEIC uploads lose their location data. ImageMagick in Magick.NET decodes HEIC but cannot encode
it, hence pillow-heif (BSD-3-Clause, bundles libheif and x265):

    python -m venv .venv-heic
    .venv-heic/Scripts/python -m pip install pillow-heif==1.1.1
    .venv-heic/Scripts/python scripts/fixtures/make-heic-fixture.py server/tests/Spacecraft.Api.IntegrationTests/Fixtures/room.heic
"""
import sys
from PIL import Image, ImageDraw
import pillow_heif

out = sys.argv[1]
img = Image.new("RGB", (640, 480), (250, 248, 245))
d = ImageDraw.Draw(img)
d.rectangle((40, 300, 600, 440), fill=(122, 143, 123))   # floor band, sage
d.rectangle((420, 120, 560, 300), fill=(196, 111, 78))   # door, terracotta
d.rectangle((80, 140, 300, 260), outline=(30, 30, 30), width=6)  # window
exif = Image.Exif()
exif[0x010F] = "Spacecraft test fixture"   # Make
gps = {1: "S", 2: (26.0, 12.0, 0.0), 3: "E", 4: (28.0, 2.0, 0.0)}  # a made-up position
exif[0x8825] = gps
pillow_heif.register_heif_opener()
img.save(out, format="HEIF", quality=60, exif=exif.tobytes())
data = open(out, "rb").read()
print(len(data), data[4:12])
back = Image.open(out)
print(back.size, "gps" if back.getexif().get_ifd(0x8825) else "no gps")
