"""Foliage cards, trees, boulders and impostor atlas. blender -b -P trees_build.py -- <bark.jpg> <out>"""
import bpy, sys, os, math, random, time
import numpy as np
from mathutils import Vector, Matrix, noise
BARK, OUT = sys.argv[sys.argv.index('--')+1:][:2]
bpy.ops.wm.read_factory_settings(use_empty=True)
S = bpy.context.scene; C = S.collection
S.render.engine = 'CYCLES'
p = bpy.context.preferences.addons['cycles'].preferences
p.compute_device_type = 'CUDA'; p.refresh_devices()
for d in p.devices: d.use = d.type == 'CUDA'
S.cycles.device = 'GPU'; S.cycles.use_denoising = False
S.cycles.transparent_max_bounces = 64; S.render.film_transparent = True
S.render.use_persistent_data = True
S.view_settings.view_transform = 'Raw'
S.render.image_settings.file_format = 'OPEN_EXR'; S.render.image_settings.color_depth = '32'; S.render.image_settings.color_mode = 'RGBA'
cam = bpy.data.objects.new('cam', bpy.data.cameras.new('cam')); cam.data.type = 'ORTHO'; cam.data.clip_end = 500; C.objects.link(cam); S.camera = cam
t0 = time.time()
log = lambda *a: print('LOG', round(time.time()-t0, 1), *a, flush=True)

def render(w, h, scale, loc, look, spp, path):
    S.render.resolution_x, S.render.resolution_y = w, h
    cam.data.ortho_scale = scale; cam.location = loc
    cam.rotation_euler = (Vector(look)-Vector(loc)).to_track_quat('-Z', 'Y').to_euler()
    S.cycles.samples = spp; S.render.filepath = path
    bpy.ops.render.render(write_still=True)
    im = bpy.data.images.load(path, check_existing=False); im.colorspace_settings.name = 'Non-Color'
    a = np.empty(w*h*4, np.float32); im.pixels.foreach_get(a); bpy.data.images.remove(im)
    return a.reshape(h, w, 4)            # bottom row first

def mat(name):
    m = bpy.data.materials.new(name); m.use_nodes = True; m.node_tree.nodes.clear(); return m, m.node_tree

def normal_nodes(nt):
    """Camera-space shading normal (x right, y up, z toward viewer) encoded 0..1."""
    g = nt.nodes.new('ShaderNodeNewGeometry')
    f = nt.nodes.new('ShaderNodeMath'); f.operation = 'MULTIPLY_ADD'; nt.links.new(g.outputs['Backfacing'], f.inputs[0]); f.inputs[1].default_value = -2; f.inputs[2].default_value = 1
    sc = nt.nodes.new('ShaderNodeVectorMath'); sc.operation = 'SCALE'; nt.links.new(g.outputs['Normal'], sc.inputs[0]); nt.links.new(f.outputs[0], sc.inputs['Scale'])
    v = nt.nodes.new('ShaderNodeVectorTransform'); v.vector_type = 'NORMAL'; v.convert_from = 'WORLD'; v.convert_to = 'CAMERA'; nt.links.new(sc.outputs[0], v.inputs[0])
    e = nt.nodes.new('ShaderNodeVectorMath'); e.operation = 'MULTIPLY_ADD'; nt.links.new(v.outputs[0], e.inputs[0]); e.inputs[1].default_value = (.5, .5, -.5); e.inputs[2].default_value = (.5, .5, .5)
    return e.outputs[0]

def mesh_obj(name, V, F, uv=None, col=None, nrm=None, m=None):
    me = bpy.data.meshes.new(name); me.from_pydata(V, [], F); me.update()
    if uv is not None:
        l = me.uv_layers.new(name='UVMap'); idx = np.empty(len(me.loops), int); me.loops.foreach_get('vertex_index', idx)
        l.data.foreach_set('uv', np.asarray(uv, np.float32)[idx].ravel())
    if col is not None:
        a = me.color_attributes.new('Color', 'FLOAT_COLOR', 'POINT'); a.data.foreach_set('color', np.asarray(col, np.float32).ravel())
    if nrm is not None:
        me.shade_smooth(); me.normals_split_custom_set_from_vertices([Vector(n).normalized() for n in nrm])
    o = bpy.data.objects.new(name, me); C.objects.link(o)
    if m: me.materials.append(m)
    return o

