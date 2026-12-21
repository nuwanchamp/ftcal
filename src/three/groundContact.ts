import * as THREE from 'three';
import type { ExerciseAnimationId } from '../types/anatomy';
import type { HandPoser, HumanoidJoints } from './realMuscleRig';

/** Bone-local contact probe points (rest-pose geometry extremes), keyed by joint name. */
export type ContactProbes = Partial<Record<keyof HumanoidJoints, Float32Array>>;

type JointKey = Exclude<keyof HumanoidJoints, 'root'>;

/** A body segment that rests on a surface `height` metres above the floor. */
export interface SupportContact {
  key: JointKey;
  height?: number;
}

/** How the figure is held up by the floor during an exercise. */
export interface SupportSpec {
  /**
   * Segments the whole body rests on: it moves vertically until the lowest one touches its
   * surface (and with `tilt` also pitches / rolls until all of them do). Hands and feet among
   * them are then held exactly on the surface by limb IK.
   */
  contacts: SupportContact[];
  tilt?: boolean;
  /** Hands / feet held on the surface by limb IK only, without moving the body */
  plant?: SupportContact[];
  /**
   * Keep planted hands / feet in one place over the rep: the authored arm and leg motion
   * would otherwise slide them across the mat.
   */
  pin?: boolean;
  /** Extra apparatus the support needs */
  prop?: 'declineBox';
  /** Hands wrapped round bars */
  grip?: BarGrip;
  /** Planted hands keep their authored tilt instead of lying flat (up on the fingertips) */
  tiltedHands?: boolean;
}

/** A straight bar (world metres): a point on its axis and its direction */
export interface Bar {
  point: [number, number, number];
  dir: [number, number, number];
}

export interface BarGrip {
  L: Bar;
  R: Bar;
  /** The bars carry the body (hanging, dips): it moves with the hands instead of the arms stretching */
  carry: boolean;
}

/** Pull-up bar (equipment.ts: y = 2.24 m, along x) */
const PULLUP_BAR: Bar = { point: [0, 2.24, 0], dir: [1, 0, 0] };
/** Inverted-row bar (y = 0.92 m, z = 0.1, along x) */
const LOW_BAR: Bar = { point: [0, 0.92, 0.1], dir: [1, 0, 0] };
/** Parallel dip rails (y = 1.18 m at x = ±0.34, along z); the figure's left is +x */
const DIP_RAIL_L: Bar = { point: [0.34, 1.18, 0], dir: [0, 0, 1] };
const DIP_RAIL_R: Bar = { point: [-0.34, 1.18, 0], dir: [0, 0, 1] };

/** Height of the bench that elevates the feet in decline push-ups (m) */
export const DECLINE_BOX_HEIGHT = 0.45;

const c = (...keys: JointKey[]): SupportContact[] => keys.map((key) => ({ key }));
const FEET = c('ankleL', 'ankleR');
/** Idle stance (and stepping exercises): feet on the floor, free to move */
const STANDING: SupportSpec = { contacts: FEET };
const FEET_PLANTED: SupportSpec = { contacts: FEET, pin: true };
const ON_HANDS_AND_FEET: SupportSpec = {
  contacts: c('wristL', 'wristR', 'ankleL', 'ankleR'),
  tilt: true,
  pin: true,
};
const LYING: SupportSpec = { contacts: c('hips', 'abdomen', 'chest', 'head') };
const HANGING: SupportSpec = { contacts: [], grip: { L: PULLUP_BAR, R: PULLUP_BAR, carry: true } };
const ON_DIP_RAILS: SupportSpec = { contacts: [], grip: { L: DIP_RAIL_L, R: DIP_RAIL_R, carry: true } };

