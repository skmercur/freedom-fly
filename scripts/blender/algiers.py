"""Landmarks of Algiers, plus the ships, cranes and palms of its seafront.

blender -b --factory-startup -P scripts/blender/algiers.py -- <out.glb>
Each object stands on its own origin, north along +Y, sizes in metres, colour and
baked occlusion in the vertex colours. lib/constants.ts places them.
"""
import bpy, sys, math, numpy as np
from mathutils import Matrix, Vector
OUT = sys.argv[sys.argv.index('--')+1]
bpy.ops.wm.read_factory_settings(use_empty=True)
S = bpy.context.scene; C = S.collection; pi = math.pi
STONE = (.66, .60, .49); WHITE = (.76, .74, .68); CONC = (.50, .49, .46); GLASS = (.045, .07, .085); DARK = (.06, .06, .06); PAVE = (.46, .44, .40); GOLD = (.55, .38, .1); TILE = (.06, .22, .33)
mats = {}
for n, rough in (('M_Algiers_Stone', .8), ('M_Algiers_Glass', .12)):
    m = bpy.data.materials.new(n); m.use_nodes = True; b = next(x for x in m.node_tree.nodes if x.type == 'BSDF_PRINCIPLED'); a = m.node_tree.nodes.new('ShaderNodeVertexColor'); a.layer_name = 'Color'; m.node_tree.links.new(a.outputs[0], b.inputs['Base Color']); b.inputs['Roughness'].default_value = rough; mats[n] = m
class M:
    def __init__(s): s.v, s.f, s.c, s.T = [], [], [], Matrix()
    def face(s, p, c): i = len(s.v); s.v += [s.T @ Vector(q) for q in p]; s.f.append(tuple(range(i, i+len(p)))); s.c.append(c)
    def box(s, x0, x1, y0, y1, z0, z1, c, bottom=False, t=1.):
        """t < 1 tapers the top."""
        cx, cy = (x0+x1)/2, (y0+y1)/2; q = lambda x, y, k: (cx+(x-cx)*k, cy+(y-cy)*k); B = [(x0, y0), (x1, y0), (x1, y1), (x0, y1)]
        for i in range(4): a, b = B[i], B[(i+1) % 4]; s.face([(*a, z0), (*b, z0), (*q(*b, t), z1), (*q(*a, t), z1)], c)
        s.face([(*q(*a, t), z1) for a in B], c)
        if bottom: s.face([(*a, z0) for a in B[::-1]], c)
    def ring(s, pts, c, n=24, x=0, y=0, a0=0, a1=2*pi):
        """Surface of revolution through (radius, height) points, going up."""
        for (r0, z0), (r1, z1) in zip(pts, pts[1:]):
            for i in range(n):
                a, b = a0+(a1-a0)*i/n, a0+(a1-a0)*(i+1)/n; P = lambda r, t, z: (x+r*math.cos(t), y+r*math.sin(t), z)
                p = [P(r0, a, z0), P(r0, b, z0), P(r1, b, z1), P(r1, a, z1)]
                if r1 < 1e-4: p = p[:3]
                if r0 < 1e-4: p = [p[0], p[2], p[3]]
                s.face(p, c)
    def dome(s, r, z, c, h=1., n=24, x=0, y=0, k=8): s.ring([(r*math.cos(i/k*pi/2), z+r*h*math.sin(i/k*pi/2)) for i in range(k+1)], c, n, x, y)
    def arch(s, w, h, c, x=0, z=0, y=0, d=.3, n=10, frame=None):
        """Dark arched opening on the plane y, facing -Y."""
        r = w/2; pts = [(x-r, z), (x+r, z)]+[(x+r*math.cos(pi*i/n), z+h-r+r*math.sin(pi*i/n)) for i in range(n+1)]
        s.face([(p, y-.02, q) for p, q in pts], c)
        if frame:
            for i in range(n): a, b = pi*i/n, pi*(i+1)/n; R = r*1.18; s.face([(x+r*math.cos(a), y-d, z+h-r+r*math.sin(a)), (x+R*math.cos(a), y-d, z+h-r+R*math.sin(a)), (x+R*math.cos(b), y-d, z+h-r+R*math.sin(b)), (x+r*math.cos(b), y-d, z+h-r+r*math.sin(b))], frame)
    def obj(s, name, ao=40., subdiv=0):
        me = bpy.data.meshes.new(name); me.from_pydata([tuple(v) for v in s.v], [], s.f); me.materials.append(mats['M_Algiers_Stone']); me.materials.append(mats['M_Algiers_Glass'])
        for p, c in zip(me.polygons, s.c): p.material_index = int(c in (GLASS,))
        a = me.color_attributes.new('Color', 'FLOAT_COLOR', 'CORNER'); a.data.foreach_set('color', np.array([(*c, 1) for f, c in zip(s.f, s.c) for _ in f], np.float32).ravel())
        me.update(); o = bpy.data.objects.new(name, me); C.objects.link(o); occlude(o, ao); print('LOG', name, len(me.polygons), [round(v) for v in o.dimensions], flush=True); return o