# ---------- 1. foliage cards -------------------------------------------------
def vc_mats():
    a, nt = mat('vc_albedo'); at = nt.nodes.new('ShaderNodeVertexColor'); at.layer_name = 'Color'; e = nt.nodes.new('ShaderNodeEmission'); o = nt.nodes.new('ShaderNodeOutputMaterial')
    nt.links.new(at.outputs[0], e.inputs[0]); nt.links.new(e.outputs[0], o.inputs[0])
    b, nt = mat('vc_normal'); e = nt.nodes.new('ShaderNodeEmission'); o = nt.nodes.new('ShaderNodeOutputMaterial')
    nt.links.new(normal_nodes(nt), e.inputs[0]); nt.links.new(e.outputs[0], o.inputs[0]); return a, b
MA, MN = vc_mats()
R = random.Random(7)

def spruce_branch():
    V, F, K = [], [], []
    def needle(b, d, L, w, c):
        side = d.cross(Vector((0, 0, 1))); side = side.normalized() if side.length > 1e-3 else Vector((1, 0, 0))
        up = side.cross(d).normalized(); i = len(V); tip = b+d*L
        V.extend([b-side*w, b+side*w, tip, b+up*w*1.2]); K.extend([c]*4); F.extend([(i, i+1, i+3), (i+1, i+2, i+3), (i+2, i, i+3)])
    def twig(a, b, L, dens, droop=0):
        shade = R.uniform(.45, 1.25)*(1+min(0, (a.z+b.z))*3.2)
        n = int((b-a).length*dens); ax = (b-a).normalized()
        for k in range(n):
            t = R.random(); q = a.lerp(b, t); th = R.uniform(0, 2*math.pi)
            s = ax.cross(Vector((0, 0, 1))).normalized(); u = s.cross(ax)
            rad = s*math.cos(th)+u*math.sin(th)*.6
            d = (ax*R.uniform(.55, .95)+rad).normalized()
            g = R.uniform(.4, 1.45)*shade; tipb = .6+.8*t
            needle(q, d, L*R.uniform(.75, 1.15), .0021, (.030*g*tipb, .060*g*tipb, .020*g*tipb, 1))
        i = len(V); s = ax.cross(Vector((0, 0, 1))).normalized()*.004
        V.extend([a-s, a+s, b+s*.4, b-s*.4]); K.extend([(.05, .032, .018, 1)]*4); F.append((i, i+1, i+2, i+3))
    twig(Vector((0, 0, 0)), Vector((.97, 0, 0)), .05, 480)
    x = .05
    while x < .95:
        for sgn in (1, -1):
            L = (.24*(1-x**2.2)+.05)*R.uniform(.75, 1.1); a = math.radians(R.uniform(42, 58))
            b0 = Vector((x, 0, 0)); d = Vector((math.cos(a), sgn*math.sin(a), R.uniform(-.25, .1))); b1 = b0+d*L
            if b1.x > .985: b1.x = .985
            twig(b0, b1, .042, 430)
            for q in (.35, .6, .82):
                for s2 in (1, -1):
                    a2 = a+s2*math.radians(40); d2 = Vector((math.cos(a2), sgn*math.sin(a2), R.uniform(-.2, .1)))
                    e = b0.lerp(b1, q); f = e+d2*L*.36*(1.1-q*.5)
                    if f.x < .985 and abs(f.y) < .245: twig(e, f, .036, 380)
        x += R.uniform(.034, .05)
    return mesh_obj('sb', V, F, col=K)

def leaf_clump():
    V, F, K = [], [], []
    for k in range(520):
        r = .44*math.sqrt(R.random()); th = R.uniform(0, 2*math.pi); z = R.uniform(-.2, .2)*(1-(r/.5)**2)
        r *= .78+.22*math.sin(th*5+1.3)*math.sin(th*3)
        c = Vector((.5+r*math.cos(th), r*math.sin(th), z)); L = R.uniform(.03, .052)
        M = Matrix.Rotation(R.uniform(0, 6.28), 3, 'Z') @ Matrix.Rotation(R.gauss(0, .55), 3, 'X') @ Matrix.Rotation(R.gauss(0, .55), 3, 'Y')
        i = len(V); pts = [(-L, 0, 0), (-L*.3, L*.42, .004), (L*.35, L*.36, .004), (L, 0, 0), (L*.35, -L*.36, .004), (-L*.3, -L*.42, .004)]
        V.extend([c+M @ Vector(q) for q in pts]); g = R.uniform(.6, 1.25)*(1+z*1.6); K.extend([(.072*g, .118*g, .024*g, 1)]*6); F.append(tuple(range(i, i+6)))
    return mesh_obj('lc', V, F, col=K)