const SUPPORT: Partial<Record<ExerciseAnimationId, SupportSpec>> = {
  pushup: ON_HANDS_AND_FEET,
  wide_pushup: ON_HANDS_AND_FEET,
  diamond_pushup: ON_HANDS_AND_FEET,
  pike_pushup: ON_HANDS_AND_FEET,
  pike_shrug: ON_HANDS_AND_FEET,
  decline_pushup: {
    contacts: [
      ...c('wristL', 'wristR'),
      { key: 'ankleL', height: DECLINE_BOX_HEIGHT },
      { key: 'ankleR', height: DECLINE_BOX_HEIGHT },
    ],
    tilt: true,
    pin: true,
    prop: 'declineBox',
  },
  // Forearm plank: forearms and toes
  plank: { contacts: c('elbowL', 'elbowR', 'ankleL', 'ankleR'), tilt: true, pin: true },
  // Kneeling wrist push-up: hands and shins; the palms lift onto the fingertips
  wrist_pushup: { contacts: c('wristL', 'wristR', 'kneeL', 'kneeR'), tilt: true, pin: true, tiltedHands: true },
  // Right forearm and the edge of the lower (right) foot; the left foot is stacked on top
  side_plank: { contacts: c('elbowR', 'ankleR'), tilt: true, pin: true },
  handstand_hold: { contacts: c('wristL', 'wristR'), pin: true },
  hollow_body: LYING,
  bicycle_crunch: LYING,
  superman: LYING,
  ytw_raise: LYING,
  // Upper back on the floor, feet planted
  glute_bridge: { contacts: c('chest', 'head'), plant: FEET, pin: true },
  squat: FEET_PLANTED,
  archer_squat: FEET_PLANTED,
  // The stepping foot travels, so feet are not pinned
  reverse_lunge: STANDING,
  split_squat: FEET_PLANTED,
  good_morning: FEET_PLANTED,
  calf_raise: FEET_PLANTED,
  neck_control: FEET_PLANTED,
  single_leg_rdl: { contacts: c('ankleL'), pin: true },
  single_calf_raise: { contacts: c('ankleL'), pin: true },
  // Hands on the bar, heels on the floor
  australian_row: { contacts: [], plant: FEET, pin: true, grip: { L: LOW_BAR, R: LOW_BAR, carry: false } },
  pullup: HANGING,
  chinup: HANGING,
  muscle_up: HANGING,
  dead_hang: HANGING,
  hanging_leg_raise: HANGING,
  dip: ON_DIP_RAILS,
  l_sit: ON_DIP_RAILS,
};

/**
 * Support for an exercise (`null`: only keep hands / feet out of the floor). With no exercise
 * the figure stands.
 */
export function supportFor(animationId: ExerciseAnimationId | null): SupportSpec | null {
  if (!animationId) return STANDING;
  return SUPPORT[animationId] ?? null;
}

interface Limb {
  upper: JointKey;
  mid: JointKey;
  end: JointKey;
  /** Sign of the middle joint's flexion about its local +X axis (elbow -1, knee +1) */
  flexSign: number;
}

const LIMBS: Limb[] = [
  { upper: 'shoulderL', mid: 'elbowL', end: 'wristL', flexSign: -1 },
  { upper: 'shoulderR', mid: 'elbowR', end: 'wristR', flexSign: -1 },
  { upper: 'hipL', mid: 'kneeL', end: 'ankleL', flexSign: 1 },
  { upper: 'hipR', mid: 'kneeR', end: 'ankleR', flexSign: 1 },
];

/** Segments that must stay out of the floor while the body settles (hands / feet use IK). */
const BODY_SEGMENTS: JointKey[] = [
  'hips', 'abdomen', 'chest', 'neck', 'head',
  'shoulderL', 'shoulderR', 'elbowL', 'elbowR',
  'hipL', 'hipR', 'kneeL', 'kneeR',
];

const ADJUSTED: JointKey[] = [
  'shoulderL', 'elbowL', 'wristL', 'shoulderR', 'elbowR', 'wristR',
  'hipL', 'kneeL', 'ankleL', 'hipR', 'kneeR', 'ankleR',
];

