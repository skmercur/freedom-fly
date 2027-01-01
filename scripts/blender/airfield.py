"""Home airfield: trim sheet, buildings, tarmac with cut-in markings, AO lightmap, 3 LODs."""
import bpy, sys, os, math, random, numpy as np
from mathutils import Vector, Matrix
PH, OUT = sys.argv[sys.argv.index('--')+1:][:2]
bpy.ops.wm.read_factory_settings(use_empty=True)
S = bpy.context.scene; C = S.collection; log = lambda *a: print('LOG', *a, flush=True)
rng = np.random.default_rng(4)
# ---------------- trim sheet (8 rows x 128 px, tiles along U = 8 m) ----------------
W = 1024; RH = 128
def load(n, w, h):
    im = bpy.data.images.load(os.path.join(PH, n)); im.scale(w, h); a = np.empty(w*h*4, np.float32); im.pixels.foreach_get(a); return a.reshape(h, w, 4)[..., :3]
def noise(h, w, cells, seed):
    r = np.random.default_rng(seed); out = np.zeros((h, w)); amp = 1
    for o in range(4):
        cx = cells*2**o; cy = max(1, cx*h//w); g = r.random((cy+1, cx)); g = np.concatenate([g, g[:, :1]], 1)
        y = np.linspace(0, cy, h, endpoint=False); x = np.linspace(0, cx, w, endpoint=False); yi = y.astype(int); xi = x.astype(int); fy = (y-yi)[:, None]; fx = (x-xi)[None]; fy = fy*fy*(3-2*fy); fx = fx*fx*(3-2*fx)
        out += amp*((g[yi][:, xi]*(1-fx)+g[yi][:, xi+1]*fx)*(1-fy)+(g[yi+1][:, xi]*(1-fx)+g[yi+1][:, xi+1]*fx)*fy); amp *= .5
    return (out-out.min())/(out.max()-out.min())
alb = np.zeros((W, W, 3)); hgt = np.zeros((W, W)); rough = np.full((W, W), .7); metal = np.zeros((W, W))
U = np.arange(W)/W*8; V = np.linspace(0, 1, RH, endpoint=False)
def row(i, a, h, r, m=0): s = slice(i*RH, (i+1)*RH); alb[s] = a; hgt[s] = h; rough[s] = r; metal[s] = m
def corr(period): return np.tile((np.sin(U/period*2*math.pi)*.5+.5)[None], (RH, 1))
def streak(seed): return np.tile(noise(4, W, 64, seed).mean(0)[None], (RH, 1))*(.4+.6*V[::-1][:, None]*0+.6)
n = [noise(RH, W, 8, k) for k in range(12)]
col = lambda *c: np.array(c)[None, None]
g = (.82+.18*n[0])*(1-.22*streak(3)); row(0, col(.80, .81, .79)*g[..., None], corr(.25)*.9, .55+.2*n[1], .0)           # white cladding
g = (.75+.25*n[2])*(1-.2*streak(5)); row(1, col(.20, .33, .40)*g[..., None], corr(.5)*1.2, .5+.25*n[3], .0)               # roof sheet
conc = load('concrete_floor_02_diff.jpg', W, RH); joint = ((U % 4) < .035).astype(float)[None]; row(2, conc*(1-.45*joint[..., None]), -joint*.8+conc.mean(-1)*.5, .9)
plank = (V*8) % 1; pj = (plank < .09)[:, None]; tone = rng.uniform(.72, 1.1, 8)[np.minimum((V*8).astype(int), 7)][:, None]; row(3, col(.40, .25, .15)*(tone*(.7+.45*noise(RH, W, 20, 21)))[..., None]*(1-.6*pj[..., None]), -pj.astype(float)+n[4]*.3, .8)  # boards
wx = U % 2; fr = ((wx < .12) | (wx > 1.88))[None] | ((V < .07) | (V > .93))[:, None] | ((abs(wx-1) < .04)[None] & np.ones((RH, 1), bool)); glass = np.stack([.035+.05*V, .05+.07*V, .065+.09*V], -1)[:, None, :]*(.8+.4*n[5][..., None])
row(4, np.where(fr[..., None], col(.75, .76, .76), glass), fr*1., np.where(fr, .5, .07))                                   # windows
sw = [(.72, .08, .05), (.80, .62, .08), (.86, .86, .84), (.10, .11, .12), (.08, .20, .42), (.42, .43, .43), (.15, .28, .14), (.55, .30, .12)]
row(5, np.repeat(np.array(sw)[None], RH, 0).repeat(W//8, 1)*(.88+.12*n[6][..., None]), 0, .42)                              # paint swatches
pnl = ((U % 1) < .03)[None] | (abs(V-.5) < .02)[:, None]; row(6, col(.58, .60, .60)*(.8+.2*n[7][..., None])*(1-.5*pnl[..., None]), -pnl.astype(float)+corr(.125)*.15, .5)   # hangar door
st = (((U*2+V[:, None]*1) % 1) < .5); row(7, np.where(st[..., None], col(.85, .65, .05), col(.07, .07, .07))*(.8+.2*n[8][..., None]), 0, .6)                     # hazard
dx = (np.roll(hgt, -1, 1)-np.roll(hgt, 1, 1))*1.3; dy = (np.roll(hgt, -1, 0)-np.roll(hgt, 1, 0))*1.3; nz = 1/np.sqrt(dx*dx+dy*dy+1); nrm = np.stack([-dx*nz*.5+.5, -dy*nz*.5+.5, nz*.5+.5], -1)
def save(a, f):
    h, w = a.shape[:2]; o = np.ones((h, w, 4), np.float32); o[..., :3] = np.clip(a, 0, 1); im = bpy.data.images.new(f, w, h); im.colorspace_settings.name = 'Non-Color'; im.pixels.foreach_set(o.ravel()); im.filepath_raw = os.path.join(OUT, f); im.file_format = 'PNG'; im.save()
save(np.power(np.clip(alb, 0, 1), 1/1.15), 'field_albedo.png'); save(nrm, 'field_normal.png'); save(np.stack([np.ones_like(rough), rough, metal], -1), 'field_orm.png')
# ---------------- mesh builder --------------------------------------------------------
class M:
    def __init__(s): s.v, s.f, s.uv, s.col = [], [], [], []
    def quad(s, p, uv, c=(1, 1, 1)): i = len(s.v); s.v += [Vector(q) for q in p]; s.f.append((i, i+1, i+2, i+3)); s.uv += uv; s.col += [c]*4
    def obj(s, name):
        me = bpy.data.meshes.new(name); me.from_pydata(s.v, [], s.f); me.update(); l = me.uv_layers.new(name='UVMap'); l.data.foreach_set('uv', np.array([s.uv[i] for f in s.f for i in f], np.float32).ravel())
        a = me.color_attributes.new('Color', 'FLOAT_COLOR', 'POINT'); a.data.foreach_set('color', np.array([(*c, 1) for c in s.col], np.float32).ravel()); o = bpy.data.objects.new(name, me); C.objects.link(o); return o
def rv(r, t): return (r+.035+.93*t)/8
def wall(m, a, b, z0, z1, r, band=4., u0=0):
    L = (Vector(b)-Vector(a)).length; z = z0
    while z < z1-1e-4:
        h = min(band, z1-z); t = h/band; m.quad([(a[0], a[1], z), (b[0], b[1], z), (b[0], b[1], z+h), (a[0], a[1], z+h)], [(u0, rv(r, 0)), (u0+L/8, rv(r, 0)), (u0+L/8, rv(r, t)), (u0, rv(r, t))]); z += h
def sw_uv(k): u = (k+.5)/8; return [(u, rv(5, .5))]*4
def box(m, x0, x1, y0, y1, z0, z1, r, top=None, band=4., k=None, bottom=False):
    P = [(x0, y0), (x1, y0), (x1, y1), (x0, y1)]
    for i in range(4):
        a, b = P[i], P[(i+1) % 4]
        if k is not None: m.quad([(*a, z0), (*b, z0), (*b, z1), (*a, z1)], sw_uv(k))
        else: wall(m, a, b, z0, z1, r, band)
    t = r if top is None else top
    def cap(z, flip):
        if k is not None: uv = sw_uv(k); p = [(x0, y0, z), (x1, y0, z), (x1, y1, z), (x0, y1, z)]; m.quad(p[::-1] if flip else p, uv); return
        y = y0
        while y < y1-1e-4:
            h = min(4, y1-y); p = [(x0, y, z), (x1, y, z), (x1, y+h, z), (x0, y+h, z)]; uv = [(0, rv(t, 0)), ((x1-x0)/8, rv(t, 0)), ((x1-x0)/8, rv(t, h/4)), (0, rv(t, h/4))]
            m.quad(p[::-1] if flip else p, uv[::-1] if flip else uv); y += h
    cap(z1, False)
    if bottom: cap(z0, True)
def cyl(m, c, r, z0, z1, k, n=10, r1=None, cap=True):
    r1 = r if r1 is None else r1
    for i in range(n):
        a, b = 2*math.pi*i/n, 2*math.pi*(i+1)/n; ca, sa, cb, sb = math.cos(a), math.sin(a), math.cos(b), math.sin(b)
        m.quad([(c[0]+r*ca, c[1]+r*sa, z0), (c[0]+r*cb, c[1]+r*sb, z0), (c[0]+r1*cb, c[1]+r1*sb, z1), (c[0]+r1*ca, c[1]+r1*sa, z1)], sw_uv(k))
        if cap: m.quad([(c[0], c[1], z1), (c[0]+r1*ca, c[1]+r1*sa, z1), (c[0]+r1*cb, c[1]+r1*sb, z1), (c[0], c[1], z1)], sw_uv(k))
def hcyl(m, x0, x1, y, z, r, k, n=12):
    for i in range(n):
        a, b = 2*math.pi*i/n, 2*math.pi*(i+1)/n; m.quad([(x0, y+r*math.cos(a), z+r*math.sin(a)), (x0, y+r*math.cos(b), z+r*math.sin(b)), (x1, y+r*math.cos(b), z+r*math.sin(b)), (x1, y+r*math.cos(a), z+r*math.sin(a))][::-1], sw_uv(k))
        for x, fl in ((x0, 0), (x1, 1)):
            p = [(x, y, z), (x, y+r*math.cos(b), z+r*math.sin(b)), (x, y+r*math.cos(a), z+r*math.sin(a)), (x, y, z)]; m.quad(p[::-1] if fl else p, sw_uv(k))
def hangar(m, x0, x1, y0, y1, hw, rise, lod, door=.55):
    """Arched roof along X; the open door faces -X (the apron)."""
    n = (14, 8, 4)[lod]; yc = (y0+y1)/2; hy = (y1-y0)/2
    wall(m, (x0, y0), (x1, y0), 0, hw, 0); wall(m, (x1, y1), (x0, y1), 0, hw, 0)
    pr = [(yc-hy*math.cos(math.pi*i/n), hw+rise*math.sin(math.pi*i/n)) for i in range(n+1)]
    for i in range(n):
        (ya, za), (yb, zb) = pr[i], pr[i+1]; L = (x1-x0+1)/8; t0, t1 = (i % 2)/2, (i % 2)/2+.5; nrm = [(x0-.5, ya, za), (x1+.5, ya, za), (x1+.5, yb, zb), (x0-.5, yb, zb)]
        m.quad(nrm, [(0, rv(1, t0)), (L, rv(1, t0)), (L, rv(1, t1)), (0, rv(1, t1))]); 
        if lod == 0: m.quad([(p[0], p[1], p[2]-.18) for p in nrm][::-1], sw_uv(5))
        for x, fl in ((x1, 0), (x0, 1)):
            p = [(x, ya, hw), (x, yb, hw), (x, yb, zb), (x, ya, za)]; uv = [(ya/8, rv(0, 0)), (yb/8, rv(0, 0)), (yb/8, rv(0, min(1, (zb-hw)/4))), (ya/8, rv(0, min(1, (za-hw)/4)))]
            m.quad(p[::-1] if fl else p, uv[::-1] if fl else uv)
    wall(m, (x1, y0), (x1, y1), 0, hw, 0)
    dw = hy*2*door; a, b = yc-dw/2, yc+dw/2
    if lod < 2:
        wall(m, (x0, a), (x0, y0), 0, hw, 6); wall(m, (x0, y1), (x0, b), 0, hw, 6)
        # interior shell so the open door reads as depth
        wall(m, (x1-.2, y1-.2), (x1-.2, y0+.2), 0, hw, 0); wall(m, (x1, y0+.2), (x0, y0+.2), 0, hw, 0); wall(m, (x0, y1-.2), (x1, y1-.2), 0, hw, 0); m.quad([(x0, y0, .03), (x1, y0, .03), (x1, y1, .03), (x0, y1, .03)], [(0, rv(2, 0)), (2, rv(2, 0)), (2, rv(2, 1)), (0, rv(2, 1))])
        box(m, x0-.12, x0+.05, a-.3, b+.3, hw-.5, hw, 7, band=.5)
    else: wall(m, (x0, y1), (x0, y0), 0, hw, 6)
def tower(m, x, y, lod):
    box(m, x-3, x+3, y-3, y+3, 0, 11, 0, 2); box(m, x-3.06, x+3.06, y-1, y+1, 2.5, 10, 4, band=2.5) if lod < 2 else None
    box(m, x-4.2, x+4.2, y-4.2, y+4.2, 11, 11.35, 2)
    n = 8; r0, r1 = 3.4, 4.1; P = lambda r, i, z: (x+r*math.cos(math.pi*(2*i+1)/n), y+r*math.sin(math.pi*(2*i+1)/n), z)
    for i in range(n):
        m.quad([P(r0, i, 11.35), P(r0, i+1, 11.35), P(r0, i+1, 12.3), P(r0, i, 12.3)], sw_uv(2)); m.quad([P(r0, i, 12.3), P(r0, i+1, 12.3), P(r1, i+1, 14.6), P(r1, i, 14.6)], [(0, rv(4, 0)), (.25, rv(4, 0)), (.25, rv(4, 1)), (0, rv(4, 1))])
        m.quad([P(4.7, i, 14.6), P(4.7, i+1, 14.6), P(4.5, i+1, 15.1), P(4.5, i, 15.1)], sw_uv(0)); m.quad([(x, y, 15.5), P(4.5, i, 15.1), P(4.5, i+1, 15.1), (x, y, 15.5)], sw_uv(5)); m.quad([P(4.7, i+1, 14.6), P(4.7, i, 14.6), (x, y, 14.6), (x, y, 14.6)], sw_uv(2))
        if lod == 0:
            a, b = Vector(P(4.1, i, 11.35)), Vector(P(4.1, i+1, 11.35)); cyl(m, a, .04, 11.35, 12.4, 2, 4, cap=False)
            for z in (11.9, 12.4): m.quad([a+Vector((0, 0, z-11.38)), b+Vector((0, 0, z-11.38)), b+Vector((0, 0, z-11.32)), a+Vector((0, 0, z-11.32))], sw_uv(2))
    if lod < 2: cyl(m, (x, y), .06, 15.4, 20.5, 2, 5); cyl(m, (x+1.5, y+.6), .04, 15.2, 18, 5, 4); box(m, x-1.2, x+1.2, y-.05, y+.05, 17.8, 18.3, 5, k=0)
def club(m, x0, x1, y0, y1, lod):
    h = 3.6; 
    for a, b in (((x0, y0), (x1, y0)), ((x1, y0), (x1, y1)), ((x1, y1), (x0, y1)), ((x0, y1), (x0, y0))): wall(m, a, b, 0, 1, 3, 1.5); wall(m, a, b, 1, 2.6, 4, 1.6); wall(m, a, b, 2.6, h, 3, 1.5)
    yc = (y0+y1)/2; o = 1.1; top = h+2.1
    for s in (1, -1):
        ye = yc+s*((y1-y0)/2+o); p = [(x0-o, ye, h-.2), (x1+o, ye, h-.2), (x1+o, yc, top), (x0-o, yc, top)]; L = (x1-x0+2*o)/8; uv = [(0, rv(1, 0)), (L, rv(1, 0)), (L, rv(1, 1)), (0, rv(1, 1))]
        if s > 0: p, uv = p[::-1], uv[::-1]
        m.quad(p, uv); m.quad([(q[0], q[1], q[2]-.16) for q in p][::-1], sw_uv(7))
    for x, fl in ((x0, 1), (x1, 0)): p = [(x, y0, h), (x, y1, h), (x, yc, top), (x, yc, top)]; m.quad(p[::-1] if fl else p, [(0, rv(3, 0)), (1, rv(3, 0)), (.5, rv(3, .6)), (.5, rv(3, .6))][::-1 if fl else 1])
    if lod < 2:
        box(m, x0-4, x0, y0, y1, 0, .18, 3, 3, band=.5)
        for y in np.linspace(y0+.3, y1-.3, 5): box(m, x0-3.9, x0-3.72, y-.09, y+.09, .18, 2.9, 5, k=7)
        m.quad([(x0-4.3, y0-.4, 2.9), (x0, y0-.4, 3.4), (x0, y1+.4, 3.4), (x0-4.3, y1+.4, 2.9)], [(0, rv(1, 0)), (0, rv(1, 1)), (1, rv(1, 1)), (1, rv(1, 0))]); m.quad([(x0-4.3, y0-.4, 2.85), (x0-4.3, y1+.4, 2.85), (x0, y1+.4, 3.35), (x0, y0-.4, 3.35)], sw_uv(7))
def car(m, x, y, ang, k, truck=False):
    i0 = len(m.v)
    if truck: box(m, -3, .9, -1.1, 1.1, .9, 1.0, 5, k=3); hcyl(m, -2.9, .8, 0, 1.95, .95, 2); box(m, 1.1, 2.9, -1.05, 1.05, .55, 2.5, 5, k=k); box(m, 1.6, 2.94, -.95, .95, 1.6, 2.3, 5, k=3); wh = (-2.2, -1.2, 2.1)
    else: box(m, -2.1, 2.1, -.88, .88, .35, .95, 5, k=k); box(m, -1.5, .9, -.78, .78, .95, 1.45, 5, k=3); box(m, -1.4, .7, -.74, .74, 1.45, 1.5, 5, k=k); wh = (-1.35, 1.35)
    for w in wh:
        for s in (-1, 1):
            for j in range(8): a, b = 2*math.pi*j/8, 2*math.pi*(j+1)/8; R_ = .48 if truck else .33; yy = s*(1.06 if truck else .9); p = [(w, yy, R_), (w+R_*math.cos(a), yy, R_+R_*math.sin(a)), (w+R_*math.cos(b), yy, R_+R_*math.sin(b)), (w, yy, R_)]; m.quad(p if s < 0 else p[::-1], sw_uv(3))
    T = Matrix.Translation((x, y, 0)) @ Matrix.Rotation(ang, 4, 'Z')
    for i in range(i0, len(m.v)): m.v[i] = T @ m.v[i]
def buildings(lod):
    m = M()
    hangar(m, 74, 96, 26, 52, 5.5, 3.6, lod); hangar(m, 74, 96, -2, 20, 5.0, 3.2, lod, .6); hangar(m, 78, 94, -22, -8, 4, 2.4, lod, .5)
    club(m, 76, 88, -52, -34, lod); tower(m, 80, -66, lod)
    if lod < 2:
        box(m, 62, 70, 64, 72, 0, .35, 2); hcyl(m, 62.8, 69.2, 66.3, 1.75, 1.15, 2); hcyl(m, 62.8, 69.2, 69.7, 1.75, 1.15, 2); box(m, 60.6, 61.2, 67, 68, 0, 1.7, 5, k=0)
        car(m, 72, -58, .1, 4); car(m, 72.5, -62, .05, 0); car(m, 73, -74, 1.5, 2); car(m, 58, 60, 1.57, 1, True)
        # windsock
        cyl(m, (-26, 40), .09, 0, 6.5, 2, 6); 
        for j in range(5): a, b = .48-.06*j, .48-.06*(j+1); x = -26-.25-.62*j; hc = 6.3-.09*j
        for j in range(5):
            r = .46-.055*j; hcyl(m, -26.9-.62*j, -26.28-.62*j, 40, 6.25-.07*j*j*.5, r, 0 if j % 2 == 0 else 2, 8)
        R_ = random.Random(2)
        for j in range(9): x, y = 72+R_.uniform(-1.2, 1.2), 22.8+R_.uniform(-1, 1); s = R_.uniform(.35, .6); box(m, x-s, x+s, y-s, y+s, 0, s*1.7, 3, 3, band=1.5)
    if lod == 0:
        for y in np.arange(-280, 281, 40):               # runway edge lights
            for x in (-13.2, 13.2): cyl(m, (x, y), .09, 0, .32, 1, 6); cyl(m, (x, y), .12, .32, .5, 2, 6, .07)
        for j in range(4): box(m, -24+j*2.6, -22.6+j*2.6, 199, 200, .3, .85, 5, k=2); box(m, -23.9+j*2.6, -22.7+j*2.6, 200, 200.05, .4, .75, 5, k=0)
        for y in np.arange(-86, 80, 4.): cyl(m, (102, y), .07, 0, 1.25, 7, 5)
        for z in (.55, 1.05): box(m, 101.96, 102.04, -86, 78, z, z+.1, 5, k=7)
        for y in (-28, 24, 58): cyl(m, (72.6, y), .09, 0, 7.5, 5, 6, .05); box(m, 71.2, 72.6, y-.12, y+.12, 7.4, 7.55, 5, k=5)
    return m
# ---------------- tarmac : rectangles cut so paint is coplanar, colour = (paint, yellow, concrete) -----------
def tarmac(lod):
    L, Hw = 280, 12; paint = []   # (x0,x1,y0,y1,yellow)
    for s in (-1, 1):
        for k in range(4):
            for q in (-1, 1): a = 1.4+k*2.5; paint.append((min(q*a, q*(a+1.5)), max(q*a, q*(a+1.5)), *sorted((s*272, s*252)), 0))
        for q in (-1, 1): paint.append((min(q*3, q*6), max(q*3, q*6), *sorted((s*190, s*166)), 0))
    y = -225.
    while y < 225: paint.append((-.35, .35, y, y+22, 0)); y += 42.8
    for q in (-1, 1): paint.append((q*11.3-.3, q*11.3+.3, -276, 276, 0))
    lead = [(13, 52, 29.8, 30.2, 1), (13, 52, -30.2, -29.8, 1), (43.8, 44.2, -56, 62, 1)] if lod < 2 else []
    m = M()
    def fill(x0, x1, y0, y1, marks, conc, step):
        ms = [q for q in marks if q[0] < x1 and q[1] > x0 and q[2] < y1 and q[3] > y0]; X = {x0, x1}; Y = {y0, y1}
        for q in ms: X |= {max(x0, q[0]), min(x1, q[1])}; Y |= {max(y0, q[2]), min(y1, q[3])}
        def sub(s): 
            s = sorted(s); o = [s[0]]
            for a, b in zip(s, s[1:]): n = max(1, math.ceil((b-a)/step)); o += [a+(b-a)*i/n for i in range(1, n+1)]
            return o
        X, Y = sub(X), sub(Y)
        for a, b in zip(X, X[1:]):
            for c, d in zip(Y, Y[1:]):
                cx, cy = (a+b)/2, (c+d)/2; hit = next((q for q in ms if q[0] < cx < q[1] and q[2] < cy < q[3]), None)
                m.quad([(a, c, .05), (b, c, .05), (b, d, .05), (a, d, .05)], [(0, 0)]*4, (1 if hit else 0, hit[4] if hit else 0, conc))
    st = (6, 24, 60)[lod]
    fill(-Hw, Hw, -L, L, paint if lod < 2 else [], 0, st*4); fill(Hw, 32, 24, 36, lead, 0, st); fill(Hw, 32, -36, -24, lead, 0, st); fill(32, 74, -58, 64, lead, 1, st/1.5); fill(68, 76, -80, -58, [], 0, st)
    # sloped shoulder skirt hides the slab edge
    for a, b in (((-Hw, -L), (-Hw, L)), ((Hw, L), (Hw, -L)), ((-Hw, L), (Hw, L)), ((Hw, -L), (-Hw, -L))):
        d = Vector((b[1]-a[1], a[0]-b[0], 0)).normalized()*-.8; m.quad([(*a, .05), (*b, .05), (b[0]+d.x, b[1]+d.y, -.25), (a[0]+d.x, a[1]+d.y, -.25)], [(0, 0)]*4, (0, 0, 0))
    return m
objs = []
for lod in range(3): 
    b = buildings(lod).obj(f'BLD{lod}'); t = tarmac(lod).obj(f'TAR{lod}'); objs.append((b, t)); log('LOD', lod, 'tris', sum(len(f.vertices)-2 for o in (b, t) for f in o.data.polygons))
# orient buildings' tarmac normals up
for b, t in objs:
    for f in t.data.polygons:
        if f.normal.z < 0: f.flip()
# ---------------- AO: Cycles lightmap-quality sampling to vertices -----------------------------------
S.render.engine = 'CYCLES'; p = bpy.context.preferences.addons['cycles'].preferences; p.compute_device_type = 'CUDA'; p.refresh_devices()
for d in p.devices: d.use = d.type == 'CUDA'
S.cycles.device = 'GPU'; S.cycles.samples = 128; S.world = bpy.data.worlds.new('w'); S.world.light_settings.distance = 9
mt = bpy.data.materials.new('m'); mt.use_nodes = True
bpy.ops.mesh.primitive_plane_add(size=700, location=(0, 0, -.02)); ground = bpy.context.object
def ao_of(o):
    a = o.data.color_attributes.new('AO', 'FLOAT_COLOR', 'POINT'); o.data.color_attributes.active_color = a; o.data.materials.append(mt)
    for x in bpy.context.selected_objects: x.select_set(False)
    o.select_set(True); bpy.context.view_layer.objects.active = o; bpy.ops.object.bake(type='AO', target='VERTEX_COLORS'); n = len(o.data.vertices); c = np.empty(n*4, np.float32); o.data.color_attributes['AO'].data.foreach_get('color', c); o.data.color_attributes.remove(o.data.color_attributes['AO']); return c.reshape(n, 4)[:, 0]
for lod, (b, t) in enumerate(objs):
    for x in C.objects: x.hide_render = x not in (b, t, ground)
    for o in (b, t):
        v = ao_of(o); v = np.clip(.22+.78*v, 0, 1); at = o.data.color_attributes['Color']; n = len(v); c = np.empty(n*4, np.float32); at.data.foreach_get('color', c); c = c.reshape(n, 4)
        if o is b: c[:, 0] = c[:, 1] = c[:, 2] = v
        else: c[:, 2] = np.clip(c[:, 2]*.5, 0, .5)+v*.49        # blue packs concrete (0/0.5) + AO (0..0.49)
        at.data.foreach_set('color', c.ravel()); o.data.color_attributes.active_color = at; log(o.name, 'ao', round(float(v.mean()), 2))
out = []
for lod, (b, t) in enumerate(objs):
    e = bpy.data.objects.new(f'SM_Airfield_LOD{lod}', None); C.objects.link(e); b.name = f'Buildings_LOD{lod}'; t.name = f'Tarmac_LOD{lod}'
    for o in (b, t): o.parent = e; o.data.materials.clear(); out.append(o)
    out.append(e)
for x in bpy.context.selected_objects: x.select_set(False)
for o in out: o.hide_render = False; o.select_set(True)
bpy.ops.export_scene.gltf(filepath=os.path.join(OUT, 'airfield.glb'), use_selection=True, export_format='GLB', export_yup=True, export_vertex_color='ACTIVE', export_active_vertex_color_when_no_material=True)
log('DONE')
