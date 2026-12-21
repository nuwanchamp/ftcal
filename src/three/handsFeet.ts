import * as THREE from 'three';
import { FOOT_ANATOMY, HAND_ANATOMY, type FootAnatomy, type HandAnatomy } from './handFootAnatomy';
import { ellipsoidSdf, meshSdf, smoothUnion, taperedCapsuleSdf, type Sdf } from './extremityShells';

/**
 * Smooth, posable mannequin hands and feet shaped around the real hand and foot bones
 * (handFootAnatomy.ts), in muscles.glb units. The left side (+x) is built and measured; the
 * right side is its mirror image (the skeleton is symmetric to well under a millimetre).
 *
 * Every finger has three bones. A single grip value poses them all: 0 = flat hand (palm on
 * the floor), GRIP_RELAXED = the relaxed rest pose the mesh is built in, 1 = wrapped round a
 * bar. A round "ball" at the wrist (and ankle) pivot fills the joint, so the rigid hand or foot
 * can bend under the white wrist (ankle) band without opening a gap.
 */

type V3 = [number, number, number];
export type Side = 'L' | 'R';
export const DIGITS = ['thumb', 'index', 'middle', 'ring', 'little'] as const;
export type Digit = (typeof DIGITS)[number];
const FINGERS = ['index', 'middle', 'ring', 'little'] as const;

/** Grip value the hand mesh is modelled in (the skeleton's relaxed hand) */
export const GRIP_RELAXED = 0.28;
/** Number of forearm twist bones between the elbow and the wrist */
export const TWIST_SEGMENTS = 6;
/** Bar radius (muscles.glb units) the full grip is shaped for: ~19 mm */
const GRIP_BAR_RADIUS = 0.07;

/** Soft tissue over each finger bone: metacarpal, proximal, middle, distal */
const FINGER_SOFT = [0.022, 0.017, 0.0155, 0.0145];
/** Soft tissue over the thumb bones: metacarpal, proximal, distal */
const THUMB_SOFT = [0.024, 0.018, 0.016];
/** Full-grip flexion (rad) of each finger joint: MCP, PIP, DIP */
const FINGER_GRIP = [1.05, 1.5, 0.92];
/** Full-grip flexion (rad) of the thumb: CMC, MCP, IP */
const THUMB_GRIP = [0.3, 0.55, 0.75];

export const boneName = {
  twist: (side: Side, k: number) => `forearm${side}${k}`,
  digit: (digit: Digit, side: Side, j: number) => `${digit}${side}${j}`,
};

const vec = (p: V3) => new THREE.Vector3(p[0], p[1], p[2]);
const mirrorP = (p: V3): V3 => [-p[0], p[1], p[2]];

function mirrorHand(h: HandAnatomy): HandAnatomy {
  const chain = (c: HandAnatomy['thumb']) => ({ points: c.points.map(mirrorP), radii: c.radii.slice() });
  return {
    thumb: chain(h.thumb),
    index: chain(h.index),
    middle: chain(h.middle),
    ring: chain(h.ring),
    little: chain(h.little),
    wrist: mirrorP(h.wrist),
    carpals: Object.fromEntries(Object.entries(h.carpals).map(([k, p]) => [k, mirrorP(p)])),
  };
}

function mirrorFoot(f: FootAnatomy): FootAnatomy {
  const chain = (c: FootAnatomy['big']) => ({ points: c.points.map(mirrorP), radii: c.radii.slice() });
  return {
    big: chain(f.big),
    second: chain(f.second),
    third: chain(f.third),
    fourth: chain(f.fourth),
    little: chain(f.little),
    calcaneus: { centre: mirrorP(f.calcaneus.centre), min: mirrorP(f.calcaneus.min), max: mirrorP(f.calcaneus.max) },
    talus: mirrorP(f.talus),
    navicular: mirrorP(f.navicular),
    cuboid: mirrorP(f.cuboid),
    sesamoids: mirrorP(f.sesamoids),
    medialMalleolus: mirrorP(f.medialMalleolus),
    lateralMalleolus: mirrorP(f.lateralMalleolus),
  };
}