/** Allowed sink (m) of a free hand / foot before correcting, so resting contacts don't jitter */
const TOLERANCE = 0.004;
/** Largest whole-body pitch / roll used to settle on all contacts (rad) */
const MAX_TILT = 0.4;
/** Cost of tilting, in metres of contact error per radian (keeps the authored angle when free) */
const TILT_REG = 0.08;
/** Weight of a body segment's floor penetration against contact error */
const PENETRATION_WEIGHT = 3;
/** Time over which a pinned hand / foot settles on its average spot (s) */
const PIN_TIME = 10;
/** Furthest the body may sink so an outstretched hand / foot still reaches its surface (m) */
const MAX_REACH_DROP = 0.1;

const _a = new THREE.Vector3();
const _b = new THREE.Vector3();
const _c = new THREE.Vector3();
const _t = new THREE.Vector3();
const _ac = new THREE.Vector3();
const _ab = new THREE.Vector3();
const _at = new THREE.Vector3();
const _ba = new THREE.Vector3();
const _bc = new THREE.Vector3();
const _axis0 = new THREE.Vector3();
const _axis1 = new THREE.Vector3();
const _localAxis = new THREE.Vector3();
const _pivot = new THREE.Vector3();
const _offset = new THREE.Vector3();
const _qa = new THREE.Quaternion();
const _qb = new THREE.Quaternion();
const _qEnd = new THREE.Quaternion();
const _qTmp = new THREE.Quaternion();
const _qTilt = new THREE.Quaternion();
const _r0 = new THREE.Quaternion();
const _r1 = new THREE.Quaternion();
const _r2 = new THREE.Quaternion();
const _euler = new THREE.Euler();
const _g = new THREE.Vector3();
const _across = new THREE.Vector3();
const _barDir = new THREE.Vector3();
const _shift = new THREE.Vector3();
const _qAlign = new THREE.Quaternion();
const _qParent = new THREE.Quaternion();
const _identity = new THREE.Quaternion();

const acosClamped = (x: number) => Math.acos(THREE.MathUtils.clamp(x, -1, 1));

/**
 * Keeps the animated figure on the floor or mat: hands and feet that carry the body rest on
 * the surface instead of sinking into it or hovering above it, and nothing passes through it.
 *
 * Call `restore()` before the next frame's pose is applied and `apply()` right after it:
 * corrections are temporary, so pose damping always continues from the authored animation.
 */
export class GroundContactSolver {
  private readonly joints: HumanoidJoints;
  private readonly probes: ContactProbes;
  private readonly hands: HandPoser['grip'] | null;
  private readonly saved = new Map<JointKey, THREE.Euler>();
  private readonly savedRootPos = new THREE.Vector3();
  private readonly savedRootQuat = new THREE.Quaternion();
  private active = false;
  private pinSpec: SupportSpec | null = null;
  /** Where each pinned hand / foot stays (world XZ), and for how long it has been tracked */
  private readonly pins = new Map<JointKey, { x: number; z: number; age: number }>();
  /** Last body correction, for inspection: vertical shift (m), pitch & roll (rad) */
  readonly correction = { dy: 0, pitch: 0, roll: 0 };

  constructor(joints: HumanoidJoints, probes: ContactProbes, hands?: HandPoser['grip']) {
    this.joints = joints;
    this.probes = probes;
    this.hands = hands ?? null;
    for (const key of ADJUSTED) this.saved.set(key, new THREE.Euler());
  }

  /** Undo the last frame's corrections (call before applying the next pose). */
  restore(): void {
    if (!this.active) return;
    const { root } = this.joints;
    root.position.copy(this.savedRootPos);
    root.quaternion.copy(this.savedRootQuat);
    // Euler angles, not quaternions: damping interpolates the authored Euler components
    for (const key of ADJUSTED) this.joints[key].rotation.copy(this.saved.get(key)!);
    this.active = false;
  }

