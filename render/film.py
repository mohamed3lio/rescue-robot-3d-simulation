import cairo, math, random, sys, subprocess, numpy as np
from PIL import Image, ImageDraw, ImageFont

W, H, FPS = 1280, 720, 24
DUR = 62.5
BAR = 90
SHORE = 12.0
DOCK = (-26.0, 7.0)
AMB = (-6.0, 6.5)
VICT = (22.0, 88.0)
POLES = [(-36.0, 5.0), (40.0, 5.0)]

def clamp(x, a=0.0, b=1.0): return max(a, min(b, x))
def sm(x): x = clamp(x); return x * x * (3 - 2 * x)
def lerp(a, b, u): return a + (b - a) * u
def seg(t, a, b): return clamp((t - a) / (b - a))
def mixc(c1, c2, u): return tuple(lerp(a, b, u) for a, b in zip(c1, c2))

# new-cut time -> original 84s timeline (scenes compressed, one shot dropped)
WARP = [(0.0,0.0),(5.5,6.0),(5.5,13.0),(11.5,18.0),(17.5,26.0),(21.5,32.0),(26.5,38.0),(31.0,46.0),(40.5,58.0),(48.5,68.0),(55.0,78.0),(62.5,84.0)]
def warp(t):
    t = clamp(t, 0.0, WARP[-1][0])
    for i in range(len(WARP) - 1):
        a, oa = WARP[i]; b, ob = WARP[i + 1]
        if a <= t <= b:
            u = 0.0 if b == a else (t - a) / (b - a)
            return lerp(oa, ob, u)
    return WARP[-1][1]

rnd = random.Random(7)
# --- crowd ---
sunbathers = []
for i in range(34):
    sunbathers.append(dict(x=rnd.uniform(-48, 50), z=rnd.uniform(1.5, 10), kind=rnd.choice(['lie', 'lie', 'sit', 'stand', 'walk']),
                           col=rnd.choice([(0.9, .3, .3), (.2, .5, .9), (.95, .8, .2), (.3, .8, .5), (.9, .5, .8), (.95, .95, .95)]),
                           skin=rnd.choice([(.85, .65, .5), (.7, .5, .35), (.55, .38, .27), (.95, .78, .65)]), ph=rnd.uniform(0, 6)))
umbrellas = [dict(x=x, z=z, col=c) for x, z, c in [(-40, 8, (.9, .25, .25)), (-18, 9.5, (.95, .8, .2)), (6, 8, (.2, .6, .9)), (30, 9, (.95, .4, .1)), (46, 6.5, (.3, .75, .6))]]
swimmers = []
for i in range(20):
    swimmers.append(dict(x=rnd.uniform(-45, 55), z=rnd.uniform(18, 68), ph=rnd.uniform(0, 6), skin=rnd.choice([(.85, .65, .5), (.7, .5, .35), (.55, .38, .27), (.95, .78, .65)]),
                         cap=rnd.choice([None, (.95, .3, .3), (.2, .6, .95), (.95, .85, .2)]), vx=rnd.uniform(-.25, .25)))
clouds = [(rnd.uniform(-300, 300), rnd.uniform(15, 70), rnd.uniform(0.6, 1.6)) for _ in range(9)]

# --- camera ---
class Cam:
    def __init__(s, cx, cy, cz, hy, f): s.cx, s.cy, s.cz, s.hy, s.f = cx, cy, cz, hy, f
    def p(s, x, y, z):
        d = z - s.cz
        if d < 0.3: d = 0.3
        k = s.f / d
        return W / 2 + (x - s.cx) * k, s.hy + (s.cy - y) * k, k

def cam_lerp(a, b, u):
    return Cam(*[lerp(x, y, u) for x, y in zip(a, b)])


def swimmer_x(o, t):
    x = o['x'] + o['vx'] * t * 2
    return ((x + 60) % 120) - 60

def _bez(p0, p1, p2, p3, u):
    a = (1 - u) ** 3; b = 3 * (1 - u) ** 2 * u; c_ = 3 * (1 - u) * u * u; d_ = u ** 3
    return (a * p0[0] + b * p1[0] + c_ * p2[0] + d_ * p3[0], a * p0[1] + b * p1[1] + c_ * p2[1] + d_ * p3[1])

CLEAR = 5.0   # metres from robot centre to any swimmer (robot is ~5 m long, 3 m wide)
def _min_clear(p0, p1, p2, p3, ta, tb):
    best = 1e9
    N = 120
    for i in range(N + 1):
        u = i / N
        tt = lerp(ta, tb, u)
        e = sm(seg(tt, ta, tb))
        x, z = _bez(p0, p1, p2, p3, e)
        for o in swimmers:
            d = math.hypot(x - swimmer_x(o, tt), z - o['z'])
            if d < best: best = d
    return best

def _plan(p0, p3, ta, tb):
    """smooth cubic Bezier that stays clear of every swimmer; prefers the straightest one"""
    best = None
    dx, dz = p3[0] - p0[0], p3[1] - p0[1]
    L = math.hypot(dx, dz); nx, nz = -dz / L, dx / L
    for k1 in range(-24, 25, 2):
        for k2 in range(-24, 25, 2):
            o1 = k1 * 2.0; o2 = k2 * 2.0
            p1 = (p0[0] + dx * .33 + nx * o1, p0[1] + dz * .33 + nz * o1)
            p2 = (p0[0] + dx * .66 + nx * o2, p0[1] + dz * .66 + nz * o2)
            # keep out of the land/beach and inside the scene
            pts = [_bez(p0, p1, p2, p3, i / 40) for i in range(41)]
            if any(q[1] < 2 or abs(q[0]) > 70 for q in pts): continue
            clr = _min_clear(p0, p1, p2, p3, ta, tb)
            if clr < CLEAR: continue
            # bending cost: curvature proxy
            cost = abs(o1) + abs(o2) + abs(o1 - o2) * 0.5
            if best is None or cost < best[0]: best = (cost, p1, p2, clr)
    return best

# --- robot path ---
def robot_state(t):
    """returns x,z,dir,cradle(0..1 lowered),carry(0..1),speed,sea"""
    a = np.array(DOCK); v = np.array(VICT); stop = np.array((VICT[0] - 4.0, VICT[1] - 1.0)); amb = np.array((AMB[0] + 6, AMB[1] + 1.5))
    cradle = 0.0; carry = 0.0; spd = 0.0; d = 1
    if t < 46: pos = a; 
    elif t < 58:
        u = sm(seg(t, 46.5, 58))
        pos = np.array(_bez(DOCK, PLAN_OUT[1], PLAN_OUT[2], _stop, u)); spd = 1.0 if 0 < u < 1 else 0; d = 1
    elif t < 68:
        pos = stop; d = 1
        cradle = sm(seg(t, 58.5, 61)) * (1 - sm(seg(t, 64.5, 66)))
        carry = sm(seg(t, 62.5, 64.5)); spd = 0
    elif t < 79:
        u = sm(seg(t, 68.0, 78)); pos = np.array(_bez(_stop, PLAN_BACK[1], PLAN_BACK[2], _amb, u)); d = -1; carry = 1.0; spd = 0.8 if 0 < u < 1 else 0
        cradle = 0.3
    else:
        pos = amb; d = -1; carry = 1; cradle = 0.0 if t > 80.5 else 0.3
        carry = 1 - sm(seg(t, 79.5, 81))
    return pos[0], pos[1], d, cradle, carry, spd