def occlude(o, reach):
    """Ray-traced occlusion per corner, multiplied into the colour."""
    from mathutils.bvhtree import BVHTree
    me = o.data; t = BVHTree.FromPolygons([v.co for v in me.vertices], [tuple(p.vertices) for p in me.polygons]); r = np.random.default_rng(1); D = [Vector(d) for d in (lambda q: q/np.linalg.norm(q, axis=1)[:, None])(r.normal(size=(40, 3)))]; lay = me.color_attributes['Color'].data
    for p in me.polygons:
        for li in p.loop_indices:
            co = me.vertices[me.loops[li].vertex_index].co; co = co+(p.center-co)*.06+p.normal*.06; hit = n = 0
            for d in D:
                d = d if d.dot(p.normal) > 0 else -d; n += 1
                if d.z < -.02: hit += .55; continue
                if t.ray_cast(co, d, reach)[0] is not None: hit += 1
            k = 1-.72*hit/n; c = lay[li].color; lay[li].color = (c[0]*k, c[1]*k, c[2]*k, 1)
# ------------------------------------------------------------------ Maqam Echahid
def maqam():
    m = M(); m.ring([(54, 0), (54, .7), (0, .7)], PAVE, 48); m.ring([(40, .7), (39, 1.6), (0, 1.6)], CONC, 48); N = 26; H = 92
    for k in range(3):
        m.T = Matrix.Rotation(pi/2+2*pi*k/3, 4, 'Z'); rows = []
        for i in range(N+1):
            t = i/N; z = H*t; ro = 3.4+33*(1-t)**3.4+1.3*max(0, t-.75)*4*max(0, t-.75); ri = .25+27*max(0, 1-z/45)**2.1; w = 5.2*(1-t)**.55*(.55+.9*t)+1.1
            rows.append([(ri, -w*.42, z), (ro-1.1, -w, z), (ro, -w*.35, z), (ro-.7, 0, z), (ro, w*.35, z), (ro-1.1, w, z), (ri, w*.42, z)])
        for a, b in zip(rows, rows[1:]):
            for i in range(7): j = (i+1) % 7; m.face([a[i], a[j], b[j], b[i]], CONC)
        m.face(rows[-1], CONC)
        # soldier at the foot of each leaf
        m.box(37.2, 40.2, -1.4, 1.4, .7, 3, DARK); m.box(38, 39.3, -.7, .7, 3, 7.4, (.12, .1, .08), t=.75); m.ring([(.01, 7.4), (.45, 7.7), (.45, 8.1), (.01, 8.5)], (.12, .1, .08), 8, 38.65)
    m.T = Matrix()
    # viewing deck, lantern and dome between the leaves
    m.ring([(0, 20), (9.5, 20), (11.5, 22.5), (11.5, 24), (0, 24)], CONC, 36)
    m.ring([(4.6, 24), (4.6, 32.5)], GLASS, 24)
    for i in range(12): a = 2*pi*i/12; m.ring([(.28, 24), (.28, 32.5)], WHITE, 6, 4.9*math.cos(a), 4.9*math.sin(a))
    m.ring([(5.6, 32.5), (5.6, 33.4), (4.4, 33.6)], WHITE, 24); m.dome(4.4, 33.6, TILE, 1.15)
    return m.obj('SM_Algiers_Maqam', 60)
# ------------------------------------------------------------------ Djamaa el Djazair
def lattice(m, x0, x1, z0, z1, y, nx, nz, c, d=.5, w=.34):
    for i in range(nx+1): x = x0+(x1-x0)*i/nx; m.box(x-w/2, x+w/2, y-d, y, z0, z1, c)
    for j in range(nz+1): z = z0+(z1-z0)*j/nz; m.box(x0, x1, y-d*.8, y, z-w/2, z+w/2, c, True)