def dilate(rgb, a, it=10):
    m = a > .25; acc = np.where(m[..., None], rgb, 0).astype(np.float64); w = m.astype(np.float64)
    out = acc.copy(); ow = w.copy()
    for k in range(it):
        r = 2**min(k, 6)
        for ax in (0, 1):
            acc = acc+np.roll(acc, r, ax)+np.roll(acc, -r, ax); w = w+np.roll(w, r, ax)+np.roll(w, -r, ax)
        s = w.max(); acc /= s; w /= s
        fill = (ow <= 0) & (w > 1e-9); out[fill] = acc[fill]/w[fill][:, None]; ow[fill] = 1
    return out.astype(np.float32)

srgb = lambda v: np.where(v <= .0031308, v*12.92, 1.055*np.power(np.clip(v, 1e-9, 1), 1/2.4)-.055)
def save(arr, name):
    h, w, _ = arr.shape; im = bpy.data.images.new(name, w, h, alpha=True); im.colorspace_settings.name = 'Non-Color'; im.alpha_mode = 'CHANNEL_PACKED'
    im.pixels.foreach_set(np.clip(arr, 0, 1).astype(np.float32).ravel()); im.filepath_raw = os.path.join(OUT, name); im.file_format = 'PNG'; im.save(); return im

ATL = 1024
fa = np.zeros((ATL, ATL, 4), np.float32); fn = np.zeros((ATL, ATL, 4), np.float32); fn[...] = (.5, .5, 1, 1)
def card(obj, w, h, x, y, scale, cx):
    for m, dst in ((MA, fa), (MN, fn)):
        obj.data.materials.clear(); obj.data.materials.append(m)
        im = render(w, h, scale, (cx, 0, 5), (cx, 0, 0), 48, os.path.join(OUT, 'tmp.exr'))
        a = im[..., 3]; rgb = np.where(a[..., None] > .01, im[..., :3]/np.maximum(a, .01)[..., None], 0); rgb = dilate(rgb, a)
        dst[y:y+h, x:x+w, :3] = rgb
        if dst is fa: dst[y:y+h, x:x+w, 3] = a
    obj.hide_render = True
b = spruce_branch(); card(b, 1024, 512, 0, 512, 1.0, .5)
b = leaf_clump(); card(b, 512, 512, 0, 0, 1.0, .5)
bk = bpy.data.images.load(BARK); bk.scale(512, 512); px = np.empty(512*512*4, np.float32); bk.pixels.foreach_get(px); px = px.reshape(512, 512, 4)[..., :3]
fa[0:512, 512:, :3] = np.power(px, 2.2)*.55; fa[0:512, 512:, 3] = 1
enc = fa.copy(); enc[..., :3] = srgb(fa[..., :3]*3.0)      # stored x3 for 8-bit precision, undone in the material
IA = save(enc, 'foliage_albedo.png'); IN = save(fn, 'foliage_normal.png'); log('cards')

# ---------- 2. trees ------------------------------------------------------------
UV_SPR = (0, .5, 1, 1); UV_LEAF = (0, 0, .5, .5); UV_BARK = (.53, .03, .97, .47)
class B:
    def __init__(s): s.V, s.F, s.U, s.N = [], [], [], []
    def trunk(s, H, r0, sides, rings, lean=0):
        i0 = len(s.V)
        for k in range(rings+1):
            t = k/rings; r = r0*(1-t)**.8*(1+.5*max(0, .06-t)/.06)+.015
            for j in range(sides+1):
                a = 2*math.pi*j/sides; n = Vector((math.cos(a), math.sin(a), 0))
                s.V.append(n*r+Vector((lean*t*t, 0, H*t))); s.N.append(n)
                s.U.append((UV_BARK[0]+(UV_BARK[2]-UV_BARK[0])*j/sides, UV_BARK[1]+(UV_BARK[3]-UV_BARK[1])*(t*3 % 1 if 0 < t < 1 else t)))
        for k in range(rings):
            for j in range(sides):
                a = i0+k*(sides+1)+j; s.F.append((a, a+1, a+sides+2, a+sides+1))
    def card(s, o, d, side, L, W, segs, bend, uv, H, ctr):
        i0 = len(s.V); up = side.cross(d).normalized()
        for k in range(segs+1):
            t = k/segs; q = o+d*(L*t)+Vector((0, 0, bend*L*t*t))
            for sg in (-1, 1):
                v = q+side*(W*.5*sg); s.V.append(v)
                s.U.append((uv[0]+(uv[2]-uv[0])*t, uv[1]+(uv[3]-uv[1])*(sg*.5+.5)))
                n = (v-ctr(v)); n = n.normalized() if n.length > .01 else Vector((0, 0, 1)); s.N.append((n+Vector((0, 0, .35))).normalized())
        for k in range(segs): a = i0+2*k; s.F.append((a, a+1, a+3, a+2))