/** Hand and foot bone data per side, the right side mirrored from the left */
export const HAND: Record<Side, HandAnatomy> = { L: HAND_ANATOMY.L, R: mirrorHand(HAND_ANATOMY.L) };
export const FOOT: Record<Side, FootAnatomy> = { L: FOOT_ANATOMY.L, R: mirrorFoot(FOOT_ANATOMY.L) };

interface DigitKinematics {
  /** Pivot of each of the digit's three bones (fingers: MCP, PIP, DIP; thumb: CMC, MCP, IP) */
  pivots: THREE.Vector3[];
  /** Axis (rest frame) and angle each bone turns by from the rest pose to the flat hand */
  flatAxes: THREE.Vector3[];
  flat: number[];
  /** … and from the rest pose to the full grip */
  gripAxes: THREE.Vector3[];
  grip: number[];
}

/** How one hand is posed, all in muscles.glb rest coordinates */
export interface HandKinematics {
  side: Side;
  wrist: THREE.Vector3;
  /** Hand frame: u along the middle metacarpal, n out of the palm, a = n × u across it */
  u: THREE.Vector3;
  n: THREE.Vector3;
  a: THREE.Vector3;
  digits: Record<Digit, DigitKinematics>;
  /** Centre of the bar held in a full grip, relative to the wrist pivot */
  gripCentre: THREE.Vector3;
}

const _q = new THREE.Quaternion();

/** Grip value of a hand resting flat on the floor (fingers almost straight) */
export const GRIP_FLOOR = 0.06;
/** Past 1 the fingers keep curling into the palm: a closed fist with nothing to hold */
export const GRIP_FIST = 1.3;

/** Local rotation of a finger bone for grip value c */
export function digitRotation(k: DigitKinematics, j: number, c: number, out: THREE.Quaternion): THREE.Quaternion {
  if (c < GRIP_RELAXED) return out.setFromAxisAngle(k.flatAxes[j], k.flat[j] * (1 - c / GRIP_RELAXED));
  return out.setFromAxisAngle(k.gripAxes[j], (k.grip[j] * (c - GRIP_RELAXED)) / (1 - GRIP_RELAXED));
}

/** Rest → posed transform of every digit bone for grip value c (relative to the wrist bone) */
export function digitMatrices(kin: HandKinematics, c: number): Record<Digit, THREE.Matrix4[]> {
  const out = {} as Record<Digit, THREE.Matrix4[]>;
  const t = new THREE.Matrix4();
  for (const d of DIGITS) {
    const k = kin.digits[d];
    let parent = new THREE.Matrix4();
    out[d] = k.pivots.map((p, j) => {
      digitRotation(k, j, c, _q);
      // M = parent · T(p) · R · T(-p)
      const m = parent.clone().multiply(t.makeTranslation(p.x, p.y, p.z));
      m.multiply(new THREE.Matrix4().makeRotationFromQuaternion(_q));
      m.multiply(t.makeTranslation(-p.x, -p.y, -p.z));
      parent = m;
      return m;
    });
  }
  return out;
}

function signedAngle(a: THREE.Vector3, b: THREE.Vector3, axis: THREE.Vector3): number {
  const cross = new THREE.Vector3().crossVectors(a, b);
  return Math.atan2(cross.dot(axis), a.dot(b));
}

function segmentDistance(p: THREE.Vector3, a: THREE.Vector3, b: THREE.Vector3): number {
  const ab = new THREE.Vector3().subVectors(b, a);
  const t = THREE.MathUtils.clamp(new THREE.Vector3().subVectors(p, a).dot(ab) / ab.lengthSq(), 0, 1);
  return p.distanceTo(ab.multiplyScalar(t).add(a));
}