  /**
   * Rest the current pose on a floor at `floorY`. World matrices must be current.
   *
   * - `weight` (0..1) fades the correction in, e.g. while the figure blends from one exercise
   *   to the next.
   * - `pinDt` is the animation time (s) since the last call, used to keep pinned hands / feet
   *   in place: 0 holds the pins (paused or scrubbing), leaving it out turns pinning off.
   */
  apply(
    floorY: number,
    support: SupportSpec | null,
    { weight = 1, pinDt }: { weight?: number; pinDt?: number } = {},
  ): void {
    const { joints } = this;
    const { root } = joints;
    this.savedRootPos.copy(root.position);
    this.savedRootQuat.copy(root.quaternion);
    for (const key of ADJUSTED) this.saved.get(key)!.copy(joints[key].rotation);
    this.active = true;
    this.correction.dy = this.correction.pitch = this.correction.roll = 0;
    if (weight <= 0) return;

    const contacts = support?.contacts ?? [];
    const planted = support?.plant ? [...contacts, ...support.plant] : contacts;
    const pinning = !!support?.pin && pinDt !== undefined && weight >= 1;
    if (support !== this.pinSpec || !pinning) {
      this.pins.clear();
      this.pinSpec = support;
    }

    // Arms / legs of planted hands / feet are placed by IK afterwards, so only the rest of
    // the body is kept out of the floor while it moves
    const placedByIk = new Set<JointKey>();
    for (const limb of LIMBS) {
      if (planted.some((s) => s.key === limb.end)) placedByIk.add(limb.upper).add(limb.mid);
    }
    const free = BODY_SEGMENTS.filter(
      (key) => !placedByIk.has(key) && !contacts.some((s) => s.key === key),
    );

    // 1. Move the whole body onto its supports
    if (contacts.length) {
      if (support?.tilt) this.tiltOnto(floorY, contacts, free, weight);
      else this.settleOnto(floorY, contacts, free, weight);
    }

    // 2. Keep pinned hands / feet in place: shift the body by their average drift (the hips
    //    move, not the feet, in a hip hinge) and leave the rest to limb IK
    const pinned = new Map<JointKey, [number, number]>();
    if (pinning) {
      let sx = 0;
      let sz = 0;
      for (const limb of LIMBS) {
        if (!planted.some((s) => s.key === limb.end)) continue;
        const offset = this.pinOffset(limb.end, pinDt!);
        pinned.set(limb.end, offset);
        sx += offset[0];
        sz += offset[1];
      }
      if (pinned.size) {
        sx /= pinned.size;
        sz /= pinned.size;
        root.position.x += sx;
        root.position.z += sz;
        root.updateMatrixWorld(true);
        for (const offset of pinned.values()) {
          offset[0] -= sx;
          offset[1] -= sz;
        }
      }
    }

    // 3. Sink the body a little if a planted hand / foot cannot reach its surface (the back
    //    foot of a split squat); the other limbs bend to absorb it
    if (contacts.length) {
      let drop = 0;
      for (const limb of LIMBS) {
        const contact = planted.find((s) => s.key === limb.end);
        if (!contact) continue;
        const [dx, dz] = pinned.get(limb.end) ?? [0, 0];
        _a.setFromMatrixPosition(this.joints[limb.upper].matrixWorld);
        _b.setFromMatrixPosition(this.joints[limb.mid].matrixWorld);
        _c.setFromMatrixPosition(this.joints[limb.end].matrixWorld);
        const reach = _a.distanceTo(_b) + _b.distanceTo(_c) - 0.002;
        const dy = floorY + (contact.height ?? 0) - this.lowestY(limb.end);
        _t.set(_c.x + dx - _a.x, _c.y + dy - _a.y, _c.z + dz - _a.z);
        const h2 = _t.x * _t.x + _t.z * _t.z;
        if (_t.lengthSq() <= reach * reach || h2 >= reach * reach || _t.y > 0) continue;
        // Lowering the upper joint by δ: (t.y + δ)² + h² = reach²
        drop = Math.max(drop, -Math.sqrt(reach * reach - h2) - _t.y);
      }
      let clearance = Infinity;
      for (const key of free) clearance = Math.min(clearance, this.lowestY(key) - floorY);
      drop = Math.min(drop, MAX_REACH_DROP, Math.max(0, clearance)) * weight;
      if (drop > 1e-4) {
        root.position.y -= drop;
        root.updateMatrixWorld(true);
        this.correction.dy -= drop;
      }
    }

    // 4. Hands round their bars
    const gripping = !!support?.grip && !!this.hands;
    if (gripping) this.gripBars(support!.grip!, weight);

    // 5. Plant supporting hands / feet exactly; lift any other hand / foot out of the floor
    for (const limb of LIMBS) {
      const isHand = limb.end === 'wristL' || limb.end === 'wristR';
      if (gripping && isHand) continue;
      const contact = planted.find((s) => s.key === limb.end);
      // A hand carrying the body lies flat: palm down, fingers where the animation points them
      if (contact && isHand && this.hands && !support?.tiltedHands) {
        this.flattenHand(limb.end, this.hands[limb.end === 'wristL' ? 'L' : 'R'].palm, weight);
      }
      const endMin = this.lowestY(limb.end);
      let dx = 0;
      let dy = 0;
      let dz = 0;
      if (contact) {
        dy = floorY + (contact.height ?? 0) - endMin;
        [dx, dz] = pinned.get(limb.end) ?? [0, 0];
      } else if (endMin < floorY - TOLERANCE) {
        dy = floorY - endMin;
      }
      dy *= weight;
      if (Math.abs(dx) + Math.abs(dy) + Math.abs(dz) > 1e-4) this.reach(limb, dx, dy, dz);
    }
  }