def mosque():
    m = M(); R0 = Matrix.Rotation(math.radians(-15), 4, 'Z'); m.T = R0
    # origin: foot of the minaret
    m.box(-60, 310, -95, 95, -6, 1.2, PAVE); m.box(-26, 26, -26, 26, 1.2, 9, STONE)
    h = 13.2; top = 265; secs = [(11, 55), (59, 103), (107, 151), (155, 199), (203, 226)]
    for sx in (-1, 1):
        for sy in (-1, 1): a, b = sorted((sx*h, sx*(h-5))); c, d = sorted((sy*h, sy*(h-5))); m.box(a, b, c, d, 9, 228, STONE)
    m.box(-h+1.4, h-1.4, -h+1.4, h-1.4, 9, 228, (.20, .19, .17))
    for z0, z1 in secs: m.box(-h+.5, h-.5, -h+.5, h-.5, z0-4, z0, STONE); 
    m.box(-h-.6, h+.6, -h-.6, h+.6, 226, 230, STONE); m.box(-h+1.5, h-1.5, -h+1.5, h-1.5, 230, 258, GLASS)
    for k in range(4):
        m.T = R0 @ Matrix.Rotation(k*pi/2, 4, 'Z')
        for z0, z1 in secs:
            n = max(3, round((z1-z0)/5.5)); lattice(m, -h+5, h-5, z0, z1, -h+1.4, 6, n*2, STONE)
            for q in (-2.7, 2.7): m.arch(3.6, 9, GLASS, q, z1-11, -h+.8, .5, 8, STONE)
        for q in np.linspace(-h+1.5, h-1.5, 8): m.box(q-.22, q+.22, -h+1, -h+1.5, 230, 258, WHITE)
        for z in (239, 248.5): m.box(-h+1.5, h-1.5, -h+1.1, -h+1.5, z-.25, z+.25, WHITE, True)
    m.T = R0; m.box(-h+1, h-1, -h+1, h-1, 258, 259.4, STONE); m.box(-5, 5, -5, 5, 259.4, 262.5, STONE); m.ring([(.9, 262.5), (.25, 268), (.9, 269), (.01, 271)], GOLD, 8)
    # courtyard with its colonnades
    for y in (-74, 74):
        m.box(34, 128, y-8, y+8, 10.5, 12, WHITE, True); m.box(34, 128, y-7.5 if y < 0 else y+6.9, y-6.9 if y < 0 else y+7.5, 1.2, 10.5, STONE)
        for x in np.linspace(37, 125, 12):
            for dy in (-5, 5): m.ring([(.75, 1.2), (.55, 7.5), (2.4, 10.5)], WHITE, 8, x, y+dy)
    m.box(60, 102, -21, 21, 1.2, 1.7, (.3, .42, .45)); m.ring([(7, 1.7), (7, 2.5), (6.4, 2.5), (6.4, 2), (0, 2)], WHITE, 24, 81, 0)
    # prayer hall: two tiers, drum and dome
    X = 205; a = 73
    m.box(X-a, X+a, -a, a, 1.2, 23, WHITE); m.box(X-a-1, X+a+1, -a-1, a+1, 21.5, 24.5, STONE, True); m.box(X-52, X+52, -52, 52, 24.5, 36, WHITE); m.box(X-53, X+53, -53, 53, 35, 37, STONE, True)
    for k in range(4):
        m.T = R0 @ Matrix.Translation((X, 0, 0)) @ Matrix.Rotation(k*pi/2, 4, 'Z')
        for q in np.linspace(-62, 62, 11): m.arch(7.2, 16, GLASS, q, 2.5, -a-.05, .7, 8, STONE)
        for q in np.linspace(-44, 44, 12): m.arch(4.4, 7.5, GLASS, q, 26, -52.05, .5, 8, STONE)
        for q in np.linspace(-67.5, 67.5, 12): m.box(q-.9, q+.9, -a-1.2, -a, 1.2, 21.5, STONE)
    m.T = R0
    m.ring([(29, 37), (29, 47), (30.5, 47.5), (30.5, 49), (27, 49)], WHITE, 32, X)
    for i in range(32): t = 2*pi*(i+.5)/32; m.T = R0 @ Matrix.Translation((X, 0, 0)) @ Matrix.Rotation(t, 4, 'Z'); m.arch(3, 7.4, GLASS, 0, 38.4, -28.95, .4, 6, STONE)
    m.T = R0; m.dome(26.5, 49, (.62, .60, .54), .86, 48, X, 0, 14)
    for i in range(24): t = 2*pi*i/24; m.T = R0 @ Matrix.Translation((X, 0, 49)) @ Matrix.Rotation(t, 4, 'Z'); [m.face([(26.8*math.cos(p), -.25, 26.8*.86*math.sin(p)), (26.8*math.cos(p), .25, 26.8*.86*math.sin(p)), (26.8*math.cos(q), .25, 26.8*.86*math.sin(q)), (26.8*math.cos(q), -.25, 26.8*.86*math.sin(q))], GOLD) for p, q in zip(np.linspace(0, 1.4, 8), np.linspace(.2, 1.55, 8))]
    m.T = R0; m.ring([(.8, 71.6), (.3, 75), (.9, 76), (.01, 78)], GOLD, 8, X)
    return m.obj('SM_Algiers_Mosque', 70)
