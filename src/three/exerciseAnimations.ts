import * as THREE from 'three';
import type { ExerciseAnimationId, StancePreset } from '../types/anatomy';
import type { HandPoser, HumanoidJoints } from './realMuscleRig';
import { GRIP_FIST, GRIP_FLOOR, GRIP_RELAXED } from './handsFeet';

export interface JointPose {
  rootPos: [number, number, number];
  hips: [number, number, number];
  abdomen: [number, number, number];
  chest: [number, number, number];
  neck: [number, number, number];
  head: [number, number, number];
  shoulderL: [number, number, number];
  shoulderR: [number, number, number];
  elbowL: [number, number, number];
  elbowR: [number, number, number];
  wristL: [number, number, number];
  wristR: [number, number, number];
  hipL: [number, number, number];
  hipR: [number, number, number];
  kneeL: [number, number, number];
  kneeR: [number, number, number];
  ankleL: [number, number, number];
  ankleR: [number, number, number];
  /**
   * Forearm pronation (rad) from the anatomical palms-forward position: π turns the palm
   * backwards (palm down on the floor in a push-up, overhand on a bar), π/2 faces it inwards
   */
  pronL: number;
  pronR: number;
  /** Fingers: 0 = flat, GRIP_RELAXED = relaxed, 1 = wrapped round a bar / fist */
  gripL: number;
  gripR: number;
  /** 0 = relaxed / eccentric, 1 = peak muscle contraction intensity */
  contraction: number;
}

/** Palms down on the floor, fingers forward: pronated forearms, flat fingers */
function palmsDown(p: JointPose): void {
  p.pronL = p.pronR = Math.PI;
  p.gripL = p.gripR = GRIP_FLOOR;
}

/** Hands round a bar: `pron` π overhand, 0 underhand, π/2 neutral (palms facing in) */
function gripBar(p: JointPose, pron: number): void {
  p.pronL = p.pronR = pron;
  p.gripL = p.gripR = 1;
}

const zero = (): [number, number, number] => [0, 0, 0];

function basePose(): JointPose {
  return {
    rootPos: [0, 0, 0],
    hips: zero(),
    abdomen: zero(),
    chest: zero(),
    neck: zero(),
    head: zero(),
    shoulderL: zero(),
    shoulderR: zero(),
    elbowL: zero(),
    elbowR: zero(),
    wristL: zero(),
    wristR: zero(),
    hipL: zero(),
    hipR: zero(),
    kneeL: zero(),
    kneeR: zero(),
    ankleL: zero(),
    ankleR: zero(),
    pronL: 0,
    pronR: 0,
    gripL: GRIP_RELAXED,
    gripR: GRIP_RELAXED,
    contraction: 0.45,
  };
}

/** Smooth 0 -> 1 -> 0 sinusoidal rep curve */
function repWave(phase: number): number {
  return 0.5 - 0.5 * Math.cos(phase * Math.PI * 2);
}

/** Smooth breathing wave for isometric holds */
function breathWave(phase: number): number {
  return 0.5 + 0.5 * Math.sin(phase * Math.PI * 2);
}

function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

/**
 * Iconic resting stances (Hero Double-Bicep Flex matching attached reference,
 * or Neutral Anatomical stance for unobstructed torso/back inspection).
 */
export function getStancePose(stance: StancePreset, timeSec: number): JointPose {
  const p = basePose();
  const breath = Math.sin(timeSec * 1.6) * 0.014;

  if (stance === 'flex') {
    p.hips = [0, 0, 0];
    p.abdomen = [0.02, 0, 0];
    p.chest = [-0.05 + breath, 0, 0];
    p.neck = [0.03, 0, 0];
    p.head = [0.01, 0, 0];

    // Classic double-bicep athletic flex pose (tuned for natural ~10° A-pose rest arms!)
    p.shoulderL = [-0.14, 0.16, 1.32 + breath * 0.6];
    p.shoulderR = [-0.14, -0.16, -1.32 - breath * 0.6];
    p.elbowL = [-0.08, 0.08, 1.56];
    p.elbowR = [-0.08, -0.08, -1.56];
    p.wristL = [0.08, -0.22, 0.2];
    p.wristR = [0.08, 0.22, -0.2];
    p.gripL = p.gripR = GRIP_FIST;

    // Subtle grounded athletic stance
    p.hipL = [-0.02, 0.08, 0.04];
    p.hipR = [-0.02, -0.08, -0.04];
    p.ankleL = [0, 0, -0.04];
    p.ankleR = [0, 0, 0.04];
    p.contraction = 0.68 + 0.16 * Math.sin(timeSec * 2.0);
  } else {
    // Natural anatomical A-pose resting posture
    p.chest = [-0.015 + breath * 0.6, 0, 0];
    p.shoulderL = [0, 0.02, 0.02 + breath * 0.3];
    p.shoulderR = [0, -0.02, -0.02 - breath * 0.3];
    p.elbowL = [-0.06, 0, 0];
    p.elbowR = [-0.06, 0, 0];
    p.hipL = [0, 0.02, 0.01];
    p.hipR = [0, -0.02, -0.01];
    p.ankleL = [0, 0, -0.01];
    p.ankleR = [0, 0, 0.01];
    p.contraction = 0.52 + 0.1 * Math.sin(timeSec * 1.8);
  }

  return p;
}