export function handKinematics(side: Side): HandKinematics {
  const h = HAND[side];
  const P = (d: Digit) => h[d].points.map(vec);
  const wrist = vec(h.wrist);
  const mid = P('middle');
  const u = mid[1].clone().sub(wrist).normalize();
  const n = mid[4].clone().sub(mid[1]);
  n.addScaledVector(u, -n.dot(u)).normalize();
  const a = new THREE.Vector3().crossVectors(n, u).normalize();
  const towardThumb = a.clone().multiplyScalar(Math.sign(vec(h.thumb.points[1]).sub(mid[1]).dot(a)));

  const digits = {} as Record<Digit, DigitKinematics>;
  for (const f of FINGERS) {
    const pts = P(f);
    const dirs = pts.slice(1).map((p, i) => p.clone().sub(pts[i]).normalize());
    // The finger's own flexion axis from its relaxed curl (all joints flex in one plane)
    const axis = new THREE.Vector3();
    for (let j = 0; j < 3; j++) axis.add(new THREE.Vector3().crossVectors(dirs[j], dirs[j + 1]));
    if (axis.length() < 0.05) axis.crossVectors(u, n);
    axis.normalize();
    const rest = [0, 1, 2].map((j) => signedAngle(dirs[j], dirs[j + 1], axis));
    digits[f] = {
      pivots: [pts[1], pts[2], pts[3]],
      flatAxes: [axis, axis, axis],
      flat: rest.map((r) => -r),
      gripAxes: [axis, axis, axis],
      grip: rest.map((r, j) => FINGER_GRIP[j] - r),
    };
  }

  // Thumb: flattens back into the plane of the palm, and wraps round the bar towards the
  // fingers (palmar and across the palm)
  const tp = P('thumb');
  const tdirs = tp.slice(1).map((p, i) => p.clone().sub(tp[i]).normalize());
  const wrapDir = n.clone().multiplyScalar(0.8).addScaledVector(towardThumb, -0.6).normalize();
  const flatAxes = tdirs.map((d) => new THREE.Vector3().crossVectors(d, n).normalize());
  const gripAxes = tdirs.map((d) => new THREE.Vector3().crossVectors(d, wrapDir).normalize());
  // CMC angle that brings the thumb tip level with the finger knuckles (palm side)
  const knuckles = FINGERS.map((f) => P(f)[1]).reduce((s, p) => s.add(p), new THREE.Vector3()).divideScalar(4);
  let flatCmc = 0;
  let best = Infinity;
  for (let ang = -0.9; ang <= 0.001; ang += 0.01) {
    _q.setFromAxisAngle(flatAxes[0], ang);
    const tip = tp[3].clone().sub(tp[0]).applyQuaternion(_q).add(tp[0]);
    const err = Math.abs(tip.sub(knuckles).dot(n) - 0.005);
    if (err < best) {
      best = err;
      flatCmc = ang;
    }
  }
  digits.thumb = {
    pivots: [tp[0], tp[1], tp[2]],
    flatAxes,
    flat: [flatCmc, -0.12, -0.1],
    gripAxes,
    grip: THUMB_GRIP.slice(),
  };

  const kin: HandKinematics = { side, wrist, u, n, a, digits, gripCentre: new THREE.Vector3() };

  // Bar centre of the full grip: the point whose distance to the palm and to the middle and
  // ring fingers' bones best matches bar radius + finger thickness
  const m = digitMatrices(kin, 1);
  const segs: Array<[THREE.Vector3, THREE.Vector3, number]> = [];
  for (const f of ['middle', 'ring'] as const) {
    const pts = P(f).map((p, i) => (i <= 1 ? p.clone() : p.clone().applyMatrix4(m[f][Math.min(2, i - 2)])));
    const r = h[f].radii;
    segs.push([pts[0], pts[1], r[0] + FINGER_SOFT[0]]);
    for (let j = 1; j <= 3; j++) segs.push([pts[j], pts[j + 1], r[j] + FINGER_SOFT[j]]);
  }
  const knuckle = mid[1];
  let bestC = knuckle.clone();
  best = Infinity;
  const c = new THREE.Vector3();
  for (let su = -0.3; su <= 0.15; su += 0.003) {
    for (let sn = 0; sn <= 0.3; sn += 0.003) {
      c.copy(knuckle).addScaledVector(u, su).addScaledVector(n, sn);
      let err = 0;
      for (const [s0, s1, r] of segs) {
        const e = segmentDistance(c, s0, s1) - (GRIP_BAR_RADIUS + r);
        // Penetrating the fingers costs more than a loose wrap
        err += e < 0 ? 4 * e * e : e * e;
      }
      if (err < best) {
        best = err;
        bestC = c.clone();
      }
    }
  }
  kin.gripCentre.copy(bestC).sub(wrist);
  return kin;
}