# ------------------------------------------------------------------ Notre-Dame d'Afrique
def basilica():
    O = (.58, .47, .32); m = M(); m.T = Matrix.Rotation(math.radians(38), 4, 'Z'); m.box(-34, 34, -24, 24, -5, .6, PAVE); m.box(-22, 20, -8.5, 8.5, .6, 15, O); m.box(-12, 12, -14, 14, .6, 11, O)
    for s in (-1, 1): m.face([(-22, s*9, 15), (20, s*9, 15), (20, 0, 18.5), (-22, 0, 18.5)][::s], (.42, .2, .12))
    for x in (-22, 20): m.face([(x, -9, 15), (x, 9, 15), (x, 0, 18.5)][::1 if x > 0 else -1], O)
    for x, y in ((12, 0), (0, 14), (0, -14)): m.ring([(7, .6), (7, 10)], O, 16, x+(8 if x else 0), y); m.dome(7, 10, (.55, .56, .55), .8, 16, x+(8 if x else 0), y, 6)
    m.ring([(9.6, 15), (9.6, 25), (10.4, 25.4), (10.4, 26.2), (9, 26.2)], O, 24); m.dome(9, 26.2, (.56, .58, .58), 1.25, 24, 0, 0, 10); m.ring([(1.6, 37.2), (1.5, 40.5), (2, 41), (.01, 43.5)], O, 10); m.box(-.15, .15, -.15, .15, 43, 47.5, GOLD); m.box(-.15, .15, -1.1, 1.1, 45.5, 45.9, GOLD)
    T = m.T.copy()
    for i in range(12): m.T = T @ Matrix.Rotation(2*pi*(i+.5)/12, 4, 'Z'); m.arch(2.1, 6, GLASS, 0, 17.5, -9.5, .3, 8, TILE); m.box(-.25, .25, -10.2, -9.4, 24, 25.4, TILE)
    for x in (-13, 13):
        for y in (-9, 9): m.T = T; m.box(x-2, x+2, y-2, y+2, .6, 19, O); m.ring([(1.9, 19), (1.9, 23), (2.3, 23.3), (1.8, 23.5)], O, 10, x, y); m.dome(1.8, 23.5, (.56, .58, .58), 1.2, 10, x, y, 5)
    for s in (0, pi):
        m.T = T @ Matrix.Rotation(s, 4, 'Z')
        for x in (-18, -8, 8, 17): m.arch(2.4, 7.5, GLASS, x, 4.5, -8.55, .3, 8, TILE)
        m.box(-22, 20, -8.8, -8.5, 13.2, 14.2, TILE)
    m.T = T @ Matrix.Translation((-22, 0, 0)) @ Matrix.Rotation(-pi/2, 4, 'Z')
    for x in (-5, 0, 5): m.arch(3.2, 7 if x else 8.5, GLASS, x, 1.2, -.1, .4, 8, TILE)
    m.T = T; [m.box(-22-3-i*.7, -21, -7-i*.5, 7+i*.5, 0, .6-i*.12, PAVE) for i in range(4)]
    return m.obj('SM_Algiers_Basilica', 25)
