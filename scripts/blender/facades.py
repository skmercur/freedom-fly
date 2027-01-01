"""Facades and roofs of Algiers: nine 12.8 m tiles of 4 bays x 4 floors, modelled and rendered flat.

blender -b --factory-startup -P scripts/blender/facades.py -- <out_dir> [size]
Writes facades.png, a vertical strip: RGB = colour with soft occlusion, A = glass.
"""
import bpy, sys, os, math, random, numpy as np
ARGV = sys.argv[sys.argv.index('--')+1:]; OUT = ARGV[0]; SIZE = int(ARGV[1]) if len(ARGV) > 1 else 512
bpy.ops.wm.read_factory_settings(use_empty=True)
S = bpy.context.scene; B = 3.2; N = 4; T = B*N
S.render.engine = 'CYCLES'; S.cycles.samples = 64; S.cycles.use_denoising = True; S.cycles.max_bounces = 3
S.render.resolution_x = S.render.resolution_y = SIZE; S.view_settings.view_transform = 'Standard'
world = bpy.data.worlds.new('W'); S.world = world; world.use_nodes = True
bg = next(n for n in world.node_tree.nodes if n.type == 'BACKGROUND'); bg.inputs[0].default_value = (1, 1, 1, 1); bg.inputs[1].default_value = 1
mats = {}
def mat(c, glass=False):
    k = (tuple(round(v, 3) for v in c), glass)
    if k not in mats:
        m = bpy.data.materials.new('m'); m.use_nodes = True; b = next(n for n in m.node_tree.nodes if n.type == 'BSDF_PRINCIPLED')
        b.inputs['Base Color'].default_value = (*c, 1); b.inputs['Roughness'].default_value = .9; b.inputs['Specular IOR Level'].default_value = 0; m['glass'] = glass; mats[k] = m
    return mats[k]
class Mesh:
    """Boxes gathered per material, each repeated one tile to every side so occlusion wraps."""
    def __init__(s): s.g = {}
    def add(s, m, v, f):
        V, F = s.g.setdefault(m, ([], [])); i = len(V); V += v; F += [tuple(a+i for a in q) for q in f]
    def box(s, c, x0, x1, y0, y1, z0, z1, glass=False):
        v = [(x, y, z) for x in (x0, x1) for y in (y0, y1) for z in (z0, z1)]
        s.add(mat(c, glass), v, [(0, 1, 3, 2), (4, 6, 7, 5), (0, 4, 5, 1), (2, 3, 7, 6), (0, 2, 6, 4), (1, 5, 7, 3)])
    def disc(s, c, x, y, z, r, axis='y', depth=.05, n=14, r2=None):
        r2 = r if r2 is None else r2; v = []
        for d, q in ((0, r), (depth, r2)):
            for i in range(n):
                a = 2*math.pi*i/n; p, t = q*math.cos(a), q*math.sin(a); v.append((x+p, y-d, z+t) if axis == 'y' else (x+p, y+t, z+d))
        s.add(mat(c), v, [tuple(range(n)), tuple(range(n, 2*n))]+[(i, (i+1) % n, n+(i+1) % n, n+i) for i in range(n)])
    def build(s):
        for m, (v, f) in s.g.items():
            me = bpy.data.meshes.new('o'); me.from_pydata(v, [], f); me.materials.append(m); me.validate()
            for dx in (-T, 0, T):
                for dz in (-T, 0, T): o = bpy.data.objects.new('o', me); o.location = (dx, dz if s.flat else 0, 0 if s.flat else dz); S.collection.objects.link(o)