/** Ellipsoid with arbitrary (orthonormal) axes */
function orientedEllipsoidSdf(
  centre: THREE.Vector3,
  axes: [THREE.Vector3, THREE.Vector3, THREE.Vector3],
  radii: V3,
): Sdf {
  const [e0, e1, e2] = axes;
  const unit = ellipsoidSdf(0, 0, 0, radii[0], radii[1], radii[2]);
  return (x, y, z) => {
    const dx = x - centre.x;
    const dy = y - centre.y;
    const dz = z - centre.z;
    return unit(
      dx * e0.x + dy * e0.y + dz * e0.z,
      dx * e1.x + dy * e1.y + dz * e1.z,
      dx * e2.x + dy * e2.y + dz * e2.z,
    );
  };
}

const arr = (v: THREE.Vector3): V3 => [v.x, v.y, v.z];

/** A band (or ball) round a limb: frame, centre and size in muscles.glb units */
export interface BandShape {
  centre: THREE.Vector3;
  /** Along the limb (towards the hand / foot) and across it */
  axis: THREE.Vector3;
  e1: THREE.Vector3;
  e2: THREE.Vector3;
  /** Semi-axes across the limb and half length along it */
  r1: number;
  r2: number;
  halfLength: number;
}

/**
 * Fits a band round the limb surfaces that cross the plane at `centre`: every vertex within
 * the band's length sets its extent, so tendons stay inside it.
 */
export function fitBand(
  points: ArrayLike<number>,
  pivot: THREE.Vector3,
  axis: THREE.Vector3,
  e2Hint: THREE.Vector3,
  offset: number,
  halfLength: number,
  margin: number,
  maxRadius: number,
): BandShape {
  const e2 = e2Hint.clone().addScaledVector(axis, -e2Hint.dot(axis)).normalize();
  const e1 = new THREE.Vector3().crossVectors(axis, e2).normalize();
  const centre = pivot.clone().addScaledVector(axis, offset);
  let lo1 = 0;
  let hi1 = 0;
  let lo2 = 0;
  let hi2 = 0;
  const p = new THREE.Vector3();
  const inside: number[] = [];
  for (let i = 0; i < points.length; i += 3) {
    p.set(points[i], points[i + 1], points[i + 2]).sub(centre);
    if (Math.abs(p.dot(axis)) > halfLength) continue;
    const x1 = p.dot(e1);
    const x2 = p.dot(e2);
    if (Math.hypot(x1, x2) > maxRadius) continue;
    inside.push(x1, x2);
    lo1 = Math.min(lo1, x1);
    hi1 = Math.max(hi1, x1);
    lo2 = Math.min(lo2, x2);
    hi2 = Math.max(hi2, x2);
  }
  // The ellipse through the box's sides misses its corners: grow it until every point is in
  const c1 = (lo1 + hi1) / 2;
  const c2 = (lo2 + hi2) / 2;
  const a1 = Math.max((hi1 - lo1) / 2, 1e-4);
  const a2 = Math.max((hi2 - lo2) / 2, 1e-4);
  let grow = 1;
  for (let i = 0; i < inside.length; i += 2) {
    grow = Math.max(grow, Math.hypot((inside[i] - c1) / a1, (inside[i + 1] - c2) / a2));
  }
  centre.addScaledVector(e1, c1).addScaledVector(e2, c2);
  return {
    centre,
    axis: axis.clone(),
    e1,
    e2,
    r1: a1 * grow + margin,
    r2: a2 * grow + margin,
    halfLength,
  };
}

/** Rounded elliptic cylinder */
function bandSdf(b: BandShape, rounding: number): Sdf {
  const { centre: c, axis: ax, e1, e2, r1, r2, halfLength } = b;
  return (x, y, z) => {
    const dx = x - c.x;
    const dy = y - c.y;
    const dz = z - c.z;
    const s = dx * ax.x + dy * ax.y + dz * ax.z;
    const x1 = dx * e1.x + dy * e1.y + dz * e1.z;
    const x2 = dx * e2.x + dy * e2.y + dz * e2.z;
    const dRad = (Math.hypot(x1 / r1, x2 / r2) - 1) * Math.min(r1, r2) + rounding;
    const dAx = Math.abs(s) - halfLength + rounding;
    return Math.min(Math.max(dRad, dAx), 0) + Math.hypot(Math.max(dRad, 0), Math.max(dAx, 0)) - rounding;
  };
}

