"""Rebuild the Cessna's propeller inside an aircraft GLB.

blender -b --factory-startup --python-exit-code 3 -P scripts/blender/propeller.py -- <aircraft.glb> <out.glb>

Replaces everything under PIVOT_Propeller with three meshes:
  SM_Prop_Blades   three twisted aerofoil blades with painted tips
  SM_Prop_Spinner  spinner and back plate; stays solid at every rpm
  SM_Prop_Blur     flat annulus in the blade plane; the game shades motion blur on it

Blender axes: nose +Y, up +Z. Seen from the cockpit the propeller turns
clockwise, so a blade at the top moves toward +X and its leading edge is on
that side, pitched forward. Spin is therefore negative about glTF +Z.
BLADES, RADIUS and the chord curve are mirrored in game/entities/propeller.ts.
"""
import math
import sys

import bpy

src, dst = sys.argv[sys.argv.index("--") + 1:][:2]
BLADES = 3
RADIUS = 1.03          # 81 in diameter, as in JSBSim's prop_81in2v
HUB = 0.12             # blade root, hidden inside the spinner
SPIN_R, SPIN_L = 0.205, 0.5
PLANE_Y = 0.15         # blade plane ahead of the pivot


def smooth(a, b, x):
    t = min(1, max(0, (x - a) / (b - a)))
    return t * t * (3 - 2 * t)


def chord(s):
    """Blade chord in metres at s = r / RADIUS."""
    body = 0.075 + 0.085 * smooth(0.12, 0.45, s) - 0.05 * smooth(0.55, 1.0, s)
    return body * math.sqrt(max(0.0, 1 - max(0, (s - 0.94) / 0.062) ** 2))


def section(s, n=8):
    """Closed Clark-Y-like loop: (along chord from the leading edge, height)."""
    c = chord(s)
    thick = 0.07 + 0.55 * (1 - smooth(0.1, 0.42, s))
    flat = smooth(0.15, 0.4, s)      # round shank near the hub, flat face outboard
    top, low = [], []
    for i in range(n + 1):
        x = 0.5 - 0.5 * math.cos(math.pi * i / n)
        t = thick * 1.49 * math.sqrt(x) * (1 - x) ** 0.72
        top.append((x * c, t * c * (0.5 + 0.35 * flat)))
        low.append((x * c, -t * c * (0.5 - 0.35 * flat)))
    return top + low[-2:0:-1]


def make(name, verts, faces, mats, slots, parent, uvs=None, flat=False):
    me = bpy.data.meshes.new(name)
    me.from_pydata(verts, [], faces)
    for m in mats:
        me.materials.append(m)
    for p, s in zip(me.polygons, slots):
        p.material_index = s
        p.use_smooth = not flat
    if uvs:
        layer = me.uv_layers.new(name="UVMap")
        for loop in me.loops:
            layer.data[loop.index].uv = uvs[loop.vertex_index]
    me.validate()
    o = bpy.data.objects.new(name, me)
    bpy.context.scene.collection.objects.link(o)
    o.parent = parent
    return o


bpy.ops.wm.read_factory_settings(use_empty=True)
bpy.ops.import_scene.gltf(filepath=src)
pivot = bpy.data.objects["PIVOT_Propeller"]
for child in list(pivot.children_recursive):
    bpy.data.objects.remove(child, do_unlink=True)
mat = {m.name: m for m in bpy.data.materials}
dark, red, white, chrome = (mat["M_C210_" + n] for n in ("DarkAnod", "PropRed", "White", "Chrome"))