def spruce(seed, H, rad, whorls, per, segs, cross, sides, W=.5):
    r = random.Random(seed); b = B(); b.trunk(H, .27, sides, 4 if sides > 4 else 2)
    ctr = lambda v: Vector((0, 0, v.z*.86))
    for w in range(whorls):
        t = (w+.5)/whorls; z = H*(.06+.93*t); L0 = rad*((1-t)**.82)+.22; off = r.uniform(0, 6.28)
        for k in range(per):
            a = off+2*math.pi*k/per+r.uniform(-.22, .22); L = L0*r.uniform(.72, 1.14)
            pitch = math.radians(-26+44*t+r.uniform(-8, 8)); d = Vector((math.cos(a)*math.cos(pitch), math.sin(a)*math.cos(pitch), math.sin(pitch)))
            flat = Vector((-math.sin(a), math.cos(a), 0)); up = flat.cross(d)*-1
            roll = r.uniform(-.45, .45); side = (flat*math.cos(roll)+up*math.sin(roll)).normalized(); o = Vector((0, 0, z+r.uniform(-.15, .15)))
            b.card(o, d, side, L, max(.42, L*W), segs, .1, UV_SPR, H, ctr)
            if cross: b.card(o, d, (up*math.cos(roll)-flat*math.sin(roll)).normalized(), L*.96, max(.34, L*W*.62), segs, .1, UV_SPR, H, ctr)
    # leader
    for k in range(3 if cross else 2): a = math.pi*k/(3 if cross else 2); b.card(Vector((0, 0, H*.93)), Vector((0, 0, 1)), Vector((math.cos(a), math.sin(a), 0)), H*.085, .42, 1, 0, UV_SPR, H, ctr)
    return b

def broad(seed, H, clumps, size, sides):
    r = random.Random(seed); b = B(); b.trunk(H*.55, .27, sides, 3, .3); c0 = Vector((0, 0, H*.5)); ctr = lambda v: c0
    lobes = [Vector((r.uniform(-1, 1)*2.3, r.uniform(-1, 1)*2.3, H*r.uniform(.24, .74))) for _ in range(9)]+[Vector((0, 0, H*.8))]
    for k in range(clumps):
        lb = lobes[k % len(lobes)]; u = Vector((r.gauss(0, 1), r.gauss(0, 1), r.gauss(0, .85))).normalized(); q = lb+u*r.uniform(1.3, 2.3)
        n = (u+Vector((r.gauss(0, .5), r.gauss(0, .5), r.gauss(0, .5)))).normalized(); d = n.orthogonal().normalized(); d = (Matrix.Rotation(r.uniform(0, 6.28), 3, n) @ d); side = n.cross(d); s2 = size*r.uniform(.8, 1.25)
        b.card(q-d*s2*.5, d, side, s2, s2, 1, 0, UV_LEAF, H, ctr)
    return b