_stop = (VICT[0] - 4.0, VICT[1] - 1.0); _amb = (AMB[0] + 6, AMB[1] + 1.5)
PLAN_OUT = _plan(DOCK, _stop, 46.5, 58.0)
PLAN_BACK = _plan(_stop, _amb, 68.0, 78.0)
assert PLAN_OUT and PLAN_BACK, 'no clear lane found'

def victim_pos(t):
    """x,z,state: swim/flail/under/carried"""
    rx, rz, d, cr, carry, spd = robot_state(t)
    if carry > 0.01 and t >= 62:
        # carried on cradle (in front of the robot)
        cx = rx + d * 2.2; return cx, rz + 0.2, 'carried', carry
    return VICT[0], VICT[1], 'drown', 0

# --- drawing helpers ---
def person_standing(c, cam, x, z, y0, h, skin, col, ph, walk=False, t=0.0):
    sx, sy, k = cam.p(x, y0, z)
    if sx < -60 or sx > W + 60 or k < 2: return
    hh = h * k
    c.set_line_cap(cairo.LINE_CAP_ROUND)
    # legs
    sw = math.sin(t * 5 + ph) * 0.12 * hh if walk else 0
    c.set_source_rgb(.15, .2, .3); c.set_line_width(max(1, hh * 0.07))
    c.move_to(sx - hh * .05, sy - hh * .45); c.line_to(sx - hh * .06 + sw, sy)
    c.move_to(sx + hh * .05, sy - hh * .45); c.line_to(sx + hh * .06 - sw, sy); c.stroke()
    # torso
    c.set_source_rgb(*col); c.set_line_width(max(1.5, hh * 0.17))
    c.move_to(sx, sy - hh * .45); c.line_to(sx, sy - hh * .78); c.stroke()
    c.set_source_rgb(*skin); c.set_line_width(max(1, hh * 0.05))
    c.move_to(sx - hh * .1, sy - hh * .74); c.line_to(sx - hh * .12 - sw * .4, sy - hh * .5)
    c.move_to(sx + hh * .1, sy - hh * .74); c.line_to(sx + hh * .12 + sw * .4, sy - hh * .5); c.stroke()
    c.arc(sx, sy - hh * .87, hh * .075, 0, 6.3); c.fill()

def person_lying(c, cam, x, z, skin, col, towel):
    sx, sy, k = cam.p(x, 0.05, z)
    if sx < -80 or sx > W + 80 or k < 2: return
    L = 1.8 * k
    c.set_source_rgb(*towel); c.save(); c.translate(sx, sy); c.scale(1, 0.25); c.rectangle(-L * .6, -L * .3, L * 1.2, L * .6); c.restore(); c.fill()
    c.set_line_cap(cairo.LINE_CAP_ROUND)
    c.set_source_rgb(*col); c.set_line_width(L * .16); c.move_to(sx - L * .25, sy - L * .04); c.line_to(sx + L * .1, sy - L * .04); c.stroke()
    c.set_source_rgb(*skin); c.set_line_width(L * .1); c.move_to(sx + L * .1, sy - L * .04); c.line_to(sx + L * .42, sy - L * .02); c.stroke()
    c.arc(sx - L * .36, sy - L * .06, L * .09, 0, 6.3); c.fill()

def umbrella(c, cam, u):
    sx, sy, k = cam.p(u['x'], 0, u['z'])
    if sx < -200 or sx > W + 200 or k < 2: return
    top = cam.p(u['x'], 2.3, u['z'])[1]
    c.set_source_rgb(.85, .85, .85); c.set_line_width(max(1, k * .04)); c.move_to(sx, sy); c.line_to(sx, top); c.stroke()
    r = 1.7 * k
    c.set_source_rgb(*u['col']); c.move_to(sx - r, top + r * .12); c.curve_to(sx - r * .7, top - r * .45, sx + r * .7, top - r * .45, sx + r, top + r * .12)
    c.curve_to(sx + r * .5, top + r * .02, sx - r * .5, top + r * .02, sx - r, top + r * .12); c.fill()
    c.set_source_rgba(1, 1, 1, .35); c.move_to(sx - r * .2, top - r * .3); c.line_to(sx + r * .2, top - r * .3); c.line_to(sx + r * .05, top + r * .05); c.line_to(sx - r * .05, top + r * .05); c.fill()

def swimmer_draw(c, cam, x, z, skin, cap, ph, t, mode='swim', amp=0.0):
    sx, sy, k = cam.p(x, 0, z)
    if sx < -50 or sx > W + 50: return
    bob = math.sin(t * 1.6 + ph) * 0.05
    sy -= bob * k
    r = 0.11 * k
    if mode == 'swim':
        c.set_source_rgb(*skin); c.arc(sx, sy - r * .9, r, 0, 6.3); c.fill()
        if cap: c.set_source_rgb(*cap); c.arc(sx, sy - r * 1.0, r * 1.02, math.pi, 0); c.fill()
        c.set_source_rgb(*skin); c.set_line_width(max(1, r * .55)); c.set_line_cap(cairo.LINE_CAP_ROUND)
        a = math.sin(t * 3 + ph) * 0.5
        c.move_to(sx - r * 1.2, sy); c.line_to(sx - r * 2.4, sy - r * (.6 + a)); c.stroke()
    # water ring
    c.set_source_rgba(1, 1, 1, .5); c.set_line_width(max(1, k * .02))
    c.save(); c.translate(sx, sy + r * .1); c.scale(1, 0.28); c.arc(0, 0, r * 2.3 + (math.sin(t * 2 + ph) * r * .2), 0, 6.3); c.restore(); c.stroke()

def victim_draw(c, cam, t, x, z):
    sx, sy, k = cam.p(x, 0, z)
    r = 0.12 * k
    cyc = (t * 0.55) % 1.0
    up = max(0.0, math.sin(cyc * math.pi)) ** 0.6   # head rises
    if t < 18: up = 1.0; flail = 0
    else: flail = 1
    hy = sy - r * (.9 if t < 18 else (0.35 + 1.2 * up))
    skin = (.85, .62, .48)
    # arms
    if t >= 18:
        c.set_source_rgb(*skin); c.set_line_width(max(1.5, r * .6)); c.set_line_cap(cairo.LINE_CAP_ROUND)
        for s in (-1, 1):
            ang = math.sin(t * 9 + s) * .7
            hx = sx + s * r * (2.2 + math.sin(t * 7 + s * 2) * .6)
            hyy = hy - r * (2.6 + math.cos(t * 8 + s) * 1.2) * (0.4 + 0.6 * up) + r * .4
            c.move_to(sx + s * r * .9, hy + r * 1.1); c.line_to(hx, hyy); c.stroke()
            c.arc(hx, hyy, r * .42, 0, 6.3); c.fill()
    if up > .25 or t < 18:
        c.set_source_rgb(*skin); c.arc(sx, hy, r, 0, 6.3); c.fill()
        c.set_source_rgb(.15, .1, .08); c.arc(sx, hy - r * .15, r * 1.02, math.pi * 1.0, 0); c.fill()
    # water mask: re-draw water line over lower body
    for i in range(3):
        rr = r * (2.4 + i * 1.6 + ((t * 1.2) % 1.0) * 1.6)
        c.set_source_rgba(1, 1, 1, .45 * (1 - ((t * 1.2 + i * .33) % 1.0)))
        c.set_line_width(max(1, k * .03))
        c.save(); c.translate(sx, sy); c.scale(1, .28); c.arc(0, 0, rr, 0, 6.3); c.restore(); c.stroke()
    # splashes
    if t >= 18:
        rr = random.Random(int(t * 12))
        c.set_source_rgba(1, 1, 1, .8)
        for i in range(14):
            a = rr.uniform(0, 6.28); d = rr.uniform(.5, 2.6) * r
            c.arc(sx + math.cos(a) * d * 1.3, hy + r - abs(math.sin(a)) * d * 1.2 - rr.uniform(0, r), max(1, r * .12), 0, 6.3); c.fill()