/**
 * Generates exact biomechanical joint angles for all 32 calisthenics exercises.
 * `phase` ranges 0..1 across one rep cycle (or breath cycle for holds).
 */
export function evaluateExercisePose(
  animId: ExerciseAnimationId,
  phase: number,
): JointPose {
  const p = basePose();
  const r = repWave(phase); // 0 = start, 1 = peak depth/height
  const b = breathWave(phase);

  switch (animId) {
    // === PUSH-UP FAMILY ===
    case 'pushup':
    case 'wide_pushup':
    case 'diamond_pushup':
    case 'decline_pushup': {
      const isWide = animId === 'wide_pushup';
      const isDiamond = animId === 'diamond_pushup';
      const isDecline = animId === 'decline_pushup';

      // d = 0 at top plank lockout, d = 1 at bottom chest hover
      const d = r;
      const bodyTilt = isDecline ? Math.PI / 2 + 0.22 : Math.PI / 2 - 0.12;
      const rootY = isDecline
        ? lerp(-0.34, -0.62, d)
        : lerp(-0.42, -0.74, d);
      p.rootPos = [0, rootY, 0.1];
      p.hips = [bodyTilt + d * 0.16, 0, 0];
      p.abdomen = [0.04, 0, 0];
      p.chest = [0.04, 0, 0];
      p.neck = [-0.45, 0, 0];

      const armSpread = isWide ? 0.56 : isDiamond ? -0.22 : 0.16;
      const elbowFlare = isWide ? 1.1 : isDiamond ? 0.2 : 0.55;
      p.shoulderL = [lerp(-1.42, -0.45, d), 0, lerp(armSpread, elbowFlare, d)];
      p.shoulderR = [lerp(-1.42, -0.45, d), 0, lerp(-armSpread, -elbowFlare, d)];
      p.elbowL = [lerp(-0.1, -1.68, d), 0, 0];
      p.elbowR = [lerp(-0.1, -1.68, d), 0, 0];
      // Palms flat on the floor, fingers forward: pronated forearms, wrists extended
      palmsDown(p);
      p.wristL = [lerp(1.4, 0.95, d), 0, 0];
      p.wristR = [lerp(1.4, 0.95, d), 0, 0];

      p.hipL = [0.02, 0, 0.04];
      p.hipR = [0.02, 0, -0.04];
      p.ankleL = [0.65, 0, 0];
      p.ankleR = [0.65, 0, 0];
      p.contraction = 0.25 + d * 0.75;
      return p;
    }

    // === PIKE PUSH-UP & PIKE SHRUG ===
    case 'pike_pushup': {
      const d = r;
      p.rootPos = [0, lerp(-0.22, -0.48, d), -0.05];
      p.hips = [2.25, 0, 0];
      p.abdomen = [0.1, 0, 0];
      p.chest = [0.05, 0, 0];
      p.neck = [-0.55, 0, 0];

      // Legs hinged forward relative to hips so feet land near floor
      p.hipL = [-1.45, 0, 0.06];
      p.hipR = [-1.45, 0, -0.06];
      p.kneeL = [0.15, 0, 0];
      p.kneeR = [0.15, 0, 0];
      p.ankleL = [0.55, 0, 0];
      p.ankleR = [0.55, 0, 0];

      p.shoulderL = [lerp(-2.5, -1.15, d), 0, lerp(0.18, 0.62, d)];
      p.shoulderR = [lerp(-2.5, -1.15, d), 0, lerp(-0.18, -0.62, d)];
      p.elbowL = [lerp(-0.12, -1.55, d), 0, 0];
      p.elbowR = [lerp(-0.12, -1.55, d), 0, 0];
      // Arms overhead: the palms already face back, so extending the wrists puts them flat
      p.wristL = [1.25, 0, 0];
      p.wristR = [1.25, 0, 0];
      p.gripL = p.gripR = GRIP_FLOOR;
      p.contraction = 0.3 + d * 0.7;
      return p;
    }

    case 'pike_shrug': {
      const d = r;
      p.rootPos = [0, lerp(-0.22, -0.14, d), -0.05];
      p.hips = [2.22, 0, 0];
      p.chest = [lerp(0.12, -0.06, d), 0, 0];
      p.neck = [-0.5, 0, 0];
      p.hipL = [-1.44, 0, 0.06];
      p.hipR = [-1.44, 0, -0.06];
      p.kneeL = [0.14, 0, 0];
      p.kneeR = [0.14, 0, 0];
      p.ankleL = [0.52, 0, 0];
      p.ankleR = [0.52, 0, 0];
      // Arms locked straight overhead, scapular shrug push
      p.shoulderL = [lerp(-2.3, -2.56, d), 0, 0.14];
      p.shoulderR = [lerp(-2.3, -2.56, d), 0, -0.14];
      p.elbowL = [-0.04, 0, 0];
      p.elbowR = [-0.04, 0, 0];
      p.wristL = [1.3, 0, 0];
      p.wristR = [1.3, 0, 0];
      p.gripL = p.gripR = GRIP_FLOOR;
      p.contraction = 0.25 + d * 0.75;
      return p;
    }

    // === HANDSTAND HOLD ===
    case 'handstand_hold': {
      const sway = Math.sin(phase * Math.PI * 2) * 0.035;
      // Inverted vertical line: hips at 1.10m (rootY=+0.14), shoulders at 0.61m, hands touch y=0.00m!
      p.rootPos = [0, 0.14, 0];
      p.hips = [Math.PI + sway, 0, 0];
      p.abdomen = [-0.03, 0, 0];
      p.chest = [-0.03, 0, 0];
      p.neck = [-0.35, 0, 0];

      p.shoulderL = [-3.08, 0, 0.05];
      p.shoulderR = [-3.08, 0, -0.05];
      p.elbowL = [-0.02, 0, 0];
      p.elbowR = [-0.02, 0, 0];
      p.wristL = [1.45, 0, 0];
      p.wristR = [1.45, 0, 0];
      p.gripL = p.gripR = GRIP_FLOOR;

      p.hipL = [-0.04, 0, 0.02];
      p.hipR = [-0.04, 0, -0.02];
      p.ankleL = [0.65, 0, 0];
      p.ankleR = [0.65, 0, 0];
      p.contraction = 0.72 + b * 0.25;
      return p;
    }

    // === PULL-UP & CHIN-UP ===
    case 'pullup':
    case 'chinup': {
      const isChin = animId === 'chinup';
      const pull = r; // 0 = dead hang, 1 = chin over bar
      // Bar sits at y = 2.24m. Hands hang at hips+1.09m -> rootY = +0.19 at dead hang, +0.64 chin over bar!
      p.rootPos = [0, lerp(0.19, 0.64, pull), -0.04];
      p.hips = [lerp(0.02, -0.1, pull), 0, 0];
      p.abdomen = [lerp(0.03, -0.08, pull), 0, 0];
      p.chest = [lerp(0, -0.16, pull), 0, 0];
      p.neck = [lerp(0.06, -0.12, pull), 0, 0];

      const spread = isChin ? 0.08 : 0.34;
      p.shoulderL = [lerp(-3.04, -0.68, pull), isChin ? -0.35 : 0.1, lerp(spread, isChin ? 0.18 : 0.65, pull)];
      p.shoulderR = [lerp(-3.04, -0.68, pull), isChin ? 0.35 : -0.1, lerp(-spread, isChin ? -0.18 : -0.65, pull)];
      p.elbowL = [lerp(-0.08, -1.92, pull), 0, 0];
      p.elbowR = [lerp(-0.08, -1.92, pull), 0, 0];
      // Overhand pull-up (palms forward), underhand chin-up (palms facing you)
      gripBar(p, isChin ? 0 : Math.PI);

      // Slight crossed/bent knees at lower end for classic calisthenics pull form
      p.hipL = [lerp(0.06, -0.12, pull), 0, 0.03];
      p.hipR = [lerp(0.06, -0.12, pull), 0, -0.03];
      p.kneeL = [lerp(0.18, 0.35, pull), 0, 0];
      p.kneeR = [lerp(0.18, 0.35, pull), 0, 0];
      p.ankleL = [0.35, 0, 0];
      p.ankleR = [0.35, 0, 0];
      p.contraction = 0.22 + pull * 0.78;
      return p;
    }

    // === BAR MUSCLE-UP (explosive pull -> transition -> lockout above bar) ===
    case 'muscle_up': {
      // Phase 0..0.45 pull up, 0.45..0.65 transition, 0.65..1.0 dip lockout -> return
      const up = phase < 0.55 ? phase / 0.55 : 1 - (phase - 0.55) / 0.45;
      const smooth = 0.5 - 0.5 * Math.cos(up * Math.PI);
      const trans = THREE.MathUtils.clamp((smooth - 0.45) / 0.3, 0, 1);

      p.rootPos = [0, lerp(0.19, 1.32, smooth), lerp(-0.05, -0.02, trans)];
      p.hips = [lerp(0.08, 0.16, smooth) - trans * 0.12, 0, 0];
      p.chest = [lerp(-0.06, 0.28, trans), 0, 0];

      p.shoulderL = [
        THREE.MathUtils.lerp(-3.0, -0.18, smooth),
        0,
        THREE.MathUtils.lerp(0.26, 0.18, smooth),
      ];
      p.shoulderR = [
        THREE.MathUtils.lerp(-3.0, -0.18, smooth),
        0,
        THREE.MathUtils.lerp(-0.26, -0.18, smooth),
      ];
      const elbowPeak = Math.sin(smooth * Math.PI) * -1.85;
      p.elbowL = [elbowPeak - 0.08, 0, 0];
      p.elbowR = [elbowPeak - 0.08, 0, 0];
      gripBar(p, Math.PI);

      const tuck = Math.sin(smooth * Math.PI) * 0.32;
      p.hipL = [-tuck, 0, 0.03];
      p.hipR = [-tuck, 0, -0.03];
      p.kneeL = [tuck * 1.4, 0, 0];
      p.kneeR = [tuck * 1.4, 0, 0];
      p.contraction = 0.3 + smooth * 0.7;
      return p;
    }

    // === DEAD HANG ===
    case 'dead_hang': {
      const act = r; // subtle active scapular pull
      p.rootPos = [0, lerp(0.19, 0.27, act), 0];
      p.chest = [lerp(0, -0.08, act), 0, 0];
      p.shoulderL = [-3.08, 0, 0.22];
      p.shoulderR = [-3.08, 0, -0.22];
      p.elbowL = [-0.04, 0, 0];
      p.elbowR = [-0.04, 0, 0];
      gripBar(p, Math.PI);
      p.hipL = [0.02, 0, 0.02];
      p.hipR = [0.02, 0, -0.02];
      p.ankleL = [0.35, 0, 0];
      p.ankleR = [0.35, 0, 0];
      p.contraction = 0.55 + act * 0.45;
      return p;
    }

    // === HANGING LEG RAISE ===
    case 'hanging_leg_raise': {
      const lift = r;
      p.rootPos = [0, 0.19, 0];
      p.hips = [lerp(0.02, -0.28, lift), 0, 0];
      p.abdomen = [lerp(0.02, 0.35, lift), 0, 0];
      p.chest = [lerp(0, -0.08, lift), 0, 0];

      p.shoulderL = [-3.06, 0, 0.24];
      p.shoulderR = [-3.06, 0, -0.24];
      p.elbowL = [-0.05, 0, 0];
      p.elbowR = [-0.05, 0, 0];
      gripBar(p, Math.PI);

      p.hipL = [lerp(0.06, -1.78, lift), 0, 0.02];
      p.hipR = [lerp(0.06, -1.78, lift), 0, -0.02];
      p.kneeL = [lerp(0.08, 0.05, lift), 0, 0];
      p.kneeR = [lerp(0.08, 0.05, lift), 0, 0];
      p.ankleL = [0.48, 0, 0];
      p.ankleR = [0.48, 0, 0];
      p.contraction = 0.25 + lift * 0.75;
      return p;
    }

    // === PARALLEL BAR DIP ===
    case 'dip': {
      const d = r; // 0 = locked out tall, 1 = deep bottom dip
      // Dip rails sit at y=1.18m, x=±0.34m. Locked out hands sit ~y=0.96 -> rootY=+0.36
      p.rootPos = [0, lerp(0.32, 0.02, d), 0];
      p.hips = [lerp(0.06, 0.24, d), 0, 0];
      p.chest = [lerp(0.05, 0.14, d), 0, 0];
      p.shoulderL = [lerp(-0.1, 0.65, d), 0, 0.24];
      p.shoulderR = [lerp(-0.1, 0.65, d), 0, -0.24];
      p.elbowL = [lerp(-0.1, -1.62, d), 0, 0];
      p.elbowR = [lerp(-0.1, -1.62, d), 0, 0];
      // Neutral grip on the rails, palms facing in
      gripBar(p, Math.PI / 2);
      p.hipL = [lerp(0.08, 0.22, d), 0, 0.02];
      p.hipR = [lerp(0.08, 0.22, d), 0, -0.02];
      p.kneeL = [lerp(0.55, 0.85, d), 0, 0];
      p.kneeR = [lerp(0.55, 0.85, d), 0, 0];
      p.ankleL = [0.4, 0, 0];
      p.ankleR = [0.4, 0, 0];
      p.contraction = 0.28 + d * 0.72;
      return p;
    }

    // === L-SIT HOLD (on dip bars!) ===
    case 'l_sit': {
      p.rootPos = [0, 0.34 + b * 0.012, 0];
      p.hips = [-0.08, 0, 0];
      p.abdomen = [0.12, 0, 0];
      p.chest = [0.06, 0, 0];
      p.shoulderL = [-0.04, 0, 0.22];
      p.shoulderR = [-0.04, 0, -0.22];
      p.elbowL = [-0.04, 0, 0];
      p.elbowR = [-0.04, 0, 0];
      gripBar(p, Math.PI / 2);
      // Legs straight forward horizontal!
      p.hipL = [-1.52 + b * 0.03, 0, 0.02];
      p.hipR = [-1.52 + b * 0.03, 0, -0.02];
      p.kneeL = [0.02, 0, 0];
      p.kneeR = [0.02, 0, 0];
      p.ankleL = [0.55, 0, 0];
      p.ankleR = [0.55, 0, 0];
      p.contraction = 0.78 + b * 0.22;
      return p;
    }

    // === INVERTED ROW (low bar at y = 0.92m, z = 0.1) ===
    case 'australian_row': {
      const pull = r; // 0 = arms straight hanging low, 1 = chest touches bar
      p.rootPos = [0, lerp(-0.48, -0.18, pull), 0.1];
      p.hips = [-1.05 + pull * 0.28, 0, 0];
      p.abdomen = [0, 0, 0];
      p.chest = [lerp(0.05, -0.12, pull), 0, 0];
      p.neck = [0.22, 0, 0];
      p.shoulderL = [lerp(-1.5, -0.2, pull), 0, lerp(0.18, 0.45, pull)];
      p.shoulderR = [lerp(-1.5, -0.2, pull), 0, lerp(-0.18, -0.45, pull)];
      p.elbowL = [lerp(-0.1, -1.65, pull), 0, 0];
      p.elbowR = [lerp(-0.1, -1.65, pull), 0, 0];
      gripBar(p, Math.PI);
      p.hipL = [0.02, 0, 0.04];
      p.hipR = [0.02, 0, -0.04];
      p.ankleL = [-0.25, 0, 0];
      p.ankleR = [-0.25, 0, 0];
      p.contraction = 0.22 + pull * 0.78;
      return p;
    }

    // === PLANK & WRIST PULSE ===
    case 'plank': {
      p.rootPos = [0, -0.66 + b * 0.015, 0.05];
      p.hips = [Math.PI / 2 - 0.1, 0, 0];
      p.abdomen = [0.08, 0, 0];
      p.chest = [0.08, 0, 0];
      p.neck = [-0.35, 0, 0];
      p.shoulderL = [-1.42, 0, 0.05];
      p.shoulderR = [-1.42, 0, -0.05];
      p.elbowL = [-1.45, 0, 0];
      p.elbowR = [-1.45, 0, 0];
      palmsDown(p);
      p.ankleL = [0.6, 0, 0];
      p.ankleR = [0.6, 0, 0];
      p.contraction = 0.72 + b * 0.24;
      return p;
    }

    case 'wrist_pushup': {
      const lift = r;
      p.rootPos = [0, lerp(-0.56, -0.5, lift), 0.1];
      p.hips = [Math.PI / 2 - 0.24, 0, 0];
      p.neck = [-0.35, 0, 0];
      p.shoulderL = [-1.25, 0, 0.12];
      p.shoulderR = [-1.25, 0, -0.12];
      p.elbowL = [-0.08, 0, 0];
      p.elbowR = [-0.08, 0, 0];
      // Palms flat, then up onto the fingertips
      palmsDown(p);
      p.wristL = [lerp(1.4, 0.75, lift), 0, 0];
      p.wristR = [lerp(1.4, 0.75, lift), 0, 0];
      p.hipL = [-0.95, 0, 0.06];
      p.hipR = [-0.95, 0, -0.06];
      p.kneeL = [1.45, 0, 0];
      p.kneeR = [1.45, 0, 0];
      p.contraction = 0.3 + lift * 0.7;
      return p;
    }

    // === SIDE PLANK ===
    case 'side_plank': {
      p.rootPos = [0, -0.62 + b * 0.025, 0];
      p.hips = [0, 0, Math.PI / 2 - 0.12];
      p.abdomen = [0, 0, -0.08 + b * 0.03];
      p.chest = [0, 0, -0.04];
      p.shoulderR = [-0.1, 0, -1.42];
      p.elbowR = [-1.45, 0, 0];
      p.shoulderL = [0, 0, 1.52];
      p.elbowL = [0, 0, 0];
      p.hipL = [0, 0, 0.02];
      p.hipR = [0, 0, -0.02];
      p.contraction = 0.74 + b * 0.24;
      return p;
    }

    // === HOLLOW BODY HOLD ===
    case 'hollow_body': {
      p.rootPos = [0, -0.82, 0];
      p.hips = [-Math.PI / 2 - 0.08, 0, 0];
      p.abdomen = [0.22 + b * 0.04, 0, 0];
      p.chest = [0.26 + b * 0.03, 0, 0];
      p.neck = [0.22, 0, 0];
      p.shoulderL = [-2.65, 0, 0.12];
      p.shoulderR = [-2.65, 0, -0.12];
      p.pronL = p.pronR = Math.PI / 2;
      p.hipL = [-0.42 + b * 0.04, 0, 0.02];
      p.hipR = [-0.42 + b * 0.04, 0, -0.02];
      p.ankleL = [0.55, 0, 0];
      p.ankleR = [0.55, 0, 0];
      p.contraction = 0.78 + b * 0.2;
      return p;
    }

    // === BICYCLE CRUNCH ===
    case 'bicycle_crunch': {
      const twist = Math.sin(phase * Math.PI * 2); // -1..+1 alternating sides
      p.rootPos = [0, -0.82, 0];
      p.hips = [-Math.PI / 2, 0, 0];
      p.abdomen = [0.35, twist * 0.42, 0];
      p.chest = [0.32, twist * 0.25, 0];
      p.neck = [0.28, 0, 0];
      p.shoulderL = [-1.45, 0, 0.85];
      p.shoulderR = [-1.45, 0, -0.85];
      p.elbowL = [-1.95, 0, 0.4];
      p.elbowR = [-1.95, 0, -0.4];

      // Alternating legs pedaling!
      const lFlex = 0.5 + 0.5 * twist;
      const rFlex = 0.5 - 0.5 * twist;
      p.hipL = [lerp(-0.22, -1.55, lFlex), 0, 0.03];
      p.kneeL = [lerp(0.1, 1.55, lFlex), 0, 0];
      p.hipR = [lerp(-0.22, -1.55, rFlex), 0, -0.03];
      p.kneeR = [lerp(0.1, 1.55, rFlex), 0, 0];
      p.contraction = 0.5 + Math.abs(twist) * 0.5;
      return p;
    }

    // === SUPERMAN & PRONE Y-T-W RAISE ===
    case 'superman': {
      const lift = r;
      p.rootPos = [0, -0.82, 0];
      p.hips = [Math.PI / 2, 0, 0];
      p.abdomen = [lerp(0, -0.18, lift), 0, 0];
      p.chest = [lerp(0, -0.25, lift), 0, 0];
      p.neck = [-0.25, 0, 0];
      p.shoulderL = [lerp(-2.75, -2.95, lift), 0, 0.22];
      p.shoulderR = [lerp(-2.75, -2.95, lift), 0, -0.22];
      p.pronL = p.pronR = Math.PI;
      p.hipL = [lerp(0, 0.26, lift), 0, 0.05];
      p.hipR = [lerp(0, 0.26, lift), 0, -0.05];
      p.ankleL = [0.45, 0, 0];
      p.ankleR = [0.45, 0, 0];
      p.contraction = 0.28 + lift * 0.72;
      return p;
    }

    case 'ytw_raise': {
      // Smoothly sweep arms through Y -> T -> W positions!
      const lift = 0.5 - 0.5 * Math.cos(phase * Math.PI * 6);
      const shape = phase; // 0..0.33 Y, 0.33..0.66 T, 0.66..1.0 W
      const armAngle = shape < 0.33 ? -2.4 : shape < 0.66 ? -1.55 : -1.1;
      const elbowBend = shape < 0.66 ? -0.1 : -1.45;
      p.rootPos = [0, -0.84, 0];
      p.hips = [Math.PI / 2, 0, 0];
      p.chest = [-0.14 * lift, 0, 0];
      p.neck = [-0.3, 0, 0];
      p.shoulderL = [armAngle, 0, 0.75 + lift * 0.55];
      p.shoulderR = [armAngle, 0, -0.75 - lift * 0.55];
      p.elbowL = [elbowBend, 0, 0];
      p.elbowR = [elbowBend, 0, 0];
      p.contraction = 0.25 + lift * 0.75;
      return p;
    }

    // === GLUTE BRIDGE ===
    case 'glute_bridge': {
      const up = r;
      p.rootPos = [0, lerp(-0.82, -0.62, up), -0.06];
      // Hips rise while the shoulder blades and head stay on the mat
      p.hips = [lerp(-Math.PI / 2, -Math.PI / 2 - 0.45, up), 0, 0];
      p.abdomen = [lerp(0.08, 0.04, up), 0, 0];
      p.chest = [lerp(0.04, 0.16, up), 0, 0];
      p.neck = [lerp(0, 0.22, up), 0, 0];
      p.shoulderL = [0.22, 0, 0.28];
      p.shoulderR = [0.22, 0, -0.28];
      palmsDown(p);
      // Knees bent planted on mat
      p.hipL = [lerp(-1.25, -0.35, up), 0, 0.08];
      p.hipR = [lerp(-1.25, -0.35, up), 0, -0.08];
      p.kneeL = [lerp(1.95, 1.48, up), 0, 0];
      p.kneeR = [lerp(1.95, 1.48, up), 0, 0];
      p.ankleL = [-0.45, 0, 0];
      p.ankleR = [-0.45, 0, 0];
      p.contraction = 0.22 + up * 0.78;
      return p;
    }

    // === SQUAT FAMILY ===
    case 'squat': {
      const d = r;
      // Foot anchored flat on floor! Hip drops as thigh/shin bend cleanly
      const drop = d * 0.42;
      p.rootPos = [0, -drop, -d * 0.08];
      p.hips = [d * 0.48, 0, 0];
      p.abdomen = [d * 0.12, 0, 0];
      p.chest = [-d * 0.08, 0, 0];
      p.shoulderL = [lerp(-0.15, -1.48, d), 0, lerp(0.18, 0.12, d)];
      p.shoulderR = [lerp(-0.15, -1.48, d), 0, lerp(-0.18, -0.12, d)];
      p.pronL = p.pronR = d * Math.PI * 0.5;
      p.elbowL = [lerp(-0.12, -0.08, d), 0, 0];
      p.elbowR = [lerp(-0.12, -0.08, d), 0, 0];
      p.hipL = [lerp(0, -1.92, d), 0.14, 0.14];
      p.hipR = [lerp(0, -1.92, d), -0.14, -0.14];
      p.kneeL = [lerp(0.04, 2.02, d), 0, 0];
      p.kneeR = [lerp(0.04, 2.02, d), 0, 0];
      p.ankleL = [lerp(0, -0.56, d), 0, -0.08];
      p.ankleR = [lerp(0, -0.56, d), 0, 0.08];
      p.contraction = 0.25 + d * 0.75;
      return p;
    }

    case 'archer_squat': {
      const side = Math.sin(phase * Math.PI * 2); // -1 left side, +1 right side
      const d = Math.abs(side);
      const goL = Math.max(0, side);
      const goR = Math.max(0, -side);

      p.rootPos = [side * 0.26, -d * 0.36, -d * 0.04];
      p.hips = [d * 0.34, 0, 0];
      p.shoulderL = [lerp(-0.15, -1.35, d), 0, 0.22];
      p.shoulderR = [lerp(-0.15, -1.35, d), 0, -0.22];

      p.hipL = [-goL * 1.55 - goR * 0.22, 0.18, 0.42 + goR * 0.36];
      p.hipR = [-goR * 1.55 - goL * 0.22, -0.18, -0.42 - goL * 0.36];
      p.kneeL = [goL * 1.65, 0, 0];
      p.kneeR = [goR * 1.65, 0, 0];
      p.ankleL = [-goL * 0.42, 0, -0.25];
      p.ankleR = [-goR * 0.42, 0, 0.25];
      p.contraction = 0.25 + d * 0.75;
      return p;
    }

    case 'reverse_lunge': {
      const wave = Math.sin(phase * Math.PI * 2);
      const goL = Math.max(0, wave);
      const goR = Math.max(0, -wave);
      const d = Math.abs(wave);
      p.rootPos = [0, -d * 0.28, 0];
      p.hips = [d * 0.12, 0, 0];
      p.shoulderL = [lerp(0.1, -0.65, d), 0, 0.18];
      p.shoulderR = [lerp(0.1, -0.65, d), 0, -0.18];
      p.elbowL = [-1.05, 0, 0];
      p.elbowR = [-1.05, 0, 0];

      // Lead leg bends forward, trailing leg drops knee close to mat
      p.hipL = [lerp(0, -1.25, goL) + lerp(0, 0.48, goR), 0, 0.08];
      p.kneeL = [d * 1.32, 0, 0];
      p.hipR = [lerp(0, -1.25, goR) + lerp(0, 0.48, goL), 0, -0.08];
      p.kneeR = [d * 1.32, 0, 0];
      p.ankleL = [lerp(0, -0.25, goL) + lerp(0, 0.45, goR), 0, 0];
      p.ankleR = [lerp(0, -0.25, goR) + lerp(0, 0.45, goL), 0, 0];
      p.contraction = 0.22 + d * 0.78;
      return p;
    }

    case 'split_squat': {
      const d = r;
      p.rootPos = [0, lerp(-0.08, -0.34, d), 0];
      p.hips = [lerp(0.12, 0.22, d), 0, 0];
      p.shoulderL = [-0.2, 0, 0.2];
      p.shoulderR = [-0.2, 0, -0.2];
      p.elbowL = [-1.2, 0, 0];
      p.elbowR = [-1.2, 0, 0];
      p.hipL = [lerp(-0.42, -1.35, d), 0, 0.08];
      p.kneeL = [lerp(0.35, 1.38, d), 0, 0];
      p.hipR = [lerp(0.32, 0.56, d), 0, -0.08];
      p.kneeR = [lerp(0.38, 1.35, d), 0, 0];
      p.ankleL = [-d * 0.25, 0, 0];
      p.ankleR = [0.45, 0, 0];
      p.contraction = 0.25 + d * 0.75;
      return p;
    }

    // === HINGES: GOOD MORNING & SINGLE-LEG RDL ===
    case 'good_morning': {
      const d = r;
      p.rootPos = [0, -d * 0.06, -d * 0.14];
      p.hips = [d * 1.32, 0, 0];
      p.abdomen = [0.02, 0, 0];
      p.chest = [-0.04, 0, 0];
      // Hands behind head
      p.shoulderL = [-1.5, 0, 0.88];
      p.shoulderR = [-1.5, 0, -0.88];
      p.elbowL = [-1.95, 0, 0.5];
      p.elbowR = [-1.95, 0, -0.5];
      p.hipL = [-d * 1.15, 0, 0.08];
      p.hipR = [-d * 1.15, 0, -0.08];
      p.kneeL = [d * 0.22, 0, 0];
      p.kneeR = [d * 0.22, 0, 0];
      p.ankleL = [-d * 0.2, 0, 0];
      p.ankleR = [-d * 0.2, 0, 0];
      p.contraction = 0.25 + d * 0.75;
      return p;
    }

    case 'single_leg_rdl': {
      const d = r;
      p.rootPos = [0, -d * 0.04, 0];
      p.hips = [d * 1.35, 0, 0];
      p.chest = [-0.04, 0, 0];
      // Standing leg stays grounded near vertical, trailing leg sweeps straight back
      p.hipL = [-d * 1.25, 0, 0.05];
      p.kneeL = [d * 0.18, 0, 0];
      p.ankleL = [-d * 0.16, 0, 0];
      p.hipR = [d * 0.06, 0, -0.04];
      p.kneeR = [0.04, 0, 0];
      // Arms reach downward for balance
      p.shoulderL = [-d * 1.38, 0, 0.14];
      p.shoulderR = [-d * 1.38, 0, -0.14];
      p.contraction = 0.28 + d * 0.72;
      return p;
    }

    // === CALF RAISES ===
    case 'calf_raise': {
      const up = r;
      p.rootPos = [0, up * 0.095, 0];
      p.chest = [-0.04, 0, 0];
      p.shoulderL = [-0.15, 0, 0.18];
      p.shoulderR = [-0.15, 0, -0.18];
      p.hipL = [0, 0, 0.05];
      p.hipR = [0, 0, -0.05];
      p.ankleL = [up * 0.72, 0, -0.05];
      p.ankleR = [up * 0.72, 0, 0.05];
      p.contraction = 0.2 + up * 0.8;
      return p;
    }

    case 'single_calf_raise': {
      const up = r;
      p.rootPos = [0, up * 0.095, 0];
      p.shoulderL = [-0.25, 0, 0.35];
      p.shoulderR = [-0.25, 0, -0.35];
      p.hipL = [0, 0, 0.03];
      p.ankleL = [up * 0.74, 0, -0.03];
      // Right leg tucked behind left calf
      p.hipR = [0.1, 0, -0.06];
      p.kneeR = [1.25, 0, 0];
      p.ankleR = [0.45, 0, 0];
      p.contraction = 0.22 + up * 0.78;
      return p;
    }

    // === NECK CONTROL ===
    case 'neck_control': {
      const s = Math.sin(phase * Math.PI * 2);
      const c = Math.sin(phase * Math.PI * 4);
      p.chest = [-0.02, 0, 0];
      p.shoulderL = [0, 0, 0.22];
      p.shoulderR = [0, 0, -0.22];
      p.neck = [c * 0.22, s * 0.45, s * 0.08];
      p.head = [c * 0.18, s * 0.32, 0];
      p.hipL = [0, 0, 0.05];
      p.hipR = [0, 0, -0.05];
      p.contraction = 0.45 + 0.45 * Math.abs(s);
      return p;
    }
  }
}