export function buildBand(b: BandShape): THREE.BufferGeometry | null {
  const ext = Math.max(b.r1, b.r2, b.halfLength) + 0.03;
  return meshSdf(
    bandSdf(b, 0.012),
    b.centre.clone().subScalar(ext),
    b.centre.clone().addScalar(ext),
    0.0055,
    0,
    3,
  );
}

/** Ball at a joint pivot, round in the plane the joint bends in so it turns in place */
function jointBallSdf(pivot: THREE.Vector3, lateral: THREE.Vector3, rLateral: number, rBend: number): Sdf {
  return (x, y, z) => {
    const dx = x - pivot.x;
    const dy = y - pivot.y;
    const dz = z - pivot.z;
    const l = dx * lateral.x + dy * lateral.y + dz * lateral.z;
    const b2 = Math.max(0, dx * dx + dy * dy + dz * dz - l * l);
    return (Math.hypot(l / rLateral, Math.sqrt(b2) / rBend) - 1) * Math.min(rLateral, rBend);
  };
}

function boundsOf(points: THREE.Vector3[], pad: number): [THREE.Vector3, THREE.Vector3] {
  const box = new THREE.Box3().setFromPoints(points);
  return [box.min.subScalar(pad), box.max.addScalar(pad)];
}

/** Mirror a mesh to the other side of the body (x → -x) */
export function mirrorGeometry(geo: THREE.BufferGeometry): THREE.BufferGeometry {
  const out = geo.clone();
  out.scale(-1, 1, 1);
  const index = out.index;
  if (index) {
    const a = index.array as Uint32Array | Uint16Array;
    for (let i = 0; i < a.length; i += 3) {
      const t = a[i + 1];
      a[i + 1] = a[i + 2];
      a[i + 2] = t;
    }
    index.needsUpdate = true;
  }
  out.computeVertexNormals();
  return out;
}