# --- robot ---
def robot_draw(c, cam, x, z, d, cradle, carry, spd, t, in_sea, scale=1.0, victim=None):
    sx, sy, k = cam.p(x, 0, z)
    if sx < -400 or sx > W + 400: return
    m = k * scale * d  # px per meter, signed for flip
    c.save(); c.translate(sx, sy)
    if in_sea:
        sy_bob = math.sin(t * 5) * 0.04 * k
        c.translate(0, sy_bob)
    # wake & spray
    if spd > 0:
        if in_sea:
            for i in range(3):
                u = ((t * 1.4 + i * .33) % 1.0)
                c.set_source_rgba(1, 1, 1, .5 * (1 - u)); c.set_line_width(max(1, abs(m) * .05))
                c.move_to(-d * 1.3 * abs(m), 0); c.line_to(-d * (2.0 + 5 * u) * abs(m), -abs(m) * .02 + (i - 1) * abs(m) * (.25 + .6 * u)); c.stroke()
            rr = random.Random(int(t * 20))
            c.set_source_rgba(1, 1, 1, .8)
            for i in range(26):
                px = -d * rr.uniform(.2, 2.8) * abs(m); py = -rr.uniform(0, 1.0) * abs(m) * (1 - abs(px) / (3 * abs(m)))
                c.arc(px, py, max(1, abs(m) * rr.uniform(.02, .06)), 0, 6.3); c.fill()
        else:
            rr = random.Random(int(t * 20))
            c.set_source_rgba(.9, .8, .6, .55)
            for i in range(18):
                px = -d * rr.uniform(.8, 4) * abs(m); py = -rr.uniform(0, 1.2) * abs(m) * .3
                c.arc(px, py, abs(m) * rr.uniform(.05, .18), 0, 6.3); c.fill()
    c.scale(abs(m) * d, abs(m))
    # shadow / waterline
    if not in_sea:
        c.set_source_rgba(0, 0, 0, .3); c.save(); c.scale(1, .18); c.arc(0, 0, 1.9, 0, 6.3); c.restore(); c.fill()
    lw = 0.04
    # pontoons (dark)
    c.set_source_rgb(.12, .13, .16)
    c.move_to(-1.6, -.2); c.line_to(1.7, -.2); c.curve_to(2.0, -.2, 2.1, -.5, 1.8, -.62); c.line_to(-1.5, -.62); c.close_path(); c.fill()
    # wheels / tracks
    if not in_sea:
        c.set_source_rgb(.06, .06, .07)
        for wx in (-1.2, 0.0, 1.2):
            c.arc(wx, -.27, .27, 0, 6.3); c.fill()
            c.set_source_rgb(.35, .35, .38); c.arc(wx, -.27, .1, 0, 6.3); c.fill(); c.set_source_rgb(.06, .06, .07)
    # hull orange
    g = cairo.LinearGradient(0, -1.4, 0, -.5); g.add_color_stop_rgb(0, 1, .62, .12); g.add_color_stop_rgb(1, .95, .3, .05)
    c.set_source(g)
    c.move_to(-1.55, -.55); c.line_to(-1.4, -1.0); c.line_to(0.7, -1.15); c.curve_to(1.3, -1.15, 1.8, -.9, 2.05, -.55); c.close_path(); c.fill()
    # window / sensor dome
    c.set_source_rgba(.15, .35, .5, .95); c.move_to(-.2, -1.1); c.curve_to(.1, -1.6, .8, -1.5, 1.0, -1.1); c.close_path(); c.fill()
    c.set_source_rgba(1, 1, 1, .35); c.move_to(.05, -1.18); c.curve_to(.2, -1.4, .5, -1.4, .55, -1.2); c.close_path(); c.fill()
    # stripe
    c.set_source_rgb(1, 1, 1); c.set_line_width(.07); c.move_to(-1.45, -.75); c.line_to(1.8, -.75); c.stroke()
    # mast + beacon
    c.set_source_rgb(.8, .8, .85); c.set_line_width(.04); c.move_to(-.9, -1.0); c.line_to(-.9, -1.75); c.stroke()
    on = int(t * 6) % 2 == 0
    c.set_source_rgb(1, .1, .1) if on else c.set_source_rgb(.2, .3, 1)
    c.arc(-.9, -1.8, .09, 0, 6.3); c.fill()
    if (t > 46 and t < 80) or t < 0:
        c.set_source_rgba(1, .2, .2, .18) if on else c.set_source_rgba(.2, .3, 1, .18)
        c.arc(-.9, -1.8, .6, 0, 6.3); c.fill()
    # text
    c.set_source_rgb(1, 1, 1); c.select_font_face("DejaVu Sans", 0, 1); c.set_font_size(.3)
    c.save(); c.translate(-1.0, -.55)
    if d < 0: c.scale(-1, 1); c.translate(-1.6, 0) if False else None
    c.restore()
    # cradle arm (front, pivot at 1.7,-.8)
    ang = lerp(-1.25, 0.18, cradle)   # raised up -> lowered
    c.save(); c.translate(1.7, -.8); c.rotate(ang)
    c.set_source_rgb(.85, .85, .9); c.set_line_width(.1); c.set_line_cap(cairo.LINE_CAP_ROUND)
    c.move_to(0, 0); c.line_to(1.6, 0); c.stroke()
    # net / basket
    c.set_source_rgb(.95, .35, .1); c.set_line_width(.08)
    c.move_to(1.6, 0); c.line_to(1.65, .45); c.line_to(.55, .5); c.stroke()
    c.set_source_rgba(1, 1, 1, .5); c.set_line_width(.03)
    for i in range(5): c.move_to(.6 + i * .22, .5); c.line_to(.6 + i * .22 + .1, .05); c.stroke()
    # carried victim
    if carry > 0.02 and victim:
        c.set_source_rgb(.85, .62, .48); c.arc(1.55, -.05, .14, 0, 6.3); c.fill()
        c.set_source_rgb(.9, .2, .2); c.set_line_width(.22); c.move_to(.95, .22); c.line_to(1.45, .05); c.stroke()
        c.set_source_rgb(.85, .62, .48); c.set_line_width(.09); c.move_to(.95, .25); c.line_to(.55, .38); c.stroke()
    c.restore()
    c.restore()

def ambulance(c, cam, x, z, t, lights=True):
    sx, sy, k = cam.p(x, 0, z)
    if sx < -300 or sx > W + 300: return
    c.save(); c.translate(sx, sy); c.scale(k, k)
    c.set_source_rgba(0, 0, 0, .3); c.save(); c.scale(1, .15); c.arc(0, 0, 3, 0, 6.3); c.restore(); c.fill()
    c.set_source_rgb(.97, .97, .97); c.rectangle(-2.7, -2.4, 3.6, 2.1); c.fill()
    c.rectangle(.9, -1.7, 1.6, 1.4); c.fill()
    c.set_source_rgb(.8, .1, .1); c.rectangle(-2.7, -1.3, 5.2, .25); c.fill()
    c.set_source_rgb(.2, .4, .55); c.move_to(1.1, -1.65); c.line_to(1.9, -1.65); c.line_to(2.3, -1.1); c.line_to(1.1, -1.1); c.fill()
    c.set_source_rgb(.8, .1, .1); c.rectangle(-1.3, -2.1, .12, .9); c.rectangle(-1.64, -1.75, .8, .2); c.fill()
    c.set_source_rgb(.05, .05, .05); c.arc(-1.7, -.3, .42, 0, 6.3); c.fill(); c.arc(1.7, -.3, .42, 0, 6.3); c.fill()
    on = int(t * 5) % 2 == 0
    if lights:
        c.set_source_rgb(1, .1, .1) if on else c.set_source_rgb(.2, .3, 1)
        c.rectangle(-.3, -2.55, .6, .2); c.fill()
        c.set_source_rgba(1, .2, .2, .2) if on else c.set_source_rgba(.2, .3, 1, .2)
        c.arc(0, -2.45, 1.6, 0, 6.3); c.fill()
    c.restore()

