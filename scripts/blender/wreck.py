"""Break the Cessna into the parts that separate in a crash.

blender -b --factory-startup --python-exit-code 3 -P scripts/blender/wreck.py -- <cessna.glb> <out.glb> [preview.png]

Every part is one mesh, SM_Wreck_<Part>, modelled in the intact aircraft's own
frame, so at the moment of impact the parts overlay the aircraft exactly. Each
has a shape key, Morph_Crumple, that the game blends in with the violence of
the hit. Skins are cut along ragged edges, lined with primer-green inner skin
and given the frames, spars, stringers and engine that a tear would expose.

Blender axes: nose +Y, up +Z. Part names, cut planes and boxes are mirrored in
game/systems/wreckParts.ts. Materials: M_C210_Fuselage and M_C210_Wing get
their textures from cessna.glb at runtime; M_Wreck_Paint is vertex colour only.
"""
import math
import random
import sys

import bmesh
import bpy
from mathutils import Matrix, Vector, noise

args = sys.argv[sys.argv.index("--") + 1:]
SRC, DST = args[:2]
PREVIEW = args[2] if len(args) > 2 else None
random.seed(210)

NOSE_Y, TAIL_Y, ROOT_X, SPLIT_X = 1.95, -1.75, 0.66, 2.43
GAP = 0.014            # inner skin offset
TEXTURED = {"M_C210_Fuselage", "M_C210_Wing"}
GLASS = "M_C210_GreenGlass"
SKIN = TEXTURED | {"M_C210_White", "M_C210_Navy", GLASS}
PRIMER = (0.13, 0.15, 0.055)
STEEL = (0.09, 0.09, 0.095)
ALLOY = (0.42, 0.43, 0.45)

bpy.ops.wm.read_factory_settings(use_empty=True)
bpy.ops.import_scene.gltf(filepath=SRC)
OBJ = bpy.data.objects


def rag(p, scale=3.1, amp=0.16):
    """Offset of a tear line, so cuts zigzag instead of following a plane."""
    v = Vector((p.x, p.y, p.z))
    return amp * (noise.noise(v * scale) + 0.6 * noise.noise(v * scale * 2.7 + Vector((9, 2, 5))))


def classify(c, mat):
    """Part that a skin face centred on `c` belongs to."""
    r = rag(c)
    x, y, z = abs(c.x), c.y + r, c.z
    side = "L" if c.x < 0 else "R"
    if y < TAIL_Y:
        if z > 0.66 + r * 0.5 and c.y < -2.5:
            return "Fin"
        if x > 0.3 + r * 0.3 and c.y < -2.7 and 0.05 < z < 0.5:
            return "Stab" + side
        return "Tail"
    if z > 0.72 and x > ROOT_X + r * 0.9 and mat != GLASS:
        return ("WingOut" if x > SPLIT_X + r else "WingIn") + side
    return "Nose" if y > NOSE_Y else "Cabin"


# --- Gather the aircraft as triangles in world space ---------------------------
def paint(name):
    m = bpy.data.materials.new(name)
    m.use_nodes = True
    return m


MATS = ["M_C210_Fuselage", "M_C210_Wing", "M_Wreck_Glass", "M_Wreck_Paint"]
out_mats = [paint(n) for n in MATS]
parts = {}


def part(name):
    if name not in parts:
        bm = bmesh.new()
        bm.loops.layers.uv.new("UVMap")
        bm.loops.layers.float_color.new("Color")
        parts[name] = bm
    return parts[name]


def base_colour(mat):
    """glTF base colour factor: the importer mixes it with the vertex colour."""
    for n in mat.node_tree.nodes:
        if n.type == "MIX" and n.data_type == "RGBA":
            for i in n.inputs:
                if i.type == "RGBA" and not i.is_linked:
                    return Vector(i.default_value[:3])
    b = next(n for n in mat.node_tree.nodes if n.type == "BSDF_PRINCIPLED")
    i = b.inputs["Base Color"]
    return Vector((1, 1, 1)) if i.is_linked else Vector(i.default_value[:3])


def linear(c):
    return c / 12.92 if c <= 0.04045 else ((c + 0.055) / 1.055) ** 2.4