  /**
   * Wraps each hand round its bar: turns the hand so the bar runs across the palm, then moves
   * it (two-bone IK) until the bar sits in the curled fingers. A carrying bar moves the body
   * with the hands; otherwise the body only moves when an arm cannot reach.
   */
  private gripBars(grip: BarGrip, weight: number): void {
    const { root } = this.joints;
    const arms = [LIMBS[0], LIMBS[1]];
    const delta = [new THREE.Vector3(), new THREE.Vector3()];
    for (let pass = 0; pass < 2; pass++) {
      arms.forEach((limb, i) => {
        const side = limb.end === 'wristL' ? 'L' : 'R';
        const bar = grip[side];
        const hand = this.hands![side];
        const C = this.joints[limb.end];
        // Bar across the palm (minimal turn of the hand)
        C.getWorldQuaternion(_qEnd);
        _across.copy(hand.across).applyQuaternion(_qEnd).normalize();
        _barDir.set(bar.dir[0], bar.dir[1], bar.dir[2]).normalize();
        if (_across.dot(_barDir) < 0) _barDir.negate();
        _qAlign.setFromUnitVectors(_across, _barDir);
        _qAlign.slerp(_identity, 1 - weight);
        _qEnd.premultiply(_qAlign);
        C.parent!.getWorldQuaternion(_qParent);
        C.quaternion.copy(_qParent.invert().multiply(_qEnd));
        C.updateMatrixWorld(true);
        // Grip centre onto the bar axis
        _g.copy(hand.centre).applyMatrix4(C.matrixWorld);
        _t.set(bar.point[0], bar.point[1], bar.point[2]);
        _t.addScaledVector(_barDir, _g.clone().sub(_t).dot(_barDir));
        delta[i].subVectors(_t, _g).multiplyScalar(weight);
      });
      // Move the body: all of the shared offset when the bars carry it, else only what the
      // arms cannot reach
      _shift.set(0, 0, 0);
      if (grip.carry) {
        _shift.addVectors(delta[0], delta[1]).multiplyScalar(0.5);
      } else {
        arms.forEach((limb, i) => {
          _a.setFromMatrixPosition(this.joints[limb.upper].matrixWorld);
          _b.setFromMatrixPosition(this.joints[limb.mid].matrixWorld);
          _c.setFromMatrixPosition(this.joints[limb.end].matrixWorld);
          const reach = _a.distanceTo(_b) + _b.distanceTo(_c) - 0.004;
          _t.copy(_c).add(delta[i]).sub(_a);
          const excess = _t.length() - reach;
          if (excess > 0) _shift.addScaledVector(_t.normalize(), excess / arms.length);
        });
      }
      if (_shift.lengthSq() > 1e-10) {
        root.position.add(_shift);
        root.updateMatrixWorld(true);
        this.correction.dy += _shift.y;
        delta[0].sub(_shift);
        delta[1].sub(_shift);
      }
      arms.forEach((limb, i) => {
        if (delta[i].lengthSq() > 1e-10) this.reach(limb, delta[i].x, delta[i].y, delta[i].z);
      });
    }
  }