def pole_cam(c, cam, x, z, t):
    sx, sy, k = cam.p(x, 0, z)
    if sx < -100 or sx > W + 100: return
    top = cam.p(x, 8, z)[1]
    c.set_source_rgb(.7, .72, .78); c.set_line_width(max(2, k * .22)); c.move_to(sx, sy); c.line_to(sx, top); c.stroke()
    bw = k * 1.1
    c.set_source_rgb(.15, .16, .2); c.rectangle(sx - bw * .6, top - bw * .35, bw * 1.3, bw * .7); c.fill()
    c.set_source_rgb(.05, .05, .08); c.arc(sx + bw * .5, top, bw * .22, 0, 6.3); c.fill()
    if int(t * 2) % 2 == 0:
        c.set_source_rgb(1, .1, .1); c.arc(sx - bw * .4, top - bw * .2, max(1.5, bw * .07), 0, 6.3); c.fill()

def dock_draw(c, cam, t):
    sx, sy, k = cam.p(DOCK[0], 0, DOCK[1])
    if sx < -400 or sx > W + 400: return
    c.save(); c.translate(sx, sy); c.scale(k, k)
    c.set_source_rgba(.25, .27, .32, 1); c.save(); c.scale(1, .22); c.rectangle(-3.2, -2.2, 6.4, 4.4); c.restore(); c.fill()
    c.set_source_rgb(.9, .75, .1); c.set_line_width(.06)
    c.save(); c.scale(1, .22); c.rectangle(-3.0, -2.0, 6.0, 4.0); c.restore(); c.stroke()
    c.set_source_rgb(.2, .22, .28); c.rectangle(-3.2, -2.9, .35, 2.9); c.fill(); c.rectangle(2.85, -2.9, .35, 2.9); c.fill()
    c.set_source_rgb(.15, .8, .4); c.arc(-3.02, -3.0, .13, 0, 6.3); c.fill(); c.arc(3.02, -3.0, .13, 0, 6.3); c.fill()
    c.restore()

# --- world render ---
def sky_sea_sand(c, cam, t, mood):
    # mood: dict with sky colors
    hy = cam.hy
    g = cairo.LinearGradient(0, 0, 0, max(hy, 10))
    top, hor = mood['sky_top'], mood['sky_hor']
    g.add_color_stop_rgb(0, *top); g.add_color_stop_rgb(1, *hor)
    c.set_source(g); c.rectangle(0, 0, W, H); c.fill()
    # sun
    sx = W * mood.get('sun_x', .72) - (cam.cx * 2.2); sy = hy - mood.get('sun_h', 95)
    rg = cairo.RadialGradient(sx, sy, 5, sx, sy, 380)
    rg.add_color_stop_rgba(0, 1, .92, .65, .95); rg.add_color_stop_rgba(.12, 1, .75, .4, .55); rg.add_color_stop_rgba(1, 1, .6, .3, 0)
    c.set_source(rg); c.rectangle(0, 0, W, H); c.fill()
    c.set_source_rgb(1, .97, .85); c.arc(sx, sy, 24, 0, 6.3); c.fill()
    # clouds
    for (cxw, cyw, s) in clouds:
        px = (cxw - cam.cx * .4 + t * 1.5) % 700 - 200 + 100
        py = hy - 60 - cyw * 3.2 * (cam.f / 800.0) ** .3
        c.set_source_rgba(*mood['cloud'], .5)
        for j in range(5):
            c.save(); c.translate(px + j * 38 * s, py + math.sin(j * 1.7) * 7 * s); c.scale(1.9, .6); c.arc(0, 0, 28 * s, 0, 6.3); c.restore(); c.fill()
    # distant hills
    c.set_source_rgba(*mood['hill'], 1)
    c.move_to(0, hy)
    for xx in range(0, W + 41, 40):
        yy = hy - 14 - 10 * math.sin((xx + cam.cx * 12) * .012) - 7 * math.sin((xx + cam.cx * 12) * .035 + 2)
        c.line_to(xx, yy)
    c.line_to(W, hy); c.close_path(); c.fill()
    # sea
    ys = cam.p(0, 0, SHORE)[1]
    ys = min(ys, H + 300)
    g = cairo.LinearGradient(0, hy, 0, ys)
    g.add_color_stop_rgb(0, *mood['sea_far']); g.add_color_stop_rgb(1, *mood['sea_near'])
    c.set_source(g); c.rectangle(0, hy, W, max(0, ys - hy + 2)); c.fill()
    # sun glitter
    c.set_source_rgba(1, .9, .6, .22)
    gx = sx
    rr = random.Random(3)
    for i in range(120):
        zz = lerp(SHORE + 4, 300, rr.random() ** 1.7)
        xx = cam.cx + (gx - W / 2) / cam.f * (zz - cam.cz) + rr.uniform(-1, 1) * zz * .22
        px, py, k = cam.p(xx, 0 + math.sin(t * 2 + i) * .05, zz)
        if py > hy and py < ys:
            wv = abs(math.sin(t * 1.5 + i)) * 28 / (1 + (zz - cam.cz) * .02)
            c.rectangle(px - wv * .5, py, wv, max(1, k * .05)); c.fill()
    # wave lines
    zs = [SHORE + 1.5 * (1.42 ** i) for i in range(16)]
    for zi, zz in enumerate(zs):
        if zz > 600: break
        wy = hy + (cam.cy) * cam.f / max(.3, zz - cam.cz)
        if wy > H + 20 or wy < hy: continue
        k = cam.f / max(.3, zz - cam.cz)
        a = min(.5, .12 + k * .004)
        c.set_source_rgba(*mood['wave'], a); c.set_line_width(max(1, k * .07))
        first = True
        for xx in range(-40, W + 41, 24):
            wx = cam.cx + (xx - W / 2) / k
            yy = wy - k * .35 * math.sin(wx * .18 + t * 1.3 + zz * .4)
            if first: c.move_to(xx, yy); first = False
            else: c.line_to(xx, yy)
        c.stroke()
    return ys, sx, sy

def sand_foam(c, cam, t, mood, ys):
    # sand polygon and foam
    pts = []
    for xx in range(-40, W + 41, 20):
        wx = cam.cx + (xx - W / 2) * (SHORE - cam.cz) / cam.f
        zsh = SHORE + 0.9 * math.sin(t * .8 + wx * .09) + .4 * math.sin(t * 1.7 + wx * .3)
        pts.append((xx, cam.p(wx, 0, zsh)[1]))
    # wet band
    c.set_source_rgba(*mood['wet'], 1)
    c.move_to(-40, H + 20)
    for p in pts: c.line_to(p[0], p[1] - 0)
    c.line_to(W + 40, H + 20); c.close_path(); c.fill()
    # dry sand
    g = cairo.LinearGradient(0, min(p[1] for p in pts), 0, H)
    g.add_color_stop_rgb(0, *mood['sand_far']); g.add_color_stop_rgb(1, *mood['sand_near'])
    c.set_source(g)
    c.move_to(-40, H + 20)
    for p in pts:
        kk = cam.f / max(.3, SHORE - cam.cz)
        c.line_to(p[0], p[1] + kk * 1.1)
    c.line_to(W + 40, H + 20); c.close_path(); c.fill()
    # foam
    kk = cam.f / max(.3, SHORE - cam.cz)
    c.set_source_rgba(1, 1, 1, .85); c.set_line_width(max(2, kk * .22))
    c.move_to(pts[0][0], pts[0][1])
    for p in pts[1:]: c.line_to(*p)
    c.stroke()
    c.set_source_rgba(1, 1, 1, .4); c.set_line_width(max(1.5, kk * .45))
    c.move_to(pts[0][0], pts[0][1] - kk * .4)
    for p in pts[1:]: c.line_to(p[0], p[1] - kk * .4 - math.sin(p[0] * .03 + t) * kk * .1)
    c.stroke()