WHITE = (.74, .71, .64); IRON = (.05, .07, .09); GLASS = (.035, .05, .065); WOOD = (.16, .09, .05)
BLUE = [(.06, .19, .36), (.08, .24, .40), (.05, .16, .30), (.45, .45, .42)]
def window(m, x, z, w, h, frame, deep=.22, mull=1, trans=True):
    m.box(GLASS, x-w/2, x+w/2, deep-.02, deep, z, z+h, True)
    for a, b in ((x-w/2, x-w/2+.06), (x+w/2-.06, x+w/2)): m.box(frame, a, b, deep-.1, deep, z, z+h)
    for a, b in ((z, z+.06), (z+h-.06, z+h)): m.box(frame, x-w/2, x+w/2, deep-.1, deep, a, b)
    for i in range(mull): c = x-w/2+w*(i+1)/(mull+1); m.box(frame, c-.035, c+.035, deep-.1, deep, z, z+h)
    if trans: m.box(frame, x-w/2, x+w/2, deep-.1, deep, z+h*.72, z+h*.72+.05)
def punched(m, c, x, z, holes, depth=.5):
    """One bay of wall, B x B, with rectangular openings (x0, x1, z0, z1) in bay coordinates."""
    xs = sorted({0, B, *[v for h in holes for v in h[:2]]}); zs = sorted({0, B, *[v for h in holes for v in h[2:]]})
    for a, b in zip(xs, xs[1:]):
        for p, q in zip(zs, zs[1:]):
            if not any(h[0] <= a and b <= h[1] and h[2] <= p and q <= h[3] for h in holes): m.box(c, x+a, x+b, 0, depth, z+p, z+q)
def rail(m, x0, x1, z, y, c=IRON, h=.95, gap=.13):
    for zz in (z+.05, z+h): m.box(c, x0, x1, y-.03, y, zz-.03, zz+.02)
    n = int((x1-x0)/gap)
    for i in range(n+1): a = x0+(x1-x0)*i/n; m.box(c, a-.012, a+.012, y-.02, y, z, z+h)
def shutter(m, x0, x1, z, h, c, y=-.05):
    m.box(tuple(v*.75 for v in c), x0, x1, y, 0, z, z+h)
    k = int(h/.09)
    for i in range(k): a = z+h*(i+.2)/k; m.box(c, x0+.04, x1-.04, y-.025, y, a, a+.055)
def dish(m, r, x, z, y=-.35): m.disc((.62, .62, .6), x, y, z, .36, depth=.1, r2=.26); m.box((.3, .3, .3), x-.02, x+.02, y, 0, z-.03, z+.03)
def ac(m, x, z, y=0): m.box((.7, .7, .68), x-.4, x+.4, y-.34, y, z, z+.55); m.disc((.12, .12, .12), x-.1, y-.341, z+.28, .2, depth=.01)
def laundry(m, r, x0, x1, z, y):
    x = x0+.1
    while x < x1-.3: w = r.uniform(.25, .6); m.box(r.choice([(.6, .1, .1), (.1, .2, .5), (.75, .75, .72), (.7, .55, .15), (.15, .4, .3), (.55, .35, .45)]), x, x+w, y-.01, y+.01, z-r.uniform(.4, .8), z); x += w+.06
def haussmann(m, r):
    for j in range(N):
        for i in range(N):
            x, z = i*B, j*B; w = 1.1; c = x+B/2; lo = .32 if j % 2 == 0 else .75; h = 2.45-lo+.2
            punched(m, WHITE, x, z, [(B/2-w/2, B/2+w/2, lo, lo+h)]); window(m, c, z+lo, w, h, (.62, .62, .58))
            col = BLUE[(j*2) % 3]; closed = r.random() < .22
            if closed: shutter(m, c-w/2, c, z+lo, h, col, .1); shutter(m, c, c+w/2, z+lo, h, col, .1)
            else: shutter(m, c-w/2-.58, c-w/2-.02, z+lo, h, col); shutter(m, c+w/2+.02, c+w/2+.58, z+lo, h, col)
            m.box(WHITE, c-w/2-.12, c+w/2+.12, -.16, 0, z+lo+h+.06, z+lo+h+.2)
            if j % 2 == 0: 
                for s in (-.8, .8): m.box(WHITE, c+s-.09, c+s+.09, -.6, 0, z-.18, z+.12)
                m.box(WHITE, c-1.2, c+1.2, -.85, 0, z+.12, z+.26); rail(m, c-1.18, c+1.18, z+.26, -.8)
            else: rail(m, c-w/2, c+w/2, z+lo, -.06, h=.55)
        m.box(WHITE, 0, T, -.12, 0, j*B-.06, j*B+.05)