  /** Turns a hand (minimally) so its palm faces straight down. */
  private flattenHand(key: JointKey, palm: THREE.Vector3, weight: number): void {
    const C = this.joints[key];
    C.getWorldQuaternion(_qEnd);
    _across.copy(palm).applyQuaternion(_qEnd).normalize();
    _qAlign.setFromUnitVectors(_across, _barDir.set(0, -1, 0));
    _qAlign.slerp(_identity, 1 - weight);
    _qEnd.premultiply(_qAlign);
    C.parent!.getWorldQuaternion(_qParent);
    C.quaternion.copy(_qParent.invert().multiply(_qEnd));
    C.updateMatrixWorld(true);
  }

  /** Vertical shift only: the lowest contact touches its surface and nothing goes under. */
  private settleOnto(floorY: number, contacts: SupportContact[], free: JointKey[], weight: number) {
    // The contact that is lowest relative to its surface decides…
    let lowest = Infinity;
    for (const s of contacts) lowest = Math.min(lowest, this.lowestY(s.key) - floorY - (s.height ?? 0));
    // …unless another segment would still be under the floor
    let penetration = -Infinity;
    for (const key of free) penetration = Math.max(penetration, floorY - this.lowestY(key));
    const dy = Math.max(-lowest, penetration);
    if (!Number.isFinite(dy)) return;
    this.correction.dy = dy * weight;
    this.joints.root.position.y += dy * weight;
    this.joints.root.updateMatrixWorld(true);
  }

  /**
   * Rigid shift + pitch + roll of the whole body (Gauss-Newton on 3 parameters) so all
   * contacts touch their surfaces while no other segment passes through the floor.
   */
  private tiltOnto(floorY: number, contacts: SupportContact[], free: JointKey[], weight: number) {
    const { root } = this.joints;
    const basePos = _b.copy(root.position);
    const baseQuat = _qb.copy(root.quaternion);

    // Pivot: centre of the supporting joints (keeps the figure in place on the mat)
    _pivot.set(0, 0, 0);
    for (const s of contacts) _pivot.add(_t.setFromMatrixPosition(this.joints[s.key].matrixWorld));
    _pivot.divideScalar(contacts.length);

    const setParams = (dy: number, pitch: number, roll: number) => {
      _euler.set(pitch, 0, roll, 'XZY');
      _qTilt.setFromEuler(_euler);
      _offset.subVectors(basePos, _pivot).applyQuaternion(_qTilt);
      root.position.copy(_pivot).add(_offset);
      root.position.y += dy;
      root.quaternion.copy(_qTilt).multiply(baseQuat);
      root.updateMatrixWorld(true);
    };

    const nRes = contacts.length + free.length + 2;
    const residuals = (p: number[], out: Float64Array) => {
      setParams(p[0], p[1], p[2]);
      let i = 0;
      for (const s of contacts) out[i++] = this.lowestY(s.key) - floorY - (s.height ?? 0);
      for (const key of free) out[i++] = PENETRATION_WEIGHT * Math.min(0, this.lowestY(key) - floorY);
      out[i++] = TILT_REG * p[1];
      out[i] = TILT_REG * p[2];
    };

    const p = [0, 0, 0];
    const r = new Float64Array(nRes);
    const rh = new Float64Array(nRes);
    const J = [new Float64Array(nRes), new Float64Array(nRes), new Float64Array(nRes)];
    const h = 1e-3;
    for (let iter = 0; iter < 6; iter++) {
      residuals(p, r);
      for (let k = 0; k < 3; k++) {
        const q = p.slice();
        q[k] += h;
        residuals(q, rh);
        for (let i = 0; i < nRes; i++) J[k][i] = (rh[i] - r[i]) / h;
      }
      // Normal equations (JᵀJ + μI) δ = -Jᵀr
      const A = [0, 0, 0, 0, 0, 0, 0, 0, 0];
      const g = [0, 0, 0];
      for (let a = 0; a < 3; a++) {
        for (let b = 0; b < 3; b++) {
          let s = 0;
          for (let i = 0; i < nRes; i++) s += J[a][i] * J[b][i];
          A[a * 3 + b] = s;
        }
        let s = 0;
        for (let i = 0; i < nRes; i++) s += J[a][i] * r[i];
        g[a] = -s;
        A[a * 3 + a] += 1e-6;
      }
      const d = solve3(A, g);
      if (!d) break;
      p[0] += d[0];
      p[1] = THREE.MathUtils.clamp(p[1] + d[1], -MAX_TILT, MAX_TILT);
      p[2] = THREE.MathUtils.clamp(p[2] + d[2], -MAX_TILT, MAX_TILT);
      if (Math.abs(d[0]) < 2e-4 && Math.abs(d[1]) < 2e-4 && Math.abs(d[2]) < 2e-4) break;
    }

    setParams(p[0] * weight, p[1] * weight, p[2] * weight);
    this.correction.dy = p[0] * weight;
    this.correction.pitch = p[1] * weight;
    this.correction.roll = p[2] * weight;
  }