# --- blades ------------------------------------------------------------------
verts, faces, slots = [], [], []
stations = [HUB / RADIUS + (1 - HUB / RADIUS) * k / 17 for k in range(15)] + [0.9, 0.9, 0.95, 0.95, 0.975, 0.99, 1.0]
stations = sorted(set(round(s, 4) for s in stations))
for b in range(BLADES):
    th = 2 * math.pi * b / BLADES
    radial = (math.sin(th), math.cos(th))          # (x, z); first blade points up
    tangent = (math.cos(th), -math.sin(th))        # direction of travel, clockwise
    base = len(verts)
    for s in stations:
        pitch = math.radians(17 + 31 * (1 - s) ** 1.25)
        r, c = s * RADIUS, chord(s)
        loop = section(s)
        for x, h in loop:
            a = 0.35 * c - x                        # ahead of the pitch axis
            # Chord leans forward (+Y) toward the leading edge; the cambered
            # side faces forward.
            t = a * math.cos(pitch) - h * math.sin(pitch)
            y = a * math.sin(pitch) + h * math.cos(pitch)
            verts.append((radial[0] * r + tangent[0] * t, PLANE_Y + y, radial[1] * r + tangent[1] * t))
    n = len(loop)
    for k in range(len(stations) - 1):
        mid = (stations[k] + stations[k + 1]) / 2
        slot = 1 if 0.9 < mid < 0.95 else 2 if mid > 0.95 else 0
        for i in range(n):
            j = (i + 1) % n
            p = base + k * n
            faces.append((p + i, p + j, p + n + j, p + n + i))
            slots.append(slot)
make("SM_Prop_Blades", verts, faces, [dark, red, white], slots, pivot)

# --- spinner -----------------------------------------------------------------
SEG, RINGS = 28, 12
verts, faces, slots = [], [], []
for k in range(RINGS):
    s = k / RINGS
    for i in range(SEG):
        a = 2 * math.pi * i / SEG
        r = SPIN_R * (1 - s ** 2.1) ** 0.78
        verts.append((r * math.sin(a), SPIN_L * s, r * math.cos(a)))
tip = len(verts)
verts += [(0, SPIN_L, 0), (0, -0.012, 0)]
back = len(verts)
verts += [(SPIN_R * math.sin(2 * math.pi * i / SEG), -0.012, SPIN_R * math.cos(2 * math.pi * i / SEG)) for i in range(SEG)]
for i in range(SEG):
    j = (i + 1) % SEG
    for k in range(RINGS - 1):
        faces.append((k * SEG + i, k * SEG + j, (k + 1) * SEG + j, (k + 1) * SEG + i)); slots.append(0)
    last = (RINGS - 1) * SEG
    faces.append((last + i, last + j, tip)); slots.append(0)
    faces.append((back + j, back + i, tip + 1)); slots.append(1)
    faces.append((back + i, back + j, j, i)); slots.append(1)
make("SM_Prop_Spinner", verts, faces, [chrome, dark], slots, pivot)

# --- motion-blur annulus: planar UVs, centre (0.5, 0.5), radius 0.5 = tip ------
SEG = 64
verts, uvs, faces = [], [], []
for s in (0.15, 1.0):
    for i in range(SEG):
        a = 2 * math.pi * i / SEG
        verts.append((s * RADIUS * math.sin(a), PLANE_Y, s * RADIUS * math.cos(a)))
        uvs.append((0.5 + 0.5 * s * math.sin(a), 0.5 + 0.5 * s * math.cos(a)))
for i in range(SEG):
    j = (i + 1) % SEG
    faces.append((i, j, SEG + j, SEG + i))
make("SM_Prop_Blur", verts, faces, [dark], [0] * SEG, pivot, uvs, flat=True)

for o in pivot.children:
    bpy.context.view_layer.objects.active = o
    o.select_set(True)
    bpy.ops.object.mode_set(mode="EDIT")
    bpy.ops.mesh.select_all(action="SELECT")
    bpy.ops.mesh.remove_doubles(threshold=1e-5)
    if o.name != "SM_Prop_Blur":
        bpy.ops.mesh.normals_make_consistent(inside=False)
    bpy.ops.object.mode_set(mode="OBJECT")
    o.select_set(False)
    print("PROP", o.name, "verts", len(o.data.vertices), "tris", sum(len(p.vertices) - 2 for p in o.data.polygons))

bpy.ops.export_scene.gltf(filepath=dst, export_format="GLB", export_yup=True, export_apply=False,
                          export_vertex_color="ACTIVE", export_all_vertex_colors=True)