def flats(m, r):
    c = (.70, .66, .58)
    for j in range(N):
        for i in range(N):
            x, z = i*B, j*B
            if i % 2 == 0:
                punched(m, c, x, z, [(.25, 2.95, .2, 2.75)], .3); m.box(tuple(v*.9 for v in c), x+.1, x+3.1, 1.35, 1.5, z, z+B); m.box(c, x, x+.24, .3, 1.5, z, z+B); m.box(c, x+2.96, x+B, .3, 1.5, z, z+B); m.box(c, x+.24, x+2.96, .3, 1.5, z, z+.19); m.box(c, x+.24, x+2.96, .3, 1.5, z+2.76, z+B)
                m.box(GLASS, x+.6, x+2.4, 1.3, 1.34, z+.2, z+2.3, True); m.box((.6, .6, .57), x+1.46, x+1.54, 1.24, 1.3, z+.2, z+2.3)
                k = r.random()
                if k < .35: m.box(c, x+.25, x+2.95, -.05, .06, z+.2, z+1.1)
                elif k < .7: rail(m, x+.25, x+2.95, z+.2, .05, h=.9)
                else: m.box((.25, .36, .42), x+.25, x+2.95, .0, .05, z+.2, z+1.2)
                if r.random() < .4: laundry(m, r, x+.4, x+2.7, z+1.95, .25)
                if r.random() < .35: m.box(r.choice([(.55, .45, .2), (.3, .42, .25), (.5, .2, .12)]), x+.25, x+2.95, .05, .1, z+2.75-r.uniform(.5, 1.3), z+2.75)
            else:
                w = 1.35; punched(m, c, x, z, [(B/2-w/2, B/2+w/2, .95, 2.35)], .3); window(m, x+B/2, z+.95, w, 1.4, (.62, .62, .6), trans=False)
                s = r.uniform(.1, 1.3); m.box((.55, .53, .47), x+B/2-w/2, x+B/2+w/2, .02, .08, z+2.35-s, z+2.35); m.box(c, x+.8, x+2.4, -.08, 0, z+.87, z+.95)
                if r.random() < .5: ac(m, x+B-.55, z+.25)
                if r.random() < .5: dish(m, r, x+.4, z+1.5)
def casbah(m, r):
    c = (.78, .76, .70)
    for j in range(N):
        for i in range(N):
            x, z = i*B, j*B; k = r.random()
            if k < .3: m.box(c, x, x+B, 0, .5, z, z+B)
            elif k < .8:
                w, h, o = r.uniform(.45, .7), r.uniform(.6, 1), r.uniform(.5, 1.8); punched(m, c, x, z, [(o, o+w, 1.2, 1.2+h)], .5); m.box((.03, .03, .03), x+o, x+o+w, .3, .32, z+1.2, z+1.2+h)
                for q in range(1, 4): a = x+o+w*q/4; m.box(IRON, a-.015, a+.015, .05, .08, z+1.2, z+1.2+h)
                m.box(r.choice([(.2, .38, .45), (.45, .28, .15), c]), x+o-.06, x+o+w+.06, -.03, 0, z+1.2+h, z+1.3+h)
            else:
                m.box(c, x, x+B, 0, .5, z, z+B); m.box(c, x+.5, x+2.7, -.8, 0, z+.7, z+B-.1); m.box((.03, .03, .03), x+1.3, x+1.9, -.81, -.79, z+1.4, z+2.2)
                for q in range(6): a = x+.6+q*.38; m.add(mat(WOOD), [(a, -.75, z+.7), (a+.1, -.75, z+.7), (a+.1, 0, z-.05), (a, 0, z-.05), (a, -.62, z+.7), (a+.1, -.62, z+.7), (a+.1, 0, z+.1), (a, 0, z+.1)], [(0, 1, 2, 3), (4, 5, 6, 7), (0, 3, 7, 4), (1, 2, 6, 5)])