/** Smooth left hand in its relaxed rest pose, with a ball at the wrist pivot */
export function buildHand(kin: HandKinematics, wristBall: { rLateral: number; rBend: number }): THREE.BufferGeometry | null {
  const h = HAND[kin.side];
  const { u, n, a } = kin;
  const parts: Sdf[] = [];
  const fingers: Sdf[] = [];
  const all: THREE.Vector3[] = [kin.wrist];
  const capsule = (p0: THREE.Vector3, p1: THREE.Vector3, r0: number, r1: number) =>
    taperedCapsuleSdf(arr(p0), arr(p1), r0, r1);

  for (const f of FINGERS) {
    const pts = h[f].points.map(vec);
    const r = h[f].radii;
    all.push(...pts);
    const rad = (j: number) => r[j] + FINGER_SOFT[j];
    // Metacarpal: part of the palm
    parts.push(capsule(pts[0], pts[1], rad(0), rad(0) * 0.9 + rad(1) * 0.1));
    fingers.push(
      smoothUnion(
        0.008,
        capsule(pts[1], pts[2], rad(1), rad(2)),
        capsule(pts[2], pts[3], rad(2), rad(3)),
        capsule(pts[3], pts[4], rad(3), rad(3) * 0.94),
      ),
    );
  }
  const tp = h.thumb.points.map(vec);
  const tr = h.thumb.radii;
  all.push(...tp);
  const thumb = smoothUnion(
    0.01,
    capsule(tp[0], tp[1], tr[0] + THUMB_SOFT[0], tr[1] + THUMB_SOFT[1]),
    capsule(tp[1], tp[2], tr[1] + THUMB_SOFT[1], tr[2] + THUMB_SOFT[2]),
    capsule(tp[2], tp[3], tr[2] + THUMB_SOFT[2], (tr[2] + THUMB_SOFT[2]) * 0.92),
  );

  const P = (f: (typeof FINGERS)[number], i: number) => vec(h[f].points[i]);
  const metaMid = FINGERS.map((f) => P(f, 0).add(P(f, 1)).multiplyScalar(0.5))
    .reduce((s, p) => s.add(p), new THREE.Vector3())
    .divideScalar(4);
  const palmWidth = P('index', 1).distanceTo(P('little', 1));
  const towardThumb = a.clone().multiplyScalar(Math.sign(tp[1].clone().sub(P('middle', 1)).dot(a)));
  // Palm pad, thenar (thumb) and hypothenar (little finger) eminences on the palm side
  parts.push(
    orientedEllipsoidSdf(metaMid.clone().addScaledVector(n, 0.012), [a, u, n], [palmWidth / 2 + 0.012, 0.12, 0.04]),
  );
  const thumbAxis = tp[1].clone().sub(tp[0]).normalize();
  const thenarAcross = new THREE.Vector3().crossVectors(thumbAxis, n).normalize();
  const thenarN = new THREE.Vector3().crossVectors(thenarAcross, thumbAxis).normalize();
  parts.push(
    orientedEllipsoidSdf(
      tp[0].clone().lerp(tp[1], 0.42).addScaledVector(n, 0.016).addScaledVector(towardThumb, -0.012),
      [thumbAxis, thenarAcross, thenarN],
      [tp[0].distanceTo(tp[1]) * 0.55 + 0.02, 0.05, 0.042],
    ),
  );
  const littleAxis = P('little', 1).sub(P('little', 0)).normalize();
  const hypoAcross = new THREE.Vector3().crossVectors(littleAxis, n).normalize();
  const hypoN = new THREE.Vector3().crossVectors(hypoAcross, littleAxis).normalize();
  parts.push(
    orientedEllipsoidSdf(
      P('little', 0).lerp(P('little', 1), 0.4).addScaledVector(n, 0.014).addScaledVector(towardThumb, -0.01),
      [littleAxis, hypoAcross, hypoN],
      [0.11, 0.036, 0.036],
    ),
  );
  // Carpus and the wrist ball
  const carpals = Object.values(h.carpals).map(vec);
  const carpus = carpals.reduce((s, p) => s.add(p), new THREE.Vector3()).divideScalar(carpals.length);
  parts.push(orientedEllipsoidSdf(carpus, [a, u, n], [0.085, 0.07, 0.052]));
  parts.push(jointBallSdf(kin.wrist, a, wristBall.rLateral, wristBall.rBend));

  const sdf = smoothUnion(0.022, smoothUnion(0.03, ...parts), thumb, smoothUnion(0.004, ...fingers));
  all.push(kin.wrist.clone().addScaledVector(u, -wristBall.rBend));
  const [min, max] = boundsOf(all, 0.075);
  return meshSdf(sdf, min, max, 0.0055, 0, 4);
}