TM, nt = mat('tree')   # preview/bake/impostor material with switchable output
tx = nt.nodes.new('ShaderNodeTexImage'); tx.image = IA; tx.interpolation = 'Linear'
lin = nt.nodes.new('ShaderNodeGamma'); lin.inputs[1].default_value = 2.2; nt.links.new(tx.outputs[0], lin.inputs[0])
ao = nt.nodes.new('ShaderNodeVertexColor'); ao.layer_name = 'Color'
mul = nt.nodes.new('ShaderNodeMix'); mul.data_type = 'RGBA'; mul.blend_type = 'MULTIPLY'; mul.inputs[0].default_value = 1
ci = [s for s in mul.inputs if s.type == 'RGBA']; nt.links.new(lin.outputs[0], ci[0]); nt.links.new(ao.outputs[0], ci[1]); mo = [s for s in mul.outputs if s.type == 'RGBA'][0]
em = nt.nodes.new('ShaderNodeEmission'); df = nt.nodes.new('ShaderNodeBsdfDiffuse'); tr = nt.nodes.new('ShaderNodeBsdfTransparent'); mx = nt.nodes.new('ShaderNodeMixShader'); ou = nt.nodes.new('ShaderNodeOutputMaterial')
cut = nt.nodes.new('ShaderNodeMath'); cut.operation = 'GREATER_THAN'; cut.inputs[1].default_value = .4; nt.links.new(tx.outputs[1], cut.inputs[0]); nt.links.new(cut.outputs[0], mx.inputs[0]); nt.links.new(tr.outputs[0], mx.inputs[1]); nt.links.new(mx.outputs[0], ou.inputs[0])
NN = normal_nodes(nt)
def mode(k):
    for l in list(mx.inputs[2].links): nt.links.remove(l)
    nt.links.new({'bake': df, 'albedo': em, 'normal': em}[k].outputs[0], mx.inputs[2])
    for l in list(em.inputs[0].links): nt.links.remove(l)
    if k != 'bake': nt.links.new(mo if k == 'albedo' else NN, em.inputs[0])

def make(name, b):
    o = mesh_obj(name, b.V, b.F, uv=b.U, col=[(1, 1, 1, 1)]*len(b.V), nrm=b.N, m=TM); return o
from mathutils.bvhtree import BVHTree
_dirs = []
for k in range(28):
    z = 1-2*(k+.5)/28; ph = k*2.399963; q = math.sqrt(1-z*z); _dirs.append(Vector((q*math.cos(ph), q*math.sin(ph), z)))
def bake_ao(o, opacity=.45, dist=3.5, ground=None):
    """Ray-cast sky visibility per vertex; each surface crossed absorbs `opacity`."""
    me = o.data; tree = BVHTree.FromPolygons([v.co for v in me.vertices], [f.vertices for f in me.polygons])
    at = me.color_attributes['Color']; rr = random.Random(3); tot = 0; tint = 1
    for i, v in enumerate(me.vertices):
        if i % 4 == 0: tint = rr.uniform(.8, 1.2)
        acc = wsum = 0
        for d in _dirs:
            w = .35+.65*max(0, d.z)
            if opacity > .9 and d.dot(v.normal) < .05: continue
            T_, org, left = 1., v.co+d*.06, dist
            if ground is not None and d.z < 0 and (ground-org.z)/d.z < dist: T_ = 0
            while T_ > .05:
                h = tree.ray_cast(org, d, left)
                if h[0] is None: break
                T_ *= 1-opacity; left -= h[3]+.02; org = h[0]+d*.02
                if left <= 0: break
            acc += w*T_; wsum += w
        c = acc/max(wsum, 1e-6)
        if opacity < .9: c = min(1, max(.16, (c*1.9)**1.15*tint))
        at.data[i].color = (c, c, c, 1); tot += c
    return tot/len(me.vertices)

specs = {  # LOD0, LOD1, high-poly impostor source
 'SpruceA': (lambda q: spruce(3, 21, 3.5, *q), [(26, 6, 2, True, 6), (17, 5, 1, False, 4, 1.0), (40, 7, 2, True, 8)], 21),
 'SpruceB': (lambda q: spruce(11, 17, 3.1, *q), [(22, 6, 2, True, 6), (15, 5, 1, False, 4, 1.0), (34, 7, 2, True, 8)], 17),
 'Broad': (lambda q: broad(5, 13, *q), [(260, 2.3, 6), (90, 3.6, 4), (520, 1.9, 8)], 13)}
keep, src = [], {}
for nm, (fn_, qs, H) in specs.items():
    for k, q in enumerate(qs):
        o = make(f'SM_{nm}_LOD{k}' if k < 2 else f'SRC_{nm}', fn_(q)); m = bake_ao(o)
        log(o.name, 'tris', sum(len(f.vertices)-2 for f in o.data.polygons), 'ao', round(m, 2))
        if k < 2: keep.append(o)
        else: src[nm] = (o, H)