def slab(m, r):
    c = (.66, .62, .55)
    for j in range(N):
        for i in range(N):
            x, z = i*B, j*B
            if i % 4 == 3:
                m.box((.2, .18, .16), x, x+B, .5, .55, z, z+B)
                for a in range(8):
                    for b in range(8): u, v = x+a*B/8, z+b*B/8; m.box(c, u, u+.1, 0, .15, v, v+B/8); m.box(c, u, u+B/8, 0, .15, v, v+.1)
            else:
                w = 1.5; punched(m, c, x, z, [(B/2-w/2, B/2+w/2, .9, 2.3)], .3); window(m, x+B/2, z+.9, w, 1.4, (.6, .6, .58), trans=False)
                if r.random() < .6: s = r.uniform(.2, 1.4); m.box(r.choice([(.5, .48, .42), (.35, .42, .46), (.5, .36, .2)]), x+B/2-w/2, x+B/2+w/2, .02, .08, z+2.3-s, z+2.3)
                if r.random() < .5: laundry(m, r, x+.8, x+2.5, z+.85, -.3)
                if r.random() < .45: dish(m, r, x+.35+r.random()*.1, z+r.uniform(1, 2.3))
                if r.random() < .3: ac(m, x+B-.5, z+.2)
            m.box((.45, .42, .37), x-.02, x+.02, -.01, 0, z, z+B)
        m.box((.5, .47, .42), 0, T, -.05, 0, j*B-.05, j*B+.05)
def office(m, r):
    for j in range(N):
        z = j*B; m.box((.09, .13, .17), 0, T, .1, .14, z+.9, z+B-.15, True); m.box((.42, .44, .46), 0, T, 0, .14, z-.15, z+.9)
        for i in range(N*2): x = i*B/2; m.box((.55, .56, .57), x-.05, x+.05, -.1, .1, z-.15, z+B); m.box((.055, .08, .1) if r.random() < .5 else (.16, .2, .22), x+.06, x+B/2-.06, .08, .1, z+.95, z+B-.2, True)
def shed(m, r):
    for i in range(64): x = i*T/64; m.box((.52, .56, .58), x, x+T/128, -.05, .1, 0, T)
    m.box((.5, .54, .56), 0, T, 0, .1, 0, T)
    for j in range(N): m.box((.3, .33, .35), 0, T, -.07, 0, j*B-.05, j*B+.03)
    for j in (1, 3): m.box(GLASS, 0, T, -.06, 0, j*B+1.9, j*B+2.8, True)