# ------------------------------------------------------------------ Grande Poste
def poste():
    m = M(); m.T = Matrix.Translation((-19, 32, 0)) @ Matrix.Rotation(math.atan2(-23, 42), 4, 'Z'); W = 24  # front along X, facing -Y
    m.box(-W-6, W+6, -12, 46, -3, .5, PAVE); m.box(-W, W, 0, 42, .5, 17, WHITE); m.box(-W-.6, W+.6, -.6, 42.6, 16.4, 17.6, WHITE, True); m.box(-17, 17, 4, 34, 17, 21.5, WHITE); m.ring([(11, 21.5), (11, 23.5)], WHITE, 8, 0, 19); m.dome(10.5, 23.5, (.66, .66, .62), .6, 16, 0, 19)
    m.box(-11, 11, -3, 0, .5, 18.5, WHITE)
    for x in (-6.6, 0, 6.6): m.arch(4.8, 13.2, GLASS, x, 2.4, -3.02, .35, 10, (.6, .52, .36))
    for s in (-1, 1):
        x = s*17.5; m.box(x-5, x+5, -2, 8, .5, 21, WHITE); m.box(x-5.6, x+5.6, -2.6, 8.6, 20.2, 21.4, (.6, .52, .36), True); m.ring([(4, 21.4), (4, 25), (4.6, 25.4), (4.1, 25.7)], WHITE, 8, x, 3); m.dome(4.1, 25.7, WHITE, 1.1, 12, x, 3, 6); m.ring([(.3, 30), (.1, 32.5), (.01, 33)], GOLD, 6, x, 3)
        m.arch(3.4, 7, GLASS, x, 2, -2.02, .3, 8, (.6, .52, .36)); [m.arch(1.3, 4, GLASS, x+q, 12, -2.02, .2, 6, WHITE) for q in (-2.4, 0, 2.4)]
    T = m.T.copy()
    for k, L in ((1, 42), (3, 42)):
        m.T = T @ Matrix.Translation((0, 21, 0)) @ Matrix.Rotation(k*pi/2, 4, 'Z')
        for q in np.linspace(-16, 16, 7): [m.arch(2.3, h, GLASS, q, z, -W-.03, .2, 8, WHITE) for z, h in ((2, 5), (9.3, 4.5))]
    m.T = T; [m.box(-13-i*.5, 13+i*.5, -6-i*.6, -3, .5-i*.2, 2.3-i*.45, PAVE) for i in range(4)]
    return m.obj('SM_Algiers_Poste', 20)
# ------------------------------------------------------------------ Ketchaoua mosque
def ketchaoua():
    m = M(); m.T = Matrix.Translation((27, -9, 0)) @ Matrix.Rotation(math.radians(-10), 4, 'Z'); m.box(-34, 34, -18, 18, -4, 1, PAVE); m.box(-24, 26, -11, 11, 1, 13, WHITE); m.box(-22, 24, -6, 6, 13, 17, WHITE); m.ring([(6, 17), (6, 20)], WHITE, 8, 12); m.dome(6, 20, WHITE, .9, 16, 12)
    for x in (-14, -4): m.dome(3, 17, WHITE, .8, 12, x)
    T = m.T.copy()
    for s in (-1, 1):
        m.T = T; y = s*9.5; m.box(-29, -23, y-3, y+3, 1, 26, WHITE); m.box(-29.5, -22.5, y-3.5, y+3.5, 25.4, 26.4, STONE, True); m.ring([(2.2, 26.4), (2.2, 31), (2.7, 31.3), (2.2, 31.6)], WHITE, 8, -26, y); m.dome(2.2, 31.6, TILE, 1.2, 10, -26, y, 5); m.ring([(.2, 34), (.05, 36.5)], GOLD, 5, -26, y)
    m.T = T @ Matrix.Translation((-24, 0, 0)) @ Matrix.Rotation(-pi/2, 4, 'Z'); [m.arch(3.4, 8.5, GLASS, x, 2, -.05, .4, 8, TILE) for x in (-4.3, 0, 4.3)]; [m.arch(1.5, h, GLASS, x, z, 5-.05-.02-5.0-.0, .2, 6, TILE) for x in (-9.5, 9.5) for z, h in ((6, 4), (13, 4), (19, 4))]
    for k in (0, 2): m.T = T @ Matrix.Rotation(k*pi/2, 4, 'Z'); [m.arch(1.9, 5.5, GLASS, x, 4, -11.03, .2, 6, STONE) for x in np.linspace(-20, 20, 8)]
    m.T = T; [m.box(-31-i*.8, -29, -9, 9, -4, .8-i*.4, PAVE) for i in range(10)]
    return m.obj('SM_Algiers_Ketchaoua', 20)