def soup(obj):
    """World-space bmesh of an object, with uv and linear vertex colour."""
    bm = bmesh.new()
    bm.from_mesh(obj.data)
    bm.transform(obj.matrix_world)
    bmesh.ops.remove_doubles(bm, verts=bm.verts, dist=1e-4)
    return bm


def stations(lo, hi, tears):
    """Slice positions: close together around a tear, sparse elsewhere."""
    out, v = [], lo
    while v < hi:
        out.append(v)
        v += 0.085 if min(abs(v - t) for t in tears) < 0.4 else 0.24
    return out


def transfer(obj, where, refine):
    bm = soup(obj)
    names = [m.name for m in obj.data.materials]
    if refine:
        # Long thin source triangles would tear into combs: slice them square.
        cuts = [(1, v) for v in stations(-4.2, 3.3, (NOSE_Y, TAIL_Y, -2.7))]
        cuts += [(0, s * v) for v in stations(0.66, 5.3, (ROOT_X, SPLIT_X)) for s in (-1, 1)]
        for axis, at in cuts:
            no = Vector((0, 0, 0))
            no[axis] = 1
            geom = [f for f in bm.faces if names[f.material_index].split(".")[0] in SKIN
                    and (axis == 1 or f.calc_center_median().z > 0.05)]
            geom += list({e for f in geom for e in f.edges} | {v for f in geom for v in f.verts})
            bmesh.ops.bisect_plane(bm, geom=geom, plane_co=no * at, plane_no=no, dist=0.004)
        bmesh.ops.triangulate(bm, faces=[f for f in bm.faces if len(f.verts) > 3])
    uv = bm.loops.layers.uv.active
    shade = bm.loops.layers.color.active
    dest = {}
    for f in bm.faces:
        src_mat = obj.data.materials[f.material_index]
        m = src_mat.name.split(".")[0]
        name = where(f.calc_center_median(), m)
        if name is None:
            continue
        t = part(name)
        vmap = dest.setdefault(name, {})
        vs = []
        for v in f.verts:
            if v.index not in vmap:
                vmap[v.index] = t.verts.new(v.co)
            vs.append(vmap[v.index])
        if len(set(vs)) < 3:
            continue
        try:
            nf = t.faces.new(vs)
        except ValueError:
            continue
        nf.smooth = True
        nf.material_index = (0 if m == "M_C210_Fuselage" else 1 if m == "M_C210_Wing"
                             else 2 if m == GLASS else 3)
        base = base_colour(src_mat)
        tuv, tcol = t.loops.layers.uv.active, t.loops.layers.float_color.active
        for a, b in zip(nf.loops, f.loops):
            if uv:
                a[tuv].uv = b[uv].uv
            c = [linear(v) for v in b[shade][:3]] if shade else (1, 1, 1)
            a[tcol] = (c[0] * base.x, c[1] * base.y, c[2] * base.z, 1)
    bm.free()


bpy.context.view_layer.update()
transfer(OBJ["SM_Cessna_LOD0"], classify, True)
for side in "LR":
    transfer(OBJ[f"SM_Flap_{side}"], lambda c, m, s=side: "Flap" + s, True)
    transfer(OBJ[f"SM_Aileron_{side}"], lambda c, m, s=side: "Aileron" + s, True)
transfer(OBJ["SM_Elevator"], lambda c, m: "StabL" if c.x < 0 else "StabR", True)
transfer(OBJ["SM_Rudder"], lambda c, m: "Rudder", True)
for a, b in (("Left", "L"), ("Right", "R"), ("Nose", "N")):
    transfer(OBJ[f"SM_Gear_{a}"], lambda c, m, s=b: "Gear" + s, False)
transfer(OBJ["SM_Prop_Blades"], lambda c, m: "Prop", False)
transfer(OBJ["SM_Prop_Spinner"], lambda c, m: "Prop", False)


# --- Structure that a tear exposes ----------------------------------------------
def solid(name, verts, faces, colour, smooth=False):
    bm = part(name)
    col = bm.loops.layers.float_color.active
    vs = [bm.verts.new(v) for v in verts]
    for f in faces:
        try:
            nf = bm.faces.new([vs[i] for i in f])
        except ValueError:
            continue
        nf.material_index = 3
        nf.smooth = smooth
        for l in nf.loops:
            l[col] = (*colour, 1)