def shops(m, r):
    """Four kinds of ground floor, one per row."""
    for i in range(N):
        x = i*B
        # roller shutters and signs
        m.box((.62, .58, .5), x, x+B, .2, .5, 0, B); m.box((.62, .58, .5), x, x+.3, 0, .2, 0, 2.95); m.box((.62, .58, .5), x+B-.3, x+B, 0, .2, 0, 2.95); m.box(r.choice([(.5, .08, .06), (.05, .2, .4), (.06, .3, .16), (.6, .45, .08)]), x+.3, x+B-.3, -.06, .2, 2.4, 2.95); m.box((.62, .58, .5), x, x+B, 0, .2, 2.95, B)
        if r.random() < .5: 
            for q in range(18): m.box((.4, .42, .42), x+.3, x+B-.3, .1, .2, q*.13, q*.13+.1)
        else: m.box(GLASS, x+.3, x+B-.3, .15, .19, .3, 2.4, True); m.box((.5, .5, .5), x+1.55, x+1.65, .1, .15, 0, 2.4)
        # arcade
        z = B; m.box((.14, .12, .1), x, x+B, 2.5, 2.6, z, z+B); m.box(GLASS, x+.9, x+2.3, 2.45, 2.5, z+.1, z+2.2, True)
        for k in range(12):
            a, b = math.pi*k/12, math.pi*(k+1)/12; R = 1.2; xa, xb = x+B/2-R*math.cos(a), x+B/2-R*math.cos(b); zt = z+1.6+R*min(math.sin(a), math.sin(b)); m.box(WHITE, xa, xb, 0, .5, zt, z+B)
        m.box(WHITE, x, x+.4, -.05, .5, z, z+B); m.box(WHITE, x+B-.4, x+B, -.05, .5, z, z+B); m.box(WHITE, x-.1, x+.5, -.1, .5, z+1.5, z+1.64); m.box(WHITE, x+B-.5, x+B+.1, -.1, .5, z+1.5, z+1.64)
        # awnings
        z = 2*B; m.box((.66, .62, .54), x, x+B, .3, .5, z, z+B); m.box(GLASS, x+.2, x+B-.2, .2, .3, z+.5, z+2.3, True); m.box((.66, .62, .54), x, x+B, 0, .3, z+2.55, z+B); col = r.choice([(.55, .1, .08), (.08, .26, .2), (.1, .2, .42), (.6, .5, .3)])
        for q in range(8): a = x+.1+q*(B-.2)/8; m.add(mat(col if q % 2 else (.72, .7, .64)), [(a, -1.1, z+1.9), (a+(B-.2)/8, -1.1, z+1.9), (a+(B-.2)/8, 0, z+2.6), (a, 0, z+2.6)], [(0, 1, 2, 3)])
        # house wall with doors
        z = 3*B; c = (.7, .66, .58)
        if i % 2: punched(m, c, x, z, [(1, 2.2, 0, 2.3)], .3); m.box(r.choice([(.16, .09, .05), (.1, .22, .3), (.12, .2, .14)]), x+1, x+2.2, .2, .25, z, z+2.3)
        else: punched(m, c, x, z, [(.9, 2.2, 1, 2.2)], .3); window(m, x+1.55, z+1, 1.3, 1.2, (.5, .5, .48), trans=False); [m.box(IRON, x+.9+q*.16, x+.93+q*.16, .03, .06, z+1, z+2.2) for q in range(9)]
def roof(m, r):
    m.box((.5, .48, .44), 0, T, 0, T, -.2, 0)
    for i in range(4):
        for j in range(4): k = r.uniform(.85, 1.1); m.box((.5*k, .48*k, .44*k), i*B+.02, i*B+B-.02, j*B+.02, j*B+B-.02, 0, .02)
    for _ in range(7): x, y = r.uniform(1, T-1), r.uniform(1, T-1); m.disc(r.choice([(.72, .72, .7), (.1, .25, .5), (.72, .72, .7)]), x, y, 0, .55, 'z', 1.3)
    for _ in range(9): m.disc((.62, .62, .6), r.uniform(.5, T-.5), r.uniform(.5, T-.5), .5, .4, 'z', .1, r2=.5)
    for _ in range(6): x, y = r.uniform(.6, T-1), r.uniform(.6, T-1); m.box((.66, .66, .64), x, x+.8, y, y+.35, 0, .6)
    for _ in range(3): x, y = r.uniform(1, T-4), r.uniform(1, T-2); [m.box(r.choice([(.55, .1, .1), (.12, .22, .5), (.7, .7, .68)]), x+q*.5, x+q*.5+.4, y-.25, y+.25, 1.2, 1.22) for q in range(6)]
    x, y = 8.4, 8.2; m.box((.64, .61, .55), x, x+3, y, y+3.6, 0, 2.5); m.box((.5, .48, .44), x-.1, x+3.1, y-.1, y+3.7, 2.5, 2.6)