def aurassi():
    m = M(); m.T = Matrix.Rotation(math.atan2(-45, 76), 4, 'Z'); m.box(-62, 62, -10, 10, 0, 50, (.64, .60, .52)); m.box(-63, 63, -11, 11, 50, 52, (.6, .56, .48), True); m.box(-14, 14, -6, 6, 52, 56, (.6, .56, .48)); T = m.T.copy()
    for k in (0, 2):
        m.T = T @ Matrix.Rotation(k*pi/2, 4, 'Z')
        for j in range(14): z = 3+j*3.35; m.box(-61, 61, -10.05, -9.9, z, z+2.1, GLASS); m.box(-62, 62, -11.4, -10, z-.9, z-.1, (.66, .62, .54), True)
        for i in range(32): x = -62+i*4; m.box(x-.12, x+.12, -11.4, -10, 2, 50, (.64, .60, .52))
    return m.obj('SM_Algiers_Aurassi', 15)
# ------------------------------------------------------------------ Seafront
def hull(m, L, W, z, c, red=(.22, .05, .04)):
    """Ship hull along +Y, waterline at 0."""
    n = 14; rows = []
    for i in range(n+1):
        t = i/n; w = W/2*min(1, (1-t)/.22)**.55*min(1, .72+t*3) if t < 1 else .05; rise = 2.4*max(0, t-.8)*5
        rows.append([(w*.72, -L/2+L*t*.985, -2), (w*.96, -L/2+L*t*.99, 1.2), (w, -L/2+L*t, z+rise)])
    for a, b in zip(rows, rows[1:]):
        for s in (1, -1):
            for j in range(2): p = [(s*a[j][0], *a[j][1:]), (s*b[j][0], *b[j][1:]), (s*b[j+1][0], *b[j+1][1:]), (s*a[j+1][0], *a[j+1][1:])]; m.face(p[::s], red if j == 0 else c)
        m.face([(-a[2][0], *a[2][1:]), (a[2][0], *a[2][1:]), (b[2][0], *b[2][1:]), (-b[2][0], *b[2][1:])], (.2, .12, .09))
    a = rows[0]; m.face([(-a[2][0], *a[2][1:]), (-a[0][0], *a[0][1:]), (a[0][0], *a[0][1:]), (a[2][0], *a[2][1:])], c)
def container_ship():
    m = M(); hull(m, 190, 29, 9, (.05, .09, .16)); r = np.random.default_rng(3); cols = [(.35, .07, .05), (.06, .16, .3), (.45, .2, .05), (.1, .25, .15), (.42, .42, .4), (.3, .05, .12)]
    for y in np.arange(-52, 72, 13.2):
        for i in range(9):
            for k in range(r.integers(1, 6)): m.box(-11.7+i*2.6, -9.3+i*2.6, y, y+12.2, 9+k*2.6, 11.5+k*2.6, cols[r.integers(6)])
    m.box(-13, 13, -84, -70, 9, 31, WHITE); m.box(-15, 15, -82, -74, 31, 34, WHITE); m.box(-14.5, 14.5, -73.9, -73.8, 31.8, 33.2, GLASS); [m.box(-12.9, 12.9, -69.9, -69.8, 12+j*3, 13.2+j*3, GLASS) for j in range(6)]; m.box(-3, 3, -90, -84, 9, 38, (.35, .07, .05)); return m.obj('SM_Ship_Container', 20)
def ferry():
    m = M(); hull(m, 145, 24, 11, WHITE, (.05, .15, .28)); m.box(-11.5, 11.5, -66, 40, 11, 20, WHITE); m.box(-10.5, 10.5, -58, 34, 20, 26, WHITE); m.box(-11, 11, 20, 32, 26, 29.5, WHITE); m.box(-10.8, 10.8, 32, 32.1, 27, 28.6, GLASS)
    for s in (-1, 1):
        for z in (12.5, 15.5, 18): [m.box(*sorted((s*11.5, s*11.6)), y, y+2, z, z+1.1, GLASS) for y in np.arange(-62, 38, 3.4)]
        [m.box(*sorted((s*10.5, s*10.6)), y, y+2, z, z+1.1, GLASS) for z in (21.5, 24) for y in np.arange(-55, 30, 3.4)]; [m.box(*sorted((s*10.8, s*13)), y, y+8, 20.3, 22.6, (.6, .2, .04)) for y in (-40, -28, -16, -4)]
    m.box(-4, 4, -42, -32, 26, 37, (.1, .25, .15), t=.8); m.ring([(.3, 29), (.1, 40)], WHITE, 6, 0, 26); return m.obj('SM_Ship_Ferry', 20)
