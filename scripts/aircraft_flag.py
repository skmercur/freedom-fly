"""Paint the Algerian flag on both sides of the aircraft's fin.

    python scripts/aircraft_flag.py public/models/cessna.glb [preview.png]

Edits the fuselage livery inside the GLB and leaves every mesh untouched. Raise
the model's ?v= in lib/constants.ts afterwards. Needs ffmpeg with libwebp.
"""
import json
import struct
import subprocess
import sys

IMAGE = "c210_fuselage_albedo"
W, H = 2048, 1024
# The livery is stretched 1.4 times along the fuselage, so 95 x 45 texels make
# the official 3:2. Left edge and top on each side of the aircraft, clear of the
# sloping front of the fin.
FLAG_W, FLAG_H = 95, 45
CORNERS = ((172, 86), (W - 172 - FLAG_W, H // 2 + 86))
# The flag painted there before: its left edge, right edge, top and bottom.
OLD = (207, 289, 92, 129)
GREEN, WHITE, RED, NAVY, PAINT = (0, 98, 51), (255, 255, 255), (210, 16, 52), (7, 32, 94), (239, 240, 249)
# A navy frame keeps the white half visible on the white fin.
FRAME_X, FRAME_Y = 4, 3
STAR = ((585.68, 300), (450, 255.92), (533.85, 371.33), (533.85, 228.67), (450, 344.08))
SAMPLES = 8


def in_star(x, y):
    """Inside the five-pointed star (non-zero winding of its outline)."""
    wind = 0
    for (ax, ay), (bx, by) in zip(STAR, STAR[1:] + STAR[:1]):
        side = (bx - ax) * (y - ay) - (x - ax) * (by - ay)
        if ay <= y < by and side > 0:
            wind += 1
        elif by <= y < ay and side < 0:
            wind -= 1
    return wind != 0


def flag(x, y):
    """Colour at (x, y) on the official 900 x 600 construction sheet."""
    crescent = (x - 450) ** 2 + (y - 300) ** 2 < 150**2 and (x - 486.23) ** 2 + (y - 300) ** 2 > 120**2
    if crescent or in_star(x, y):
        return RED
    return GREEN if x < 450 else WHITE


def texel(i, j):
    total = [0, 0, 0]
    for a in range(SAMPLES):
        for b in range(SAMPLES):
            c = flag((i + (a + 0.5) / SAMPLES) * 900 / FLAG_W, (j + (b + 0.5) / SAMPLES) * 600 / FLAG_H)
            total = [t + v for t, v in zip(total, c)]
    return bytes(round(t / SAMPLES**2) for t in total)


def ffmpeg(data, *args):
    return subprocess.run(["ffmpeg", "-v", "error", *args, "-"], input=data, capture_output=True, check=True).stdout


path = sys.argv[1]
glb = open(path, "rb").read()
size = struct.unpack("<I", glb[12:16])[0]
doc, blob = json.loads(glb[20 : 20 + size]), glb[28 + size :]
image_view = next(i["bufferView"] for i in doc["images"] if i.get("name") == IMAGE)


def source(view):
    """Where a view's bytes really live: compressed ones keep them in the extension."""
    return view.get("extensions", {}).get("EXT_meshopt_compression", view)


view = doc["bufferViews"][image_view]
start = view.get("byteOffset", 0)
pixels = bytearray(ffmpeg(blob[start : start + view["byteLength"]], "-f", "webp_pipe", "-i", "-", "-f", "rawvideo", "-pix_fmt", "rgb24"))
assert len(pixels) == W * H * 3

rows = [b"".join(texel(i, j) for i in range(FLAG_W)) for j in range(FLAG_H)]
# Restore the fin under the old flag: plain paint and the slanted navy stripe.
for y in range(OLD[2], OLD[3]):
    stripe = 193 + (y - 25) * 301 / 265
    for x in range(OLD[0], OLD[1]):
        colour = bytes(NAVY if stripe <= x < stripe + 52 else PAINT)
        for at in (y * W + x, (y + H // 2) * W + W - 1 - x):
            pixels[at * 3 : at * 3 + 3] = colour

for x0, y0 in CORNERS:
    for j in range(-FRAME_Y, FLAG_H + FRAME_Y):
        at = ((y0 + j) * W + x0 - FRAME_X) * 3
        side = bytes(NAVY) * FRAME_X
        line = side + rows[j] + side if 0 <= j < FLAG_H else bytes(NAVY) * (FLAG_W + 2 * FRAME_X)
        pixels[at : at + len(line)] = line

raw = ("-f", "rawvideo", "-pix_fmt", "rgb24", "-s", f"{W}x{H}", "-i", "-", "-frames:v", "1")
webp = ffmpeg(bytes(pixels), *raw, "-c:v", "libwebp", "-pix_fmt", "yuv420p", "-quality", "94", "-compression_level", "6", "-f", "webp")
if len(sys.argv) > 2:
    open(sys.argv[2], "wb").write(ffmpeg(bytes(pixels), *raw, "-c:v", "png", "-f", "image2pipe"))

packed = bytearray()
for i, v in enumerate(doc["bufferViews"]):
    src = source(v)
    if src.get("buffer", 0) != 0:
        continue
    at = src.get("byteOffset", 0)
    data = webp if i == image_view else blob[at : at + src["byteLength"]]
    packed += bytes(-len(packed) % 8)
    src["byteOffset"], src["byteLength"] = len(packed), len(data)
    packed += data
packed += bytes(-len(packed) % 4)
doc["buffers"][0]["byteLength"] = len(packed)
head = json.dumps(doc, separators=(",", ":")).encode()
head += b" " * (-len(head) % 4)
with open(path, "wb") as f:
    f.write(struct.pack("<4sII", b"glTF", 2, 28 + len(head) + len(packed)))
    f.write(struct.pack("<I4s", len(head), b"JSON") + head)
    f.write(struct.pack("<I4s", len(packed), b"BIN\0") + packed)
print(f"{path}: livery {view['byteLength']} bytes, model {28 + len(head) + len(packed)} bytes")