def tiles(m, r):
    n = 40; k = 32
    for i in range(n):
        x = i*T/n; w = T/n
        for j in range(k): y = j*T/k; q = r.uniform(.75, 1.15); m.box((.42*q, .155*q, .075*q), x+.04, x+w*.72, y, y+T/k-.03, .0, .1+.04*(j % 2)); 
    m.box((.2, .075, .04), 0, T, 0, T, -.1, .02)
LAYERS = [haussmann, flats, casbah, slab, office, shops, roof, tiles, shed]
cam = bpy.data.objects.new('cam', bpy.data.cameras.new('cam')); cam.data.type = 'ORTHO'; cam.data.ortho_scale = T; S.collection.objects.link(cam); S.camera = cam
def render(path):
    S.render.image_settings.file_format = 'PNG'; S.render.filepath = path; bpy.ops.render.render(write_still=True); im = bpy.data.images.load(path, check_existing=False); a = np.empty(SIZE*SIZE*4, np.float32); im.pixels.foreach_get(a); return a.reshape(SIZE, SIZE, 4)
def grime(seed):
    """Tileable low-contrast staining."""
    g = np.random.default_rng(seed); out = np.zeros((SIZE, SIZE)); amp = 1
    for cells in (4, 8, 16, 32, 64):
        v = g.random((cells, cells)); v = np.pad(v, (0, 1), 'wrap'); t = np.linspace(0, cells, SIZE, endpoint=False); i = t.astype(int); f = t-i; f = f*f*(3-2*f); fy, fx = f[:, None], f[None]
        out += amp*((v[i][:, i]*(1-fx)+v[i][:, i+1]*fx)*(1-fy)+(v[i+1][:, i]*(1-fx)+v[i+1][:, i+1]*fx)*fy); amp *= .62
    return (out-out.mean())/out.std()
strip = []
for n, fn in enumerate(LAYERS):
    for o in list(S.collection.objects):
        if o is not cam: bpy.data.objects.remove(o)
    m = Mesh(); m.flat = fn in (roof, tiles); fn(m, random.Random(11+n)); m.build()
    cam.location = (T/2, T/2, 50) if m.flat else (T/2, -50, T/2); cam.rotation_euler = (0, 0, 0) if m.flat else (math.pi/2, 0, 0)
    rgb = render(os.path.join(OUT, f'_f{n}.png'))[..., :3]
    em = [bpy.data.materials.new('e') for _ in range(2)]
    for v, e in enumerate(em): e.use_nodes = True; t = e.node_tree; t.nodes.clear(); a = t.nodes.new('ShaderNodeEmission'); a.inputs[0].default_value = (v, v, v, 1); t.links.new(a.outputs[0], t.nodes.new('ShaderNodeOutputMaterial').inputs[0])
    for me in {o.data for o in S.collection.objects if o is not cam}: me.materials[0] = em[int(bool(me.materials[0]['glass']))]
    S.cycles.samples = 16; g = render(os.path.join(OUT, f'_g{n}.png'))[..., 0]; S.cycles.samples = 64
    strip.append(np.dstack([np.clip(rgb*(1+.045*grime(n)[..., None]), 0, 1), g])[::-1]); print('LOG', fn.__name__, rgb.mean((0, 1)), flush=True)
a = np.concatenate(strip)[::-1]; im = bpy.data.images.new('strip', SIZE, SIZE*len(strip), alpha=True); im.alpha_mode = 'CHANNEL_PACKED'; im.pixels.foreach_set(a.astype(np.float32).ravel()); im.filepath_raw = os.path.join(OUT, 'facades.png'); im.file_format = 'PNG'; im.save(); print('LOG done')