def beam(name, a, b, w, h, colour, bend=None, seg=4):
    """Box beam from a to b; its far end bends by `bend`."""
    a, b = Vector(a), Vector(b)
    d = (b - a).normalized()
    s = d.cross(Vector((0, 0, 1)) if abs(d.z) < 0.9 else Vector((1, 0, 0))).normalized()
    u = s.cross(d)
    bend = Vector(bend or (0, 0, 0))
    vs, fs = [], []
    for i in range(seg + 1):
        t = i / seg
        c = a.lerp(b, t) + bend * max(0, t - 0.35) ** 2 * 2.4
        k = 1 - 0.35 * max(0, t - 0.7) / 0.3
        vs += [c + s * w * k * sx + u * h * k * sy for sx, sy in ((-.5, -.5), (.5, -.5), (.5, .5), (-.5, .5))]
        if i:
            o = (i - 1) * 4
            fs += [(o + j, o + (j + 1) % 4, o + 4 + (j + 1) % 4, o + 4 + j) for j in range(4)]
    fs += [(3, 2, 1, 0), tuple(range(seg * 4, seg * 4 + 4))]
    solid(name, vs, fs, colour)


def section(names, axis, at, centre, n=28, reach=0.3):
    """Radial outline of the skin near a plane: [(angle, radius)] about `centre`."""
    i, j = [(1, 2), (0, 2)][axis]
    rad = [0.0] * n
    for nm in names:
        for v in parts[nm].verts:
            if abs(v.co[axis] - at) > reach:
                continue
            p, q = v.co[i] - centre[0], v.co[j] - centre[1]
            k = int((math.atan2(q, p) / (2 * math.pi) % 1) * n) % n
            rad[k] = max(rad[k], math.hypot(p, q))
    known = [r for r in rad if r > 0]
    for k in range(n):
        if rad[k] == 0:
            near = [rad[(k + d) % n] for d in range(-4, 5) if rad[(k + d) % n] > 0]
            rad[k] = min(near) if near else min(known)
    return rad


def frame(name, names, y, centre, hole, colour, dy):
    """Fuselage frame (or a solid bulkhead when hole is 0) at station y."""
    n = 28
    rad = section(names, 1, y, centre, n, 0.2)
    vs, fs = [], []
    for t in (0, dy):
        for k in range(n):
            a = 2 * math.pi * (k + 0.5) / n
            r = max(0.05, min(rad[k], rad[k - 1], rad[(k + 1) % n]) - 0.035)
            for q in (1, hole):
                vs.append((centre[0] + math.cos(a) * r * q, y + t, centre[1] + math.sin(a) * r * q))
    for k in range(n):
        m = (k + 1) % n
        for o in (0, 2 * n):
            fs.append((o + 2 * k, o + 2 * m, o + 2 * m + 1, o + 2 * k + 1))
        fs.append((2 * k, 2 * m, 2 * n + 2 * m, 2 * n + 2 * k))
        if hole:
            fs.append((2 * k + 1, 2 * m + 1, 2 * n + 2 * m + 1, 2 * n + 2 * k + 1))
    solid(name, vs, fs, colour)
    return [(math.cos(2 * math.pi * (k + 0.5) / n), math.sin(2 * math.pi * (k + 0.5) / n),
             min(rad[k], rad[k - 1], rad[(k + 1) % n])) for k in range(n)]


def stringers(name, ring, centre, y, sign, every):
    for k in range(0, len(ring), every):
        c, s, r = ring[k]
        r -= 0.045
        p = Vector((centre[0] + c * r, y, centre[1] + s * r))
        out = random.uniform(0.18, 0.5)
        beam(name, p - Vector((0, sign * 0.5, 0)), p + Vector((0, sign * out, 0)), 0.018, 0.026, PRIMER,
             (c * random.uniform(-.25, .2), 0, s * random.uniform(-.25, .2)))


FC = (0.0, -0.02)
r1 = frame("Cabin", ["Cabin", "Nose"], NOSE_Y - 0.16, FC, 0, STEEL, 0.03)
r2 = frame("Cabin", ["Cabin", "Tail"], TAIL_Y + 0.3, (0, 0.1), 0.8, PRIMER, 0.03)
stringers("Cabin", r2, (0, 0.1), TAIL_Y + 0.3, -1, 3)
for k, y in enumerate((TAIL_Y - 0.28, -2.4, -2.95)):
    r = frame("Tail", ["Tail", "Cabin"], y, (0, 0.12), 0.78, PRIMER, 0.025)
    if k == 0:
        stringers("Tail", r, (0, 0.12), y, 1, 3)