def crane():
    m = M(); c = (.55, .22, .04)
    for x in (-9, 9):
        for y in (-13, 13): m.box(x-.8, x+.8, y-.8, y+.8, 0, 42, c)
        m.box(x-.7, x+.7, -13, 13, 14, 16, c, True); m.box(x-.7, x+.7, -13, 13, 40, 42.5, c, True); m.box(x-.3, x+.3, -.5, .5, 42, 64, c); 
    for y in (-13, 13): m.box(-9, 9, y-.7, y+.7, 40, 42, c, True)
    m.box(-3, -1.8, -30, 52, 38, 40.4, c, True); m.box(1.8, 3, -30, 52, 38, 40.4, c, True); m.box(-9, 9, -.6, .6, 63, 64.5, c, True); m.box(-4, 4, -24, -14, 40.4, 46, WHITE)
    for e in (50, -26):
        for x in (-2.4, 2.4): d = Vector((0, e, -24)); m.face([(x-.15, 0, 64), (x+.15, 0, 64), (x+.15, e, 40.4), (x-.15, e, 40.4)], c); m.face([(x-.15, e, 40.4), (x+.15, e, 40.4), (x+.15, 0, 64), (x-.15, 0, 64)], c)
    return m.obj('SM_Port_Crane', 20)
def palm():
    m = M(); m.ring([(.34, 0), (.24, 3), (.2, 7.6), (.3, 8.2), (.05, 8.5)], (.2, .15, .1), 6); G = (.055, .1, .03)
    for k in range(18):
        m.T = Matrix.Translation((0, 0, 8.3)) @ Matrix.Rotation(k*2.399, 4, 'Z'); e = .95-1.5*(k/18); L = 3.3; pts = [(L*t*math.cos(e*.7), .0, L*(t*math.sin(e)-.62*t*t)) for t in (0, .35, .7, 1)]
        for (a, b), w0, w1 in zip(zip(pts, pts[1:]), (.12, .5, .42), (.5, .42, .04)):
            for s in (1, -1): p = [a, b, (b[0], s*w1, b[2]-w1*.5), (a[0], s*w0, a[2]-w0*.5)]; m.face(p[::-s], G); m.face(p[::s], G)
    m.T = Matrix(); return m.obj('SM_Palm', 4)
for f in (maqam, mosque, basilica, poste, ketchaoua, aurassi, container_ship, ferry, crane, palm): f()
bpy.ops.export_scene.gltf(filepath=OUT, export_format='GLB', export_yup=True, export_apply=True, export_vertex_color='ACTIVE', export_all_vertex_colors=False, export_texcoords=False, export_attributes=False)
# Contact sheet for a human eye.
if '--sheet' in sys.argv:
    S.render.engine = 'CYCLES'; S.cycles.samples = 24; S.render.resolution_x = 480; S.render.resolution_y = 360; w = bpy.data.worlds.new('w'); S.world = w; w.use_nodes = True; next(n for n in w.node_tree.nodes if n.type == 'BACKGROUND').inputs[0].default_value = (.45, .6, .85, 1)
    L = bpy.data.objects.new('s', bpy.data.lights.new('s', 'SUN')); L.data.energy = 3.5; L.rotation_euler = (.95, 0, .9); C.objects.link(L); cam = bpy.data.objects.new('c', bpy.data.cameras.new('c')); cam.data.clip_end = 5000; C.objects.link(cam); S.camera = cam; objs = [o for o in C.objects if o.name.startswith('SM_')]
    for i, o in enumerate(objs):
        for q in objs: q.hide_render = q is not o
        bb = [Vector(b) for b in o.bound_box]; c = sum(bb, Vector())/8; R = max(o.dimensions)*1.45; cam.location = c+Vector((-.62, -.72, .36)).normalized()*R; cam.rotation_euler = (c-cam.location).to_track_quat('-Z', 'Y').to_euler(); S.render.filepath = OUT[:-4]+f'_{i}.png'; bpy.ops.render.render(write_still=True)