  /**
   * Horizontal offset that keeps a planted hand / foot on its pinned spot. The spot is the
   * running average of where the animation puts it, so it settles at the middle of the rep.
   */
  private pinOffset(key: JointKey, dt: number): [number, number] {
    _c.setFromMatrixPosition(this.joints[key].matrixWorld);
    let pin = this.pins.get(key);
    if (!pin) {
      pin = { x: _c.x, z: _c.z, age: 0 };
      this.pins.set(key, pin);
    } else if (dt > 0) {
      pin.age += dt;
      const k = Math.min(1, dt / Math.min(PIN_TIME, pin.age));
      pin.x += (_c.x - pin.x) * k;
      pin.z += (_c.z - pin.z) * k;
    }
    return [pin.x - _c.x, pin.z - _c.z];
  }

  /** Lowest world-space Y of a bone's probe points. */
  lowestY(key: JointKey): number {
    const pts = this.probes[key];
    if (!pts) return Infinity;
    const e = this.joints[key].matrixWorld.elements;
    let min = Infinity;
    for (let i = 0; i < pts.length; i += 3) {
      const y = e[1] * pts[i] + e[5] * pts[i + 1] + e[9] * pts[i + 2] + e[13];
      if (y < min) min = y;
    }
    return min;
  }

  /**
   * Analytic two-bone IK (after D. Holden, "Simple Two Joint IK") moving the end joint by
   * (dx, dy, dz) while keeping the hand / foot's world orientation.
   */
  private reach(limb: Limb, dx: number, dy: number, dz: number): void {
    const A = this.joints[limb.upper];
    const B = this.joints[limb.mid];
    const C = this.joints[limb.end];

    C.getWorldQuaternion(_qEnd);
    _a.setFromMatrixPosition(A.matrixWorld);
    _b.setFromMatrixPosition(B.matrixWorld);
    _c.setFromMatrixPosition(C.matrixWorld);
    _t.set(_c.x + dx, _c.y + dy, _c.z + dz);

    const eps = 1e-4;
    const lab = _b.distanceTo(_a);
    const lcb = _b.distanceTo(_c);
    const lat = THREE.MathUtils.clamp(_t.distanceTo(_a), eps, lab + lcb - eps);

    _ac.subVectors(_c, _a).normalize();
    _ab.subVectors(_b, _a).normalize();
    _at.subVectors(_t, _a).normalize();
    _ba.subVectors(_a, _b).normalize();
    _bc.subVectors(_c, _b).normalize();

    const acAb0 = acosClamped(_ac.dot(_ab));
    const baBc0 = acosClamped(_ba.dot(_bc));
    const acAt0 = acosClamped(_ac.dot(_at));
    const acAb1 = acosClamped((lcb * lcb - lab * lab - lat * lat) / (-2 * lab * lat));
    const baBc1 = acosClamped((lat * lat - lab * lab - lcb * lcb) / (-2 * lab * lcb));

    // Bend plane from the current limb. When (near) straight, use the middle joint's own
    // flexion axis: rotating B by a negative angle about -flexSign·X flexes it naturally,
    // which matches the (c - a) × (b - a) orientation of a slightly bent limb.
    _axis0.crossVectors(_ac, _ab);
    if (_axis0.lengthSq() < 1e-6) {
      B.getWorldQuaternion(_qTmp);
      _axis0.set(-limb.flexSign, 0, 0).applyQuaternion(_qTmp);
    }
    _axis0.normalize();
    _axis1.crossVectors(_ac, _at);
    const hasAxis1 = _axis1.lengthSq() > 1e-10;
    if (hasAxis1) _axis1.normalize();

    A.getWorldQuaternion(_qa);
    B.getWorldQuaternion(_qb);

    _localAxis.copy(_axis0).applyQuaternion(_qTmp.copy(_qa).invert());
    _r0.setFromAxisAngle(_localAxis, acAb1 - acAb0);
    _localAxis.copy(_axis0).applyQuaternion(_qTmp.copy(_qb).invert());
    _r1.setFromAxisAngle(_localAxis, baBc1 - baBc0);
    if (hasAxis1) {
      _localAxis.copy(_axis1).applyQuaternion(_qTmp.copy(_qa).invert());
      _r2.setFromAxisAngle(_localAxis, acAt0);
    } else {
      _r2.identity();
    }

    A.quaternion.multiply(_r0.multiply(_r2));
    B.quaternion.multiply(_r1);
    A.updateMatrixWorld(true);

    // Keep the hand / foot's world orientation (a flat palm stays flat); the hand's parent is
    // the last forearm twist bone, not the elbow
    C.parent!.getWorldQuaternion(_qb);
    C.quaternion.copy(_qb.invert().multiply(_qEnd));
    C.updateMatrixWorld(true);
  }
}