# control cables trailing out of the tail cone
for x in (-.07, .03, .08):
    beam("Tail", (x, TAIL_Y - 0.5, 0.0), (x * 2, TAIL_Y + random.uniform(.3, .7), -0.1), 0.007, 0.007, STEEL,
         (x * 3, 0, -0.4), 7)

# flat-six engine, mount and exhaust on the nose
E0 = NOSE_Y + 0.28
beam("Nose", (0, E0, 0.0), (0, E0 + 0.86, 0.0), 0.3, 0.3, ALLOY)
for i in range(3):
    for s in (-1, 1):
        y = E0 + 0.16 + i * 0.27
        for f in range(5):
            x = s * (0.17 + f * 0.035)
            beam("Nose", (x, y, 0), (x + s * 0.02, y, 0), 0.19 if f < 4 else 0.15, 0.17, ALLOY, seg=1)
        beam("Nose", (s * .25, y, -.08), (s * .18, y - .15, -.24), 0.05, 0.05, (0.16, 0.08, 0.05), seg=2)
for s in (-1, 1):
    for z in (-.17, .17):
        beam("Nose", (s * .13, E0 + .05, z * .8), (s * .3, NOSE_Y - random.uniform(0, .2), z * 1.4), .025, .025, STEEL,
             (s * .1, 0, z * .6))

# wing spars, ribs and the carry-through left on the cabin roof
WC = (0.55, 0.9)
for s, side in ((-1, "L"), (1, "R")):
    inn, outn = "WingIn" + side, "WingOut" + side
    for y, h in ((0.95, 0.13), (0.3, 0.1)):
        beam(inn, (s * 1.5, y, .9), (s * (ROOT_X - random.uniform(.05, .3)), y, .9), .035, h, PRIMER, (0, .1 * s, -.18))
        beam("Cabin", (s * .1, y, .88), (s * (ROOT_X + random.uniform(.1, .3)), y, .9), .035, h, PRIMER, (0, -.1, .16))
        beam(inn, (s * 1.6, y, .9), (s * (SPLIT_X + random.uniform(.1, .35)), y, .9), .03, h * .85, PRIMER, (0, .05, .22))
        beam(outn, (s * 3.3, y, .91), (s * (SPLIT_X - random.uniform(.05, .3)), y, .9), .03, h * .8, PRIMER, (0, .1, -.2))
    for nm, x in ((inn, 1.05), (inn, 2.1), (outn, 2.85)):
        rad = section([inn, outn], 0, s * x, WC, 28, 0.22)
        vs = [(s * x, WC[0], WC[1])] + [
            (s * x, WC[0] + math.cos(2 * math.pi * (k + .5) / 28) * (rad[k] - .02),
             WC[1] + math.sin(2 * math.pi * (k + .5) / 28) * max(.01, rad[k] - .02)) for k in range(28)]
        fs = [(0, 1 + k, 1 + (k + 1) % 28) for k in range(28)]
        solid(nm, vs, fs, PRIMER)
beam("Fin", (0, -3.3, 1.2), (0, -3.25, .35), .03, .09, PRIMER, (.16, 0, 0))
beam("Fin", (0, -3.75, 1.1), (0, -3.75, .4), .03, .07, PRIMER, (-.12, 0, 0))
for s, side in ((-1, "L"), (1, "R")):
    beam("Stab" + side, (s * .8, -3.45, .25), (s * .03, -3.45, .25), .03, .05, PRIMER, (0, .08, .12))