# match mean occlusion across LODs so swaps keep their brightness
def mean_ao(o): return sum(d.color[0] for d in o.data.color_attributes['Color'].data)/len(o.data.vertices)
for nm in specs:
    goal = mean_ao(src[nm][0])
    for o in keep:
        if nm not in o.name: continue
        base = [d.color[0] for d in o.data.color_attributes['Color'].data]; lo, hi = .2, 12
        # outer card tips hit 1.0, so darken by gamma plus a radial/height term
        rad = [min(1, math.hypot(v.co.x, v.co.y)/2.6) for v in o.data.vertices]; base = [min(.97, b)*(.72+.28*r) for b, r in zip(base, rad)]
        for _ in range(24):
            g = (lo+hi)/2; m = sum(b**g for b in base)/len(base); lo, hi = (g, hi) if m > goal else (lo, g)
        for d, b in zip(o.data.color_attributes['Color'].data, base): d.color = (b**g, b**g, b**g, 1)
        log(o.name, 'ao ->', round(mean_ao(o), 2), 'gamma', round(g, 2))
# ---------- 3. impostors: 4 azimuths x 3 species, rows = elevation 0/32/68 deg ------
T = 256; EL = (0, 32, 68); ia = np.zeros((T*3, T*12, 4), np.float32); inn = np.zeros_like(ia)
for si, nm in enumerate(specs):
    o, H = src[nm]
    for x in C.objects: x.hide_render = x is not o
    D = H*1.06; c = Vector((0, 0, H*.5))
    for pas, dst in (('albedo', ia), ('normal', inn)):
        mode(pas)
        for az in range(4):
            for e, el in enumerate(EL):
                a = math.radians(az*90); q = math.radians(el); dr = Vector((math.sin(a)*math.cos(q), -math.cos(a)*math.cos(q), math.sin(q)))
                im = render(T, T, D, c+dr*60, c, 24, os.path.join(OUT, 'tmp.exr')); al = im[..., 3]
                rgb = dilate(np.where(al[..., None] > .01, im[..., :3]/np.maximum(al, .01)[..., None], 0), al)
                X = (si*4+az)*T; Y = (2-e)*T      # row 0 (eye level) at the top of the image
                dst[Y:Y+T, X:X+T, :3] = rgb; dst[Y:Y+T, X:X+T, 3] = al
    log('impostor', nm)
ia[..., :3] = srgb(ia[..., :3]); inn[..., 3] = 1
save(ia, 'imp_albedo.png'); save(inn, 'imp_normal.png')

# ---------- 4. boulders ---------------------------------------------------------------
rk = []
for v in range(3):
    for lod, sub in ((0, 4), (1, 2)):
        bpy.ops.mesh.primitive_ico_sphere_add(subdivisions=sub, radius=1); o = bpy.context.object; o.name = f'SM_Rock{"ABC"[v]}_LOD{lod}'
        for vt in o.data.vertices:
            q = vt.co.normalized(); s = Vector((v*13.1, v*7.7, 3))
            cell = noise.voronoi(q*1.15+s)[0]; f = .8+.55*(cell[1]-cell[0])+.22*noise.fractal(q*2.2+s, 1, 2, 4 if lod == 0 else 2)
            # flatten along a few random planes for fractured faces
            co = q*f
            for pn in range(5):
                n = Vector((math.sin(pn*2.4+v), math.cos(pn*1.7+v*2), math.sin(pn*3.1+v*.7))).normalized(); dd = co.dot(n)-.62
                if dd > 0: co -= n*dd*.8
            vt.co = Vector((co.x*1.25, co.y, co.z*.78))
        o.data.shade_smooth(); o.data.color_attributes.new('Color', 'FLOAT_COLOR', 'POINT'); o.data.materials.append(TM) ; rk.append(o)
WM, n2 = mat('rock'); d = n2.nodes.new('ShaderNodeBsdfDiffuse'); ou2 = n2.nodes.new('ShaderNodeOutputMaterial'); n2.links.new(d.outputs[0], ou2.inputs[0])
for o in rk: o.data.materials.clear(); o.data.materials.append(WM); log(o.name, bake_ao(o, 1.0, 1.5, -.45))

def export(objs, f):
    for x in bpy.context.selected_objects: x.select_set(False)
    for o in objs: o.hide_render = False; o.select_set(True); o.data.materials.clear()
    bpy.ops.export_scene.gltf(filepath=os.path.join(OUT, f), use_selection=True, export_format='GLB', export_yup=True, export_apply=True, export_vertex_color='ACTIVE', export_active_vertex_color_when_no_material=True, export_normals=True, export_texcoords=True)
export(keep, 'trees.glb'); export(rk, 'rocks.glb'); log('DONE')