/** Solve a 3×3 linear system (row-major `A`) by Cramer's rule; null when singular. */
function solve3(A: number[], b: number[]): [number, number, number] | null {
  const [a, bb, cc, d, e, f, g, h, i] = A;
  const det = a * (e * i - f * h) - bb * (d * i - f * g) + cc * (d * h - e * g);
  if (Math.abs(det) < 1e-14) return null;
  const x = (b[0] * (e * i - f * h) - bb * (b[1] * i - f * b[2]) + cc * (b[1] * h - e * b[2])) / det;
  const y = (a * (b[1] * i - f * b[2]) - b[0] * (d * i - f * g) + cc * (d * b[2] - b[1] * g)) / det;
  const z = (a * (e * b[2] - b[1] * h) - bb * (d * b[2] - b[1] * g) + b[0] * (d * h - e * g)) / det;
  return [x, y, z];
}

/**
 * Picks the extreme points of a point cloud along many directions: the lowest point of a
 * rigid segment in any orientation is always one of them.
 */
export function extremePointsCollector(directions = 48) {
  const dirs: number[] = [];
  const golden = Math.PI * (3 - Math.sqrt(5));
  for (let i = 0; i < directions; i++) {
    const y = 1 - (2 * (i + 0.5)) / directions;
    const r = Math.sqrt(1 - y * y);
    const th = golden * i;
    dirs.push(Math.cos(th) * r, y, Math.sin(th) * r);
  }
  const best = new Float32Array(directions).fill(-Infinity);
  const pts = new Float32Array(directions * 3);
  return {
    add(x: number, y: number, z: number) {
      for (let d = 0; d < directions; d++) {
        const dot = x * dirs[d * 3] + y * dirs[d * 3 + 1] + z * dirs[d * 3 + 2];
        if (dot > best[d]) {
          best[d] = dot;
          pts[d * 3] = x;
          pts[d * 3 + 1] = y;
          pts[d * 3 + 2] = z;
        }
      }
    },
    result(): Float32Array | null {
      if (best[0] === -Infinity) return null;
      return pts;
    },
  };
}