# --- Inner skin, seen through the tears -------------------------------------------
def line(name):
    bm = part(name)
    bm.normal_update()
    col = bm.loops.layers.float_color.active
    skin = []
    for f in bm.faces:
        c = f.calc_center_median()
        near = min(abs(c.y - NOSE_Y), abs(c.y - TAIL_Y), abs(c.y + 2.7)) if name in ("Cabin", "Nose", "Tail") else \
            min(abs(abs(c.x) - ROOT_X), abs(abs(c.x) - SPLIT_X)) if name.startswith("Wing") else 0
        if f.material_index in (0, 1) and near < 0.6:
            skin.append(f)
    copy = {}
    for f in skin:
        for v in f.verts:
            if v not in copy:
                copy[v] = v.co - v.normal * GAP
    made = {v: bm.verts.new(c) for v, c in copy.items()}
    for f in skin:
        nf = bm.faces.new([made[v] for v in reversed(f.verts)])
        nf.material_index = 3
        nf.smooth = True
        for l in nf.loops:
            k = 0.75 + 0.35 * noise.noise(l.vert.co * 4)
            l[col] = (PRIMER[0] * k, PRIMER[1] * k, PRIMER[2] * k, 1)


for nm in ("Cabin", "Nose", "Tail", "Fin", "StabL", "StabR", "WingInL", "WingInR", "WingOutL", "WingOutR"):
    line(nm)


# --- Crumpling ---------------------------------------------------------------------
def crease(p, f):
    """Sharp-crested noise: sheet metal folds along lines, it does not ripple."""
    return 1 - 2 * abs(noise.noise(p * f))


def crumple(name, p):
    side = -1 if p.x < 0 else 1
    q = p.copy()
    n = Vector((noise.noise(p * 2.3 + Vector((3, 0, 0))), noise.noise(p * 2.3 + Vector((0, 7, 0))),
                noise.noise(p * 2.3 + Vector((0, 0, 11)))))
    if name == "Nose":
        t = max(0, p.y - NOSE_Y)
        q.y = NOSE_Y + t * 0.6
        q.z += 0.16 * t * t - 0.05 * t
        q += Vector((p.x, 0, p.z)) * (0.28 * crease(p, 2.2) * min(1, t * 1.5))
        q += n * 0.14
    elif name == "Cabin":
        belly = max(0, -0.15 - p.z)
        q.z += belly * 0.55
        q.x += side * belly * 0.18
        roof = max(0, p.z - 0.5) * max(0, p.y - 0.2)
        q.z -= roof * 0.25
        q += n * 0.1 + Vector((0.05 * side * crease(p, 2.4), 0, 0.05 * crease(p, 1.9)))
    elif name == "Tail":
        t = max(0, TAIL_Y - 0.55 - p.y)
        q.x += 0.24 * t
        q.z += 0.1 * t
        q += Vector((p.x, 0, p.z - .1)) * (0.3 * crease(p, 2.6)) + n * 0.07
    elif name.startswith("Wing"):
        x = abs(p.x)
        le = max(0, p.y - 0.75)
        q.y -= le * (0.5 + 0.4 * noise.noise(Vector((p.x * 1.7, 0, 0))))
        q.z += (p.z - .9) * 1.1 * le
        base = ROOT_X if "In" in name else SPLIT_X
        t = x - base
        q.z += 0.11 * crease(Vector((p.x, p.y * .35, 0)), 1.9) + (0.07 if "In" in name else -0.055) * t * t
        q.y -= 0.05 * t * t
        q += n * 0.09
    elif name in ("Fin", "Rudder"):
        t = max(0, p.z - 1.0)
        q.x += 0.42 * t * t + 0.07 * crease(p, 2.4)
        q += n * 0.05
    elif name.startswith(("Stab", "Flap", "Aileron")):
        t = abs(p.x) % 2
        q.z += 0.13 * crease(Vector((p.x, p.y * .4, 0)), 1.5) + 0.05 * t * t
        q += n * 0.05
    elif name.startswith("Gear"):
        t = max(0, -0.5 - p.z)
        q.y -= t * t * 0.55
        q.x += side * t * 0.1
    elif name == "Prop":
        # blades curl back from the tip, each by its own amount
        r = math.hypot(p.x, p.z)
        k = int(((math.atan2(p.x, p.z) / (2 * math.pi) + 1 / 6) % 1) * 3)
        t = max(0, r - 0.3)
        q.y -= (0.95, 0.5, 1.25)[k] * t * t
        f = 1 - (0.28, 0.1, 0.36)[k] * t
        q.x, q.z = p.x * f, p.z * f
    return q