MOODS = {
    'golden': dict(sky_top=(.18, .35, .62), sky_hor=(1, .72, .45), cloud=(1, .85, .75), hill=(.35, .38, .5), sea_far=(.2, .42, .55), sea_near=(.1, .6, .68),
                   wave=(1, 1, 1), wet=(.62, .52, .38), sand_far=(.93, .8, .58), sand_near=(.86, .7, .47), sun_x=.72, sun_h=70),
    'day': dict(sky_top=(.2, .5, .85), sky_hor=(.75, .88, .98), cloud=(1, 1, 1), hill=(.45, .55, .65), sea_far=(.1, .38, .6), sea_near=(.05, .62, .72),
                wave=(1, 1, 1), wet=(.65, .55, .4), sand_far=(.95, .85, .62), sand_near=(.9, .76, .52), sun_x=.65, sun_h=150),
    'alert': dict(sky_top=(.12, .22, .45), sky_hor=(.95, .5, .35), cloud=(.9, .6, .55), hill=(.28, .28, .42), sea_far=(.1, .26, .4), sea_near=(.06, .45, .55),
                  wave=(1, .95, .9), wet=(.5, .42, .33), sand_far=(.85, .7, .5), sand_near=(.74, .6, .42), sun_x=.7, sun_h=40),
}

def draw_world(c, cam, t, mood, show_robot=True, people_ids=None, collect=None):
    ys, sx, sy_ = sky_sea_sand(c, cam, t, mood)
    # items sorted far to near (sea and sand mix): draw sea objects first then sand foam then sand objects
    sea_items = []
    for s in swimmers:
        sea_items.append((s['z'], 'sw', s))
    vx, vz, vst, vcar = victim_pos(t)
    if vst == 'drown': sea_items.append((vz, 'vic', None))
    rx, rz, rd, cr, carry, spd = robot_state(t)
    robot_in_sea = rz > SHORE + 1
    if show_robot and robot_in_sea: sea_items.append((rz, 'robot', None))
    sea_items.sort(key=lambda a: -a[0])
    # swimmers motion
    for z, kind, o in sea_items:
        if kind == 'sw':
            x = swimmer_x(o, t)
            swimmer_draw(c, cam, x, o['z'], o['skin'], o['cap'], o['ph'], t)
            if collect is not None:
                px, py, k = cam.p(x, 0, o['z']); collect.append((px, py - .1 * k, k, 'swim', o))
        elif kind == 'vic':
            victim_draw(c, cam, t, vx, vz)
        elif kind == 'robot':
            robot_draw(c, cam, rx, rz, rd, cr, carry, spd, t, True, victim=True)
    sand_foam(c, cam, t, mood, ys)
    # sand items
    items = []
    for u in umbrellas: items.append((u['z'], 'um', u))
    for p in sunbathers: items.append((p['z'], 'pp', p))
    for pz in POLES: items.append((pz[1], 'pole', pz))
    items.append((DOCK[1] + .5, 'dock', None)); items.append((AMB[1], 'amb', None))
    if show_robot and not robot_in_sea: items.append((rz + .3, 'robot', None))
    items.sort(key=lambda a: -a[0])
    for z, kind, o in items:
        if kind == 'um': umbrella(c, cam, o)
        elif kind == 'pp':
            if o['kind'] == 'lie': person_lying(c, cam, o['x'], o['z'], o['skin'], o['col'], mixc(o['col'], (1, 1, 1), .5))
            else:
                w = o['kind'] == 'walk'
                xx = o['x'] + (math.sin(t * .2 + o['ph']) * 5 if w else 0)
                person_standing(c, cam, xx, o['z'], 0, 1.7 if o['kind'] != 'sit' else 1.1, o['skin'], o['col'], o['ph'], w, t)
                if collect is not None:
                    px, py, k = cam.p(xx, 0, o['z']); collect.append((px, py - .85 * k, k, 'stand', o))
        elif kind == 'pole': pole_cam(c, cam, o[0], o[1], t)
        elif kind == 'dock': dock_draw(c, cam, t)
        elif kind == 'amb': ambulance(c, cam, AMB[0], AMB[1], t, lights=(t > 66))
        elif kind == 'robot': robot_draw(c, cam, rx, rz, rd, cr, carry, spd, t, False, victim=True)
    return (vx, vz, vst)

# ---------- scenes ----------
def cam_for(t):
    # returns cam, mood, scene id
    if t < 6:
        u = sm(t / 6); return Cam(lerp(-34, -16, u), 5.5, -12, 250, 720), MOODS['golden'], 'A'
    if t < 18:
        u = seg(t, 6, 18); return Cam(lerp(-24, 22, u), lerp(2.0, 3.2, u), lerp(-3, -1, u), lerp(300, 270, u), lerp(800, 820, u)), MOODS['golden'], 'B'
    if t < 26:
        u = sm(seg(t, 18, 26)); return Cam(lerp(8, VICT[0] - 2, u), lerp(5, 2.6, u), lerp(-2, 68, u), lerp(250, 330, u), lerp(800, 1900, u)), MOODS['alert'], 'C'
    if t < 38:
        if t < 32:
            u = seg(t, 26, 32); return Cam(lerp(-8, 16, sm(u)), 8, 5, 250, lerp(950, 1250, u)), MOODS['day'], 'D1'
        u = seg(t, 32, 38); return Cam(VICT[0] + 1.5, 8, 5, 280, lerp(1300, 2000, sm(u))), MOODS['day'], 'D2'
    if t < 46: return Cam(0, 0, 0, 0, 1), MOODS['day'], 'E'
    if t < 58:
        rx, rz, d, *_ = robot_state(t)
        u = seg(t, 46, 50)
        if t < 50: return Cam(lerp(-14, rx + 5, sm(u)), lerp(3.2, 3.5, u), lerp(-9, rz - 14, sm(u)), 290, lerp(1100, 900, u)), MOODS['alert'], 'F'
        return Cam(rx + 7, 3.6, rz - 15, 300, 880), MOODS['alert'], 'F'
    if t < 68:
        u = sm(seg(t, 58, 68)); return Cam(lerp(VICT[0] - 1.5, VICT[0] - 2.5, u), lerp(2.0, 1.8, u), VICT[1] - lerp(17, 12, u), 330, lerp(1500, 1800, u)), MOODS['alert'], 'G'
    if t < 78:
        rx, rz, d, *_ = robot_state(t)
        return Cam(rx - 4, 3.2, rz - 13, 300, 900), MOODS['alert'], 'H'
    u = sm(seg(t, 78, 84)); return Cam(lerp(-3, -6, u), lerp(3.2, 5.5, u), lerp(-8, -14, u), lerp(290, 250, u), lerp(900, 760, u)), MOODS['golden'], 'I'