/** Smooth left foot with a flat sole at `soleY` and a ball at the ankle pivot */
export function buildFoot(
  side: Side,
  anklePivot: THREE.Vector3,
  ankleBall: { rLateral: number; rBend: number },
  soleY: number,
): THREE.BufferGeometry | null {
  const f = FOOT[side];
  const s = side === 'L' ? 1 : -1;
  const body: Sdf[] = [];
  const toes: Sdf[] = [];
  const all: THREE.Vector3[] = [anklePivot];
  const capsule = (p0: THREE.Vector3, p1: THREE.Vector3, r0: number, r1: number) =>
    taperedCapsuleSdf(arr(p0), arr(p1), r0, r1);

  for (const t of ['big', 'second', 'third', 'fourth', 'little'] as const) {
    const pts = f[t].points.map(vec);
    const r = f[t].radii;
    all.push(...pts);
    const soft = t === 'big' ? 0.021 : 0.017;
    // Metatarsal: thick plantar tissue under the head carries the forefoot
    body.push(capsule(pts[0], pts[1], r[0] + 0.03, r[0] + 0.024));
    const segs: Sdf[] = [];
    for (let j = 1; j < pts.length - 1; j++) {
      const r0 = r[j] + soft;
      const r1 = j + 1 < r.length ? r[j + 1] + soft : r0 * 0.92;
      segs.push(capsule(pts[j], pts[j + 1], r0, r1));
    }
    toes.push(smoothUnion(0.008, ...segs));
  }
  const calc = f.calcaneus;
  const heel = vec([calc.centre[0], calc.min[1] + 0.078, calc.min[2] + 0.088]);
  body.push(ellipsoidSdf(heel.x, heel.y, heel.z, 0.078, 0.088, 0.1));
  body.push(ellipsoidSdf(calc.centre[0], calc.centre[1], calc.centre[2], 0.08, 0.072, 0.13));
  body.push(ellipsoidSdf(f.talus[0], f.talus[1], f.talus[2], 0.075, 0.07, 0.085));
  body.push(ellipsoidSdf(f.navicular[0], f.navicular[1], f.navicular[2], 0.068, 0.058, 0.065));
  body.push(ellipsoidSdf(f.cuboid[0], f.cuboid[1], f.cuboid[2], 0.062, 0.055, 0.065));
  // Lateral border of the sole: heel to the fifth metatarsal head
  const fifthHead = vec(f.little.points[1]);
  body.push(capsule(heel.clone().add(new THREE.Vector3(s * 0.04, -0.035, 0.06)), fifthHead.setY(fifthHead.y - 0.012), 0.045, 0.036));
  body.push(jointBallSdf(anklePivot, new THREE.Vector3(1, 0, 0), ankleBall.rLateral, ankleBall.rBend));

  const foot = smoothUnion(0.022, smoothUnion(0.05, ...body), smoothUnion(0.006, ...toes));
  // Flat sole: smooth intersection with the floor plane
  const k = 0.014;
  const sdf: Sdf = (x, y, z) => {
    const a = foot(x, y, z);
    const b = soleY - y;
    const hh = Math.max(k - Math.abs(a - b), 0) / k;
    return Math.max(a, b) + hh * hh * k * 0.25;
  };
  all.push(heel, anklePivot.clone().add(new THREE.Vector3(0, ankleBall.rBend, 0)));
  const [min, max] = boundsOf(all, 0.08);
  min.y = Math.max(min.y, soleY - 0.02);
  return meshSdf(sdf, min, max, 0.0065, 0, 4);
}

/** Bony bumps of the ankle (malleoli) on the shin */
export function buildMalleoli(side: Side): THREE.BufferGeometry | null {
  const f = FOOT[side];
  const med = vec(f.medialMalleolus);
  const lat = vec(f.lateralMalleolus);
  const sdf = smoothUnion(
    0.01,
    ellipsoidSdf(med.x, med.y, med.z, 0.034, 0.05, 0.038),
    ellipsoidSdf(lat.x, lat.y, lat.z, 0.03, 0.055, 0.034),
  );
  const [min, max] = boundsOf([med, lat], 0.08);
  return meshSdf(sdf, min, max, 0.005, 0, 3);
}

/**
 * Skin weights of the hand mesh: each vertex follows the bone of the digit segment it is
 * closest to, blended across the joints at both ends. Palm and wrist ride on the wrist bone.
 * Smooth the result over the mesh afterwards (the web between digits).
 */