scene = bpy.context.scene
done = []
total = 0
for name, bm in sorted(parts.items()):
    bmesh.ops.triangulate(bm, faces=bm.faces)
    bmesh.ops.delete(bm, geom=[v for v in bm.verts if not v.link_faces], context="VERTS")
    me = bpy.data.meshes.new("SM_Wreck_" + name)
    bm.to_mesh(me)
    for m in out_mats:
        me.materials.append(m)
    me.set_sharp_from_angle(angle=math.radians(38))
    ob = bpy.data.objects.new("SM_Wreck_" + name, me)
    scene.collection.objects.link(ob)
    ob.shape_key_add(name="Basis")
    key = ob.shape_key_add(name="Morph_Crumple")
    for i, v in enumerate(me.vertices):
        key.data[i].co = crumple(name, v.co)
    lo = [min(v.co[i] for v in me.vertices) for i in range(3)]
    hi = [max(v.co[i] for v in me.vertices) for i in range(3)]
    used = sorted({p.material_index for p in me.polygons})
    print("PART", name, len(me.polygons), [round(v, 2) for v in lo], [round(v, 2) for v in hi], used)
    total += len(me.polygons)
    done.append(ob)
print("TOTAL", total)
for o in list(scene.objects):
    if o not in done:
        bpy.data.objects.remove(o)
for m in out_mats:
    nt = m.node_tree
    b = next(n for n in nt.nodes if n.type == "BSDF_PRINCIPLED")
    b.inputs["Roughness"].default_value = 0.5
    vc = nt.nodes.new("ShaderNodeVertexColor")
    vc.layer_name = "Color"
    nt.links.new(vc.outputs["Color"], b.inputs["Base Color"])

# The game finds the liveries by name, so the source materials must not hold them.
for m in list(bpy.data.materials):
    if m not in out_mats:
        m.name = "SRC_" + m.name
for m, n in zip(out_mats, MATS):
    m.name = n

bpy.ops.export_scene.gltf(filepath=DST, export_format="GLB", export_yup=True, export_apply=False,
                          export_vertex_color="ACTIVE", export_all_vertex_colors=False,
                          export_morph=True, export_morph_normal=True)

if PREVIEW:
    for m in out_mats[:2]:
        nt, src = m.node_tree, bpy.data.materials["SRC_" + m.name]
        img = next(n.image for n in src.node_tree.nodes if n.type == "TEX_IMAGE" and "albedo" in n.image.name)
        tex = nt.nodes.new("ShaderNodeTexImage")
        tex.image = img
        nt.links.new(tex.outputs["Color"], next(n for n in nt.nodes if n.type == "BSDF_PRINCIPLED").inputs["Base Color"])
    off = {"Nose": (0, 1.3, 0), "Prop": (0, 2.2, 0), "Tail": (0, -1.3, 0), "Fin": (0, -1.4, .9), "Rudder": (0, -2.0, 1.0),
           "StabL": (-.8, -1.4, 0), "StabR": (.8, -1.4, 0), "WingInL": (-.8, 0, .5), "WingInR": (.8, 0, .5),
           "WingOutL": (-1.6, 0, .5), "WingOutR": (1.6, 0, .5), "FlapL": (-.8, -.7, .3), "FlapR": (.8, -.7, .3),
           "AileronL": (-1.6, -.7, .3), "AileronR": (1.6, -.7, .3)}
    for o in done:
        o.location = off.get(o.name[9:], (0, 0, 0))
        o.data.shape_keys.key_blocks[1].value = 1
    cam = bpy.data.objects.new("c", bpy.data.cameras.new("c"))
    sun = bpy.data.objects.new("s", bpy.data.lights.new("s", "SUN"))
    scene.collection.objects.link(cam)
    scene.collection.objects.link(sun)
    sun.data.energy, sun.rotation_euler = 4, (.7, .5, 0)
    scene.camera = cam
    scene.world = bpy.data.worlds.new("w")
    scene.world.color = (.5, .5, .5)
    scene.render.engine = "CYCLES"
    scene.cycles.samples = 12
    scene.render.resolution_x, scene.render.resolution_y = 1100, 700
    for i, loc in enumerate(((10, 10, 6), (-9, -9, 5))):
        cam.location = loc
        cam.rotation_euler = (Vector((0, 0, .2)) - Vector(loc)).to_track_quat("-Z", "Y").to_euler()
        scene.render.filepath = PREVIEW.replace(".png", f"{i}.png")
        bpy.ops.render.render(write_still=True)