# ---------- overlays ----------
FM = "DejaVu Sans Mono"
def txt(c, s, x, y, size, col=(1, 1, 1, 1), bold=True, align='l', font=FM):
    c.select_font_face(font, 0, 1 if bold else 0); c.set_font_size(size)
    e = c.text_extents(s)
    if align == 'c': x -= e.width / 2
    elif align == 'r': x -= e.width
    c.set_source_rgba(*col); c.move_to(x, y); c.show_text(s)
    return e.width

def brackets(c, x, y, w, h, l, lw=3):
    c.set_line_width(lw)
    for (px, py, sx, sy) in [(x, y, 1, 1), (x + w, y, -1, 1), (x, y + h, 1, -1), (x + w, y + h, -1, -1)]:
        c.move_to(px, py + sy * l); c.line_to(px, py); c.line_to(px + sx * l, py); c.stroke()

def tint_surface(surf, mode, t):
    surf.flush()
    a = np.frombuffer(surf.get_data(), dtype=np.uint8).reshape(H, surf.get_stride() // 4, 4)[:, :W, :]
    f = a[:, :, :3].astype(np.float32)
    lum = f.mean(axis=2, keepdims=True)
    f = lum * np.array([.55, 1.0, .75]) * 1.05 + f * 0.0
    f = f * .85 + 12
    a[:, :, :3] = np.clip(f, 0, 255).astype(np.uint8)
    surf.mark_dirty()

def ai_overlay(c, cam, t, coll, cam_name, focus_victim, lock):
    c.set_line_cap(cairo.LINE_CAP_BUTT)
    # grid
    c.set_source_rgba(.2, 1, .5, .07); c.set_line_width(1)
    for gx in range(0, W, 80): c.move_to(gx, 0); c.line_to(gx, H)
    for gy in range(0, H, 80): c.move_to(0, gy); c.line_to(W, gy)
    c.stroke()
    # sweep
    sy = (t * 160) % (H - 2 * BAR) + BAR
    g = cairo.LinearGradient(0, sy - 60, 0, sy); g.add_color_stop_rgba(0, .2, 1, .5, 0); g.add_color_stop_rgba(1, .2, 1, .5, .25)
    c.set_source(g); c.rectangle(0, sy - 60, W, 60); c.fill()
    c.set_source_rgba(.3, 1, .6, .8); c.set_line_width(2); c.move_to(0, sy); c.line_to(W, sy); c.stroke()
    rr = random.Random(11)
    for (px, py, k, kind, o) in coll:
        if k < 6 or px < 20 or px > W - 20 or py < BAR or py > H - BAR: continue
        bw = k * (.55 if kind == 'stand' else .45); bh = k * (1.9 if kind == 'stand' else .5)
        if kind == 'swim': bh = k * .55; py = py + k * .05
        top = py - bh * .5 if kind == 'swim' else py - bh * .5
        conf = .86 + (hash(id(o)) % 100) / 1000.0
        c.set_source_rgba(.25, 1, .5, .9); c.set_line_width(1.6)
        c.rectangle(px - bw / 2, top, bw, bh); c.stroke()
        if bw > 14:
            txt(c, "PERSON %.2f" % conf, px - bw / 2, top - 4, 10, (.25, 1, .5, .9))
    # victim
    vx, vz, vst, _ = victim_pos(t)
    if vst == 'drown':
        px, py, k = cam.p(vx, 0, vz)
        py -= .15 * k
        pulse = .5 + .5 * math.sin(t * 9)
        s = max(34, k * 1.1)
        if lock:
            s = lerp(s * 3.2, s, sm(lock)) 
        c.set_source_rgba(1, .15, .12, .65 + .35 * pulse); c.set_line_width(3)
        c.rectangle(px - s, py - s * .9, s * 2, s * 1.5); c.stroke()
        c.set_line_width(2); brackets(c, px - s * 1.25, py - s * 1.15, s * 2.5, s * 2.0, s * .35, 3)
        # crosshair
        c.set_line_width(1.2); c.move_to(px - s * 2.6, py - s * .15); c.line_to(px - s * 1.4, py - s * .15); c.move_to(px + s * 1.4, py - s * .15); c.line_to(px + s * 2.6, py - s * .15)
        c.move_to(px, py - s * 2.2); c.line_to(px, py - s * 1.3); c.stroke()
        conf = 0.62 + .35 * sm(lock if lock else 1)
        c.set_source_rgba(.9, .1, .1, .9); c.rectangle(px - s, py - s * .9 - 22, 175, 20); c.fill()
        txt(c, "DROWNING  %.2f" % conf, px - s + 6, py - s * .9 - 7, 14, (1, 1, 1, 1))
        txt(c, "DIST %d m | MOTION: DISTRESS" % int(vz - 6), px - s, py + s * .75 + 16, 11, (1, .5, .45, 1))
    # corners + header
    c.set_source_rgba(.3, 1, .6, .9); brackets(c, 40, BAR + 24, W - 80, H - 2 * BAR - 48, 36, 2)
    txt(c, "%s  |  AI VISION ACTIVE" % cam_name, 58, BAR + 54, 16, (.3, 1, .6, 1))
    if int(t * 2) % 2 == 0:
        c.set_source_rgba(1, .1, .1, 1); c.arc(W - 150, BAR + 49, 6, 0, 6.3); c.fill()
    txt(c, "REC", W - 138, BAR + 55, 16, (1, 1, 1, 1))
    mm = int(t) // 60; ss = int(t) % 60
    txt(c, "04 DEC 2026  17:%02d:%02d  |  PERSONS TRACKED: %d" % (mm + 20, ss, 46), 58, H - BAR - 36, 13, (.3, 1, .6, .9))

def hud_drowning(c, t, alpha=1.0):
    pass

def draw_map(c, t):
    # top-down tactical map
    g = cairo.LinearGradient(0, 0, 0, H); g.add_color_stop_rgb(0, .02, .06, .12); g.add_color_stop_rgb(1, .03, .1, .18)
    c.set_source(g); c.rectangle(0, 0, W, H); c.fill()
    c.set_source_rgba(.3, .7, 1, .08); c.set_line_width(1)
    for gx in range(0, W, 40): c.move_to(gx, 0); c.line_to(gx, H)
    for gy in range(0, H, 40): c.move_to(0, gy); c.line_to(W, gy)
    c.stroke()
    # map transform: world x -60..60 -> 160..1120 ; z 0..110 -> 600..120
    def M(x, z): return 640 + x * 8.2, 620 - z * 4.6
    # sand and sea
    c.set_source_rgba(.85, .7, .4, .22); c.rectangle(M(-60, 0)[0], M(0, SHORE)[1], 984, 620 - M(0, SHORE)[1] + 30); c.fill()
    c.set_source_rgba(.1, .5, .8, .22); c.rectangle(M(-60, 0)[0], M(0, 110)[1], 984, M(0, SHORE)[1] - M(0, 110)[1]); c.fill()
    c.set_source_rgba(.5, .85, 1, .8); c.set_line_width(2)
    c.move_to(M(-60, SHORE)[0], M(0, SHORE)[1]); c.line_to(M(60, SHORE)[0], M(0, SHORE)[1]); c.stroke()
    txt(c, "SEA", M(-58, 100)[0], M(0, 100)[1], 16, (.5, .85, 1, .8))
    txt(c, "BEACH", M(-58, 3)[0], M(0, 3)[1], 16, (1, .85, .5, .8))
    # people dots
    for s in swimmers:
        x = ((s['x'] + s['vx'] * t * 2 + 60) % 120) - 60
        px, py = M(x, s['z']); c.set_source_rgba(.5, 1, .7, .9); c.arc(px, py, 3, 0, 6.3); c.fill()
    for p in sunbathers:
        px, py = M(p['x'], p['z']); c.set_source_rgba(.5, 1, .7, .7); c.arc(px, py, 2.5, 0, 6.3); c.fill()
    # camera cones
    sweep = math.sin(t * 1.3)
    for i, (pxw, pzw) in enumerate(POLES):
        px, py = M(pxw, pzw)
        base = -math.pi / 2 + (0.25 if i == 0 else -0.25)
        for j in range(2):
            a = base + sweep * .12
            c.set_source_rgba(.3, 1, .6, .12); c.move_to(px, py); c.arc(px, py, 560, a - .36, a + .36); c.close_path(); c.fill()
        c.set_source_rgb(.3, 1, .6); c.rectangle(px - 7, py - 7, 14, 14); c.fill()
        txt(c, "CAM-0%d" % (i + 1), px - 24, py + 26, 12, (.3, 1, .6, 1))
    # victim
    vx, vz = VICT
    px, py = M(vx, vz)
    for i in range(3):
        u = ((t * .9 + i / 3) % 1.0)
        c.set_source_rgba(1, .15, .1, .7 * (1 - u)); c.set_line_width(2); c.arc(px, py, 8 + 55 * u, 0, 6.3); c.stroke()
    c.set_source_rgb(1, .2, .15); c.arc(px, py, 7, 0, 6.3); c.fill()
    txt(c, "VICTIM  DETECTED", px + 16, py - 6, 14, (1, .35, .3, 1))
    # dock
    dx, dy = M(*DOCK)
    c.set_source_rgb(1, .65, .1); c.rectangle(dx - 10, dy - 10, 20, 20); c.fill()
    txt(c, "RESCUE-1 DOCK", dx - 30, dy + 28, 12, (1, .75, .3, 1))
    # signal pulses from cams to dock & route
    u = seg(t, 38.6, 41.5)
    for i, (pxw, pzw) in enumerate(POLES):
        ax, ay = M(pxw, pzw)
        # first: camera to victim lock line
        lk = seg(t, 38.0, 39.2)
        c.set_source_rgba(1, .2, .15, .7 * lk); c.set_line_width(1.5); c.set_dash([8, 6])
        c.move_to(ax, ay); c.line_to(ax + (px - ax) * lk, ay + (py - ay) * lk); c.stroke(); c.set_dash([])
    # signal cam->dock
    ax, ay = M(*POLES[0])
    if u > 0:
        c.set_source_rgba(1, .8, .2, .8); c.set_line_width(2); c.set_dash([10, 6], -t * 60)
        c.move_to(ax, ay); c.line_to(ax + (dx - ax) * u, ay + (dy - ay) * u); c.stroke(); c.set_dash([])
        for q in range(4):
            r_ = ((t * 1.5 + q * .25) % 1.0)
            c.set_source_rgba(1, .8, .2, .6 * (1 - r_)); c.set_line_width(2); c.arc(dx, dy, 14 + 80 * r_, 0, 6.3); c.stroke()
    # route
    ru = sm(seg(t, 42.3, 44.8))
    if ru > 0:
        c.set_source_rgba(1, .65, .1, .95); c.set_line_width(4); c.set_dash([14, 8], -t * 50)
        c.move_to(dx, dy); c.line_to(dx + (px - dx) * ru, dy + (py - dy) * ru); c.stroke(); c.set_dash([])
        c.set_source_rgb(1, .65, .1); c.arc(dx + (px - dx) * ru, dy + (py - dy) * ru, 6, 0, 6.3); c.fill()
    # panel texts
    txt(c, "COMMAND LINK  |  AUTONOMOUS MODE", 70, BAR + 50, 18, (.4, .85, 1, 1))
    steps = [(38.2, "[1] AI CONFIRMS: DROWNING (0.97)"), (39.6, "[2] POSITION LOCKED: 76 m FROM SHORE"), (41.0, "[3] ALERT SENT >>> RESCUE-1"), (42.4, "[4] RESCUE-1 ACK  |  ROUTE PLOTTED"), (44.0, "[5] LAUNCH  |  ETA 00:16")]
    for i, (ts, s) in enumerate(steps):
        a = sm(seg(t, ts, ts + .4))
        if a > 0: txt(c, s, 70, BAR + 90 + i * 28, 17, (1, .85 if i < 4 else .6, .4 if i < 4 else .2, a))

def hud_rescue(c, t, scene):
    rx, rz, d, cr, carry, spd = robot_state(t)
    c.set_source_rgba(0, 0, 0, .45); c.rectangle(40, BAR + 20, 330, 118); c.fill()
    c.set_source_rgba(1, .65, .1, 1); c.rectangle(40, BAR + 20, 4, 118); c.fill()
    txt(c, "RESCUE-1  |  AUTONOMOUS", 58, BAR + 46, 15, (1, .75, .3, 1))
    if t < 58:
        dist = max(0.0, math.hypot(VICT[0] - 4 - rx, VICT[1] - rz))
        eta = dist / 7.0
        txt(c, "STATUS  RUSHING TO VICTIM", 58, BAR + 70, 13, (1, 1, 1, .95))
        txt(c, "DIST %3d m   ETA 00:%02d" % (dist, eta), 58, BAR + 92, 13, (1, 1, 1, .95))
        txt(c, "SPEED %2d km/h" % (int(40 * (1 if spd else 0)) + 0), 58, BAR + 114, 13, (1, 1, 1, .95))
    elif t < 68:
        st = "CRADLE DEPLOYED" if t < 62.5 else "LIFTING VICTIM"
        txt(c, "STATUS  " + st, 58, BAR + 70, 13, (1, 1, 1, .95))
        txt(c, "VICTIM CONTACT  OK", 58, BAR + 92, 13, (.4, 1, .6, .95))
        txt(c, "VITALS  RESPONSIVE", 58, BAR + 114, 13, (.4, 1, .6, .95))
    else:
        dist = max(0.0, math.hypot(AMB[0] + 6 - rx, AMB[1] - rz))
        txt(c, "STATUS  RETURNING TO SHORE", 58, BAR + 70, 13, (1, 1, 1, .95))
        txt(c, "DIST %3d m   VICTIM SECURED" % dist, 58, BAR + 92, 13, (.4, 1, .6, .95))
        txt(c, "MEDICS NOTIFIED", 58, BAR + 114, 13, (.4, 1, .6, .95))

# ---------- caption (Arabic) ----------
CAPS = [(0.6, 4.9, "شاطئ هادئ، وناس يستمتعون بالبحر."),
        (5.1, 9.9, "لكن الغرق يحدث في ثوانٍ، وبصمت."),
        (11.8, 15.6, "وفجأة، يبدأ أحدهم بالغرق."),
        (18.0, 21.9, "كاميرات الشاطئ تمسح المكان باستمرار،"),
        (22.0, 26.0, "والذكاء الاصطناعي يلتقط الغريق فورًا."),
        (26.8, 31.4, "وفي اللحظة نفسها، تُرسَل الإشارة إلى روبوت الإنقاذ."),
        (32.2, 38.0, "ينطلق الروبوت بأقصى سرعة، من دون أي تدخل بشري."),
        (41.0, 47.5, "يصل إليه، يرفعه، ويعود به إلى بر الأمان."),
        (49.0, 54.1, "الإسعاف في الانتظار، والحياة تعود إلى الشاطئ.")]
ARF = ImageFont.truetype('/usr/share/fonts/truetype/noto/NotoSansArabic-Bold.ttf', 34)
cap_cache = {}
def caption_img(i):
    if i in cap_cache: return cap_cache[i]
    s = CAPS[i][2]
    size = 34
    while size > 21:
        f = ImageFont.truetype('/usr/share/fonts/truetype/noto/NotoSansArabic-Bold.ttf', size)
        im = Image.new('RGBA', (W, 70), (0, 0, 0, 0)); d = ImageDraw.Draw(im)
        bb = d.textbbox((0, 0), s, font=f, direction='rtl', language='ar')
        if bb[2] - bb[0] <= W - 90: break
        size -= 2
    w = bb[2] - bb[0]
    x = (W - w) // 2 - bb[0]
    y = 12 + (34 - size) // 2
    d.text((x + 2, y + 2), s, font=f, fill=(0, 0, 0, 200), direction='rtl', language='ar')
    d.text((x, y), s, font=f, fill=(255, 255, 255, 255), direction='rtl', language='ar')
    cap_cache[i] = np.array(im).astype(np.float32)
    return cap_cache[i]

TITLE_F = ImageFont.truetype('/usr/share/fonts/truetype/noto/NotoSans-Bold.ttf', 86)
SUB_F = ImageFont.truetype('/usr/share/fonts/truetype/noto/NotoSans-Regular.ttf', 30)
AR_T = ImageFont.truetype('/usr/share/fonts/truetype/noto/NotoSansArabic-Bold.ttf', 44)
AR_SUB = ImageFont.truetype('/usr/share/fonts/truetype/noto/NotoSansArabic-SemiBold.ttf', 30)
def title_layer(lines):
    im = Image.new('RGBA', (W, H), (0, 0, 0, 0)); d = ImageDraw.Draw(im)
    for (s, f, y, col, spacing, ar) in lines:
        if ar: bb = d.textbbox((0, 0), s, font=f, direction='rtl', language='ar')
        else: bb = d.textbbox((0, 0), s, font=f)
        w = bb[2] - bb[0]; x = (W - w) // 2 - bb[0]
        kw = dict(direction='rtl', language='ar') if ar else {}
        d.text((x + 3, y + 3), s, font=f, fill=(0, 0, 0, 170), **kw)
        d.text((x, y), s, font=f, fill=col, **kw)
    return np.array(im).astype(np.float32)
TITLE1 = title_layer([("RESCUE-1", TITLE_F, 120, (255, 255, 255, 255), 0, False), ("روبوت إنقاذ ذاتي بالذكاء الاصطناعي", AR_T, 232, (255, 190, 90, 255), 0, True)])
TITLE2 = title_layer([("RESCUE-1", TITLE_F, 150, (255, 255, 255, 255), 0, False), ("روبوت الإنقاذ الذكي", AR_T, 258, (255, 190, 90, 255), 0, True),
                      ("حياة تُنقذ من دون تدخل بشري", AR_SUB, 330, (255, 255, 255, 255), 0, True)])

def blend(frame, layer, alpha=1.0, y0=0):
    h = layer.shape[0]
    a = layer[:, :, 3:4] / 255.0 * alpha
    region = frame[y0:y0 + h]
    region[:] = region * (1 - a) + layer[:, :, :3] * a

# vignette
yy, xx = np.mgrid[0:H, 0:W].astype(np.float32)
vig = 1 - 0.55 * (((xx - W / 2) / (W / 2)) ** 2 * .6 + ((yy - H / 2) / (H / 2)) ** 2 * .6)
vig = np.clip(vig, .35, 1)[:, :, None]
nrng = np.random.default_rng(1)

# ---------- main frame ----------
def render_frame(t, surf, c):
    ot = warp(t)
    cam, mood, sc = cam_for(ot)
    c.set_operator(cairo.OPERATOR_SOURCE); c.set_source_rgb(0, 0, 0); c.paint(); c.set_operator(cairo.OPERATOR_OVER)
    coll = []
    if sc == 'E':
        draw_map(c, ot)
    else:
        draw_world(c, cam, ot, mood, collect=coll if sc.startswith('D') else None)
        if sc.startswith('D'):
            tint_surface(surf, 'pov', ot)
            if sc == 'D1':
                lock = seg(ot, 26.4, 28.2)
                ai_overlay(c, cam, ot, coll, "CAM-01 NORTH POLE", True, lock)
                if ot > 28.3:
                    c.set_source_rgba(1, .1, .1, .9); c.rectangle(W / 2 - 230, H - BAR - 80, 460, 34); c.fill()
                    txt(c, "ALERT: DROWNING DETECTED", W / 2, H - BAR - 56, 20, (1, 1, 1, 1), align='c')
            else:
                ai_overlay(c, cam, ot, coll, "CAM-02 SOUTH POLE", True, 1.0)
                txt(c, "CAM-02 CONFIRMS  |  2/2 CAMERAS", W / 2, H - BAR - 56, 18, (1, .6, .5, 1), align='c')
        if sc in ('F', 'G', 'H'):
            hud_rescue(c, ot, sc)
        if sc == 'C':
            vx, vz, *_ = victim_pos(ot)
            px, py, k = cam.p(vx, 0, vz)
            u = (ot * 1.1) % 1.0
            c.set_source_rgba(1, .2, .15, .8 * (1 - u)); c.set_line_width(3)
            c.arc(px, py - k * .3, k * (.8 + 2.2 * u), 0, 6.3); c.stroke()
    surf.flush()
    a = np.frombuffer(surf.get_data(), dtype=np.uint8).reshape(H, surf.get_stride() // 4, 4)[:, :W, :]
    fr = a[:, :, [2, 1, 0]].astype(np.float32)
    if sc in ('C', 'F', 'G', 'H'):
        fr = fr * np.array([1.04, .97, .94])
    fr *= vig
    # title cards (new timeline)
    if t < 5.4:
        al = sm(seg(t, 0.5, 1.5)) * (1 - sm(seg(t, 4.2, 5.2)))
        blend(fr, TITLE1, al)
    if t >= 55.2:
        al = sm(seg(t, 55.6, 56.8))
        fr *= (1 - .58 * al)
        blend(fr, TITLE2, al * (1 - sm(seg(t, 61.7, 62.5))))
    fr += nrng.normal(0, 4.5, (H, W, 1)).astype(np.float32)
    fr[:BAR] = 0; fr[H - BAR:] = 0
    for i, (a0, a1, s) in enumerate(CAPS):
        if a0 <= t <= a1:
            al = sm(seg(t, a0, a0 + .4)) * (1 - sm(seg(t, a1 - .4, a1)))
            blend(fr, caption_img(i), al, H - BAR + 8)
    fade = sm(seg(t, 0, .8)) * (1 - sm(seg(t, DUR - 0.7, DUR)))
    fr *= fade
    for ct in (5.5, 11.5, 17.5, 21.5, 26.5, 31.0, 40.5, 48.5, 55.0):
        d = t - ct
        if 0 <= d < .25: fr += 40 * (1 - d / .25)
    return np.clip(fr, 0, 255).astype(np.uint8)

if __name__ == '__main__':
    mode = sys.argv[1]
    surf = cairo.ImageSurface(cairo.FORMAT_ARGB32, W, H); c = cairo.Context(surf)
    if mode == 'still':
        from PIL import Image as I
        for tt in sys.argv[2:]:
            f = render_frame(float(tt), surf, c)
            I.fromarray(f).save('/tmp/still_%s.png' % tt)
    else:
        a0, a1 = int(sys.argv[2]), int(sys.argv[3])
        out = open(sys.argv[4], 'wb')
        for i in range(a0, a1):
            nrng = np.random.default_rng(i)
            out.write(render_frame(i / FPS, surf, c).tobytes())
        out.close()