export function handWeights(
  geo: THREE.BufferGeometry,
  kin: HandKinematics,
  boneIndex: (name: string) => number,
  wristBone: number,
): void {
  const h = HAND[kin.side];
  const pos = geo.attributes.position as THREE.BufferAttribute;
  const idx = new Uint16Array(pos.count * 4);
  const wts = new Float32Array(pos.count * 4);
  interface Seg {
    a: THREE.Vector3;
    ab: THREE.Vector3;
    len: number;
    r: number;
    bone: number;
    /** Bones across the joints at the segment's start and end (-1: none) */
    prev: number;
    next: number;
    /** Blend half-width at each joint, and how far past the start joint the first blend sits */
    width: number;
    startShift: number;
  }
  const segs: Seg[] = [];
  for (const d of DIGITS) {
    const pts = h[d].points.map(vec);
    const soft = d === 'thumb' ? THUMB_SOFT : FINGER_SOFT;
    const digitBones = [1, 2, 3].map((j) => boneIndex(boneName.digit(d, kin.side, j)));
    // Thumb segments: metacarpal, proximal, distal; fingers add the metacarpal on the wrist
    const bones = d === 'thumb' ? digitBones : [wristBone, ...digitBones];
    for (let i = 0; i < pts.length - 1; i++) {
      const r = h[d].radii[i] + soft[i];
      const ab = pts[i + 1].clone().sub(pts[i]);
      const thenar = d === 'thumb' && i === 0;
      segs.push({
        a: pts[i],
        ab,
        len: ab.length(),
        r,
        bone: bones[i],
        prev: i === 0 ? (d === 'thumb' ? wristBone : -1) : bones[i - 1],
        next: i + 1 < bones.length ? bones[i + 1] : -1,
        // The thenar eminence bends gently with the thumb metacarpal
        width: thenar ? 0.07 : r * 0.6,
        startShift: thenar ? 0.04 : 0,
      });
    }
  }
  const p = new THREE.Vector3();
  for (let v = 0; v < pos.count; v++) {
    p.fromBufferAttribute(pos, v);
    let best: Seg | null = null;
    let bestD = Infinity;
    let bestT = 0;
    for (const s of segs) {
      const t = _tmp.subVectors(p, s.a).dot(s.ab) / (s.len * s.len);
      const tc = THREE.MathUtils.clamp(t, 0, 1);
      const dist = p.distanceTo(_tmp.copy(s.ab).multiplyScalar(tc).add(s.a)) - s.r;
      if (dist < bestD) {
        bestD = dist;
        best = s;
        bestT = t;
      }
    }
    let wPrev = 0;
    let wNext = 0;
    let self = wristBone;
    let prev = wristBone;
    let next = wristBone;
    if (best && bestD < 0.06) {
      const along = bestT * best.len;
      self = best.bone;
      if (best.prev >= 0) {
        prev = best.prev;
        wPrev = 1 - THREE.MathUtils.smoothstep(along - best.startShift, -best.width, best.width);
      }
      if (best.next >= 0) {
        next = best.next;
        wNext = 1 - THREE.MathUtils.smoothstep(best.len - along, -best.width, best.width);
      }
      const total = wPrev + wNext;
      if (total > 1) {
        wPrev /= total;
        wNext /= total;
      }
    }
    idx[v * 4] = self;
    idx[v * 4 + 1] = prev;
    idx[v * 4 + 2] = next;
    wts[v * 4] = 1 - wPrev - wNext;
    wts[v * 4 + 1] = wPrev;
    wts[v * 4 + 2] = wNext;
  }
  geo.setAttribute('skinIndex', new THREE.Uint16BufferAttribute(idx, 4));
  geo.setAttribute('skinWeight', new THREE.Float32BufferAttribute(wts, 4));
}
const _tmp = new THREE.Vector3();

/** Posed hand vertex positions for grip value c (rest coordinates, wrist bone fixed) */
export function poseHandPoints(
  geo: THREE.BufferGeometry,
  kin: HandKinematics,
  c: number,
  boneIndex: (name: string) => number,
  visit: (x: number, y: number, z: number) => void,
  stride = 2,
): void {
  const mats = digitMatrices(kin, c);
  const byBone = new Map<number, THREE.Matrix4>();
  for (const d of DIGITS) {
    mats[d].forEach((m, j) => byBone.set(boneIndex(boneName.digit(d, kin.side, j + 1)), m));
  }
  const pos = geo.attributes.position as THREE.BufferAttribute;
  const si = geo.attributes.skinIndex as THREE.BufferAttribute;
  const sw = geo.attributes.skinWeight as THREE.BufferAttribute;
  const p = new THREE.Vector3();
  const q = new THREE.Vector3();
  const acc = new THREE.Vector3();
  for (let v = 0; v < pos.count; v += stride) {
    p.fromBufferAttribute(pos, v);
    acc.set(0, 0, 0);
    for (let k = 0; k < 4; k++) {
      const w = sw.getComponent(v, k);
      if (w <= 0) continue;
      const m = byBone.get(si.getComponent(v, k));
      q.copy(p);
      if (m) q.applyMatrix4(m);
      acc.addScaledVector(q, w);
    }
    visit(acc.x, acc.y, acc.z);
  }
}

/** Twist bone weights of a forearm point: position t along elbow → wrist in TWIST_SEGMENTS steps */
export function twistBlend(t: number): { i0: number; i1: number; f: number } {
  const k = THREE.MathUtils.clamp(t, 0, 1) * TWIST_SEGMENTS;
  const i0 = Math.min(TWIST_SEGMENTS - 1, Math.floor(k));
  return { i0, i1: i0 + 1, f: k - i0 };
}