/**
 * Smoothly damps every skeletal joint from current orientation toward target pose.
 * Zero allocations inside the frame loop.
 */
export function applyPoseDamped(
  joints: HumanoidJoints,
  target: JointPose,
  lambda: number,
  delta: number,
  hands?: HandPoser,
): void {
  const d = (a: number, b: number) => THREE.MathUtils.damp(a, b, lambda, delta);

  joints.root.position.set(
    d(joints.root.position.x, target.rootPos[0]),
    d(joints.root.position.y, target.rootPos[1]),
    d(joints.root.position.z, target.rootPos[2]),
  );

  const dampRot = (obj: THREE.Object3D, t: [number, number, number]) => {
    obj.rotation.set(d(obj.rotation.x, t[0]), d(obj.rotation.y, t[1]), d(obj.rotation.z, t[2]));
  };

  dampRot(joints.hips, target.hips);
  dampRot(joints.abdomen, target.abdomen);
  dampRot(joints.chest, target.chest);
  dampRot(joints.neck, target.neck);
  dampRot(joints.head, target.head);
  dampRot(joints.shoulderL, target.shoulderL);
  dampRot(joints.shoulderR, target.shoulderR);
  dampRot(joints.elbowL, target.elbowL);
  dampRot(joints.elbowR, target.elbowR);
  dampRot(joints.wristL, target.wristL);
  dampRot(joints.wristR, target.wristR);
  dampRot(joints.hipL, target.hipL);
  dampRot(joints.hipR, target.hipR);
  dampRot(joints.kneeL, target.kneeL);
  dampRot(joints.kneeR, target.kneeR);
  dampRot(joints.ankleL, target.ankleL);
  dampRot(joints.ankleR, target.ankleR);

  if (hands) {
    const st = hands.state;
    st.pronL = d(st.pronL, target.pronL);
    st.pronR = d(st.pronR, target.pronR);
    st.gripL = d(st.gripL, target.gripL);
    st.gripR = d(st.gripR, target.gripR);
    hands.apply();
  }
}
