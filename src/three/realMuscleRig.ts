import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { SUB_MUSCLES } from '../data/subMuscles';
import type { MuscleId, SubMuscleId } from '../types/anatomy';
import {
  bakeAnatomicalCreviceAO,
  clipGeometryByDistance,
  createMuscleFiberPBRMaps,
  generateAnatomicalFiberUVs,
  splitGeometryIntoSubHeads,
} from './muscleDetail';
import { extremePointsCollector, type ContactProbes } from './groundContact';
import { SkinWeightField, smoothSkinWeights } from './skinTransfer';
import {
  ellipsoidSdf,
  meshSdf,
  ShellRegion,
  smoothUnion,
  taperedCapsuleSdf,
  type CoreOptions,
  type Sdf,
} from './extremityShells';
import {
  boneName,
  buildBand,
  buildFoot,
  buildHand,
  buildMalleoli,
  DIGITS,
  digitRotation,
  fitBand,
  GRIP_FLOOR,
  GRIP_RELAXED,
  GRIP_FIST,
  HAND,
  handKinematics,
  handWeights,
  mirrorGeometry,
  poseHandPoints,
  twistBlend,
  TWIST_SEGMENTS,
  type BandShape,
  type Digit,
  type HandKinematics,
  type Side,
} from './handsFeet';

export interface HumanoidJoints {
  root: THREE.Object3D;
  hips: THREE.Object3D;
  abdomen: THREE.Object3D;
  chest: THREE.Object3D;
  neck: THREE.Object3D;
  head: THREE.Object3D;
  shoulderL: THREE.Object3D;
  shoulderR: THREE.Object3D;
  elbowL: THREE.Object3D;
  elbowR: THREE.Object3D;
  wristL: THREE.Object3D;
  wristR: THREE.Object3D;
  hipL: THREE.Object3D;
  hipR: THREE.Object3D;
  kneeL: THREE.Object3D;
  kneeR: THREE.Object3D;
  ankleL: THREE.Object3D;
  ankleR: THREE.Object3D;
}

export type NonMuscleZone = 'headShell' | 'tendon' | 'deep';

export interface RealHumanoidRig {
  /** Scene root containing both skeleton hierarchy & skinned meshes (always at identity!) */
  sceneNode: THREE.Group;
  /** Animated movement root (real meters, y=0 at floor!) */
  root: THREE.Group;
  /** Anatomical joint bones matching HumanoidJoints interface */
  joints: HumanoidJoints;
  /** Selectable real skeletal muscle SkinnedMeshes (raycast layer 1) */
  selectableMeshes: THREE.Mesh[];
  /**
   * Fits each selectable mesh's bounding sphere to its current pose. three.js computes a
   * skinned mesh's sphere once and keeps it, so a raycast after the pose changes misses
   * whatever moved out of it; call this before raycasting
   */
  refreshPickBounds: () => void;
  /** Shared PBR materials per fine-grained SubMuscleId */
  muscleMaterials: Record<SubMuscleId, THREE.MeshPhysicalMaterial>;
  /** World anchor Object3Ds per SubMuscleId for projected labels & glow light */
  muscleAnchors: Record<SubMuscleId, THREE.Object3D>;
  /** Per-material highlight uniforms (red anatomical-atlas tint, fades toward tendon ends) */
  highlightUniforms: Record<SubMuscleId, MuscleHighlightUniforms>;
  /** Bone-local extreme points of the geometry each bone drives (for floor contact) */
  contactProbes: ContactProbes;
  /** Forearm twist and finger pose of both hands */
  hands: HandPoser;
  /** Swap the non-highlighted figure palette between light atlas ivory and dark obsidian */
  applyPalette: (theme: 'studio' | 'obsidian') => void;
  dispose: () => void;
}

/** Forearm twist and finger pose of both hands */
export interface HandPoser {
  /**
   * Current pose. Pronation (rad) turns the forearm from the anatomical palms-forward
   * position: π puts the palm backwards (flat on the floor in a push-up, overhand on a bar).
   * Grip: 0 = flat hand, ~0.28 relaxed, 1 = fingers wrapped round a bar.
   */
  state: { pronL: number; pronR: number; gripL: number; gripR: number };
  /** Writes `state` to the forearm twist and finger bones */
  apply: () => void;
  /**
   * Per hand, in wrist bone space (muscles.glb units): centre of the bar in a full grip, the
   * direction across the palm the bar runs along, and the direction the palm faces
   */
  grip: Record<Side, { centre: THREE.Vector3; across: THREE.Vector3; palm: THREE.Vector3 }>;
}

export interface MuscleHighlightUniforms {
  uHlColor: { value: THREE.Color };
  uHlAmt: { value: number };
}

/** Light medical-atlas palette (matches classic white anatomical renders) */
export const FIGURE_PALETTE = {
  studio: {
    muscle: 0xb4b5b7,
    deep: 0xa3a4a6,
    tendon: 0xeeeeec,
    core: 0x9c9ea1,
    extremity: 0xa9aaac,
    bone: 0xd9d3c4,
  },
  obsidian: {
    muscle: 0x3d444d,
    deep: 0x252a30,
    tendon: 0x737a72,
    core: 0x2b3036,
    extremity: 0x2c3137,
    bone: 0x5f5c55,
  },
} as const;

/**
 * Bakes a per-vertex `aBelly` weight (0 at the tendon ends of a muscle, 1 across its
 * fleshy belly) by projecting every vertex onto the mesh's principal (longest) axis.
 * Lets the red highlight fade softly into white tendons like an anatomy atlas plate.
 */
function bakeMuscleBelly(geo: THREE.BufferGeometry): void {
  const out = bellyProfile(geo, (t) => smoothstep(0.0, 0.16, t) * (1 - smoothstep(0.84, 1.0, t)));
  geo.setAttribute('aBelly', new THREE.Float32BufferAttribute(out, 1));
}

/**
 * `profile(t)` per vertex, t = 0..1 along the muscle's long axis (each body side on its own).
 * With `oriented`, t runs from the proximal end (towards the trunk, or up) to the distal end.
 */
function bellyProfile(geo: THREE.BufferGeometry, profile: (t: number) => number, oriented = false): Float32Array {
  const pos = geo.attributes.position as THREE.BufferAttribute;
  const n = pos.count;
  const out = new Float32Array(n).fill(1);
  // muscles.glb stores left & right muscles in ONE mesh: analyse each body side on its own
  const left: number[] = [];
  const right: number[] = [];
  for (let i = 0; i < n; i++) (pos.getX(i) >= 0 ? left : right).push(i);
  bakeBellyForSubset(pos, left, out, profile, oriented);
  bakeBellyForSubset(pos, right, out, profile, oriented);
  return out;
}

/**
 * Bulky athletic build: how far (muscles.glb units, ~2.7 mm each 0.01) each muscle's belly is
 * filled out along its surface normals, and where along the muscle (0 = proximal end, 1 = distal
 * end) the fullness peaks. Tendon ends and attachments stay in place. The superficial muscles that
 * shape the figure get the most; the deep ones get less than the muscles over them, so they never
 * show through.
 */
interface BulkShape {
  amount: number;
  peak?: number;
  /** Extra mask by rest position (muscles.glb units), 0..1 */
  fade?: (x: number, y: number, z: number) => number;
}

/** Group defaults for muscles the table below does not name */
const BULK: Partial<Record<MuscleId | NonMuscleZone, number>> = {
  chest: 0.03,
  delts: 0.03,
  biceps: 0.03,
  triceps: 0.03,
  forearms: 0.016,
  traps: 0.03,
  lats: 0.035,
  upperBack: 0.02,
  lowerBack: 0.012,
  abs: 0.016,
  obliques: 0.016,
  glutes: 0.012,
  quads: 0.03,
  hamstrings: 0.035,
  calves: 0.016,
  neck: 0.01,
};

const MUSCLE_BULK: Record<string, BulkShape> = {
  // Shoulders, chest and arms
  deltoid: { amount: 0.099, peak: 0.42 },
  'pectoralis-major': { amount: 0.09, peak: 0.55 },
  'biceps-brachii': { amount: 0.08, peak: 0.55 },
  brachialis: { amount: 0.058, peak: 0.62 },
  coracobrachialis: { amount: 0.025 },
  // Deep under the pecs and the shoulder blade
  subclavius: { amount: 0.013 },
  subscapularis: { amount: 0.019 },
  'triceps-brachii': { amount: 0.08, peak: 0.4 },
  anconeus: { amount: 0.018 },
  // Forearms: the bellies sit high, the tendons run down to the wrist band
  brachioradialis: { amount: 0.07, peak: 0.28 },
  'extensor-carpi-radialis-longus': { amount: 0.054, peak: 0.3 },
  'extensor-carpi-radialis-brevis': { amount: 0.048, peak: 0.32 },
  'extensor-digitorum': { amount: 0.048, peak: 0.32 },
  'extensor-carpi-ulnaris': { amount: 0.045, peak: 0.32 },
  'flexor-carpi-radialis': { amount: 0.051, peak: 0.3 },
  'flexor-carpi-ulnaris': { amount: 0.051, peak: 0.3 },
  'palmaris-longus': { amount: 0.042, peak: 0.3 },
  'flexor-digitorum-superficialis': { amount: 0.048, peak: 0.32 },
  'pronator-teres': { amount: 0.048, peak: 0.4 },
  // Upper back and neck: traps and lats give the V-taper
  trapezius: { amount: 0.08, peak: 0.3 },
  'levator-scapulae': { amount: 0.048 },
  // Not up into the armpit: there the lat is a thin free edge that a raised arm pulls out
  'latissimus-dorsi': { amount: 0.075, peak: 0.5, fade: (_x, y) => 1 - smoothstep(1.42, 1.7, y) },
  'teres-major': { amount: 0.06, peak: 0.5 },
  'teres-minor': { amount: 0.048 },
  infraspinatus: { amount: 0.067, peak: 0.45 },
  supraspinatus: { amount: 0.025 },
  'rhomboid-major': { amount: 0.025 },
  'rhomboid-minor': { amount: 0.022 },
  'serratus-posterior-superior': { amount: 0.013 },
  sternocleidomastoid: { amount: 0.048, peak: 0.55 },
  'splenius-capitis': { amount: 0.032 },
  'splenius-cervicis': { amount: 0.02 },
  'scalenus-anterior': { amount: 0.018 },
  'scalenus-medius': { amount: 0.018 },
  'scalenus-posterior': { amount: 0.018 },
  // Trunk
  'serratus-anterior': { amount: 0.045 },
  'external-oblique': { amount: 0.035, peak: 0.45 },
  'rectus-abdominis': { amount: 0.038 },
  iliocostalis: { amount: 0.051 },
  longissimus: { amount: 0.054 },
  spinalis: { amount: 0.038 },
  // Hips and thighs
  'gluteus-maximus': { amount: 0.083, peak: 0.45 },
  'gluteus-medius': { amount: 0.064, peak: 0.4 },
  'tensor-fasciae-latae': { amount: 0.048 },
  'rectus-femoris': { amount: 0.075, peak: 0.42 },
  'vastus-lateralis': { amount: 0.085, peak: 0.45 },
  'vastus-medialis': { amount: 0.074, peak: 0.68 },
  'vastus-intermedius': { amount: 0.033 },
  sartorius: { amount: 0.035 },
  gracilis: { amount: 0.042 },
  'adductor-longus': { amount: 0.058, peak: 0.35 },
  'adductor-magnus': { amount: 0.064, peak: 0.4 },
  'adductor-brevis': { amount: 0.025 },
  'adductor-minimus': { amount: 0.025 },
  pectineus: { amount: 0.03 },
  'biceps-femoris': { amount: 0.077, peak: 0.45 },
  semitendinosus: { amount: 0.067, peak: 0.4 },
  semimembranosus: { amount: 0.074, peak: 0.55 },
  // Lower legs: the calf bulges high, the shin muscles too
  gastrocnemius: { amount: 0.098, peak: 0.32 },
  soleus: { amount: 0.075, peak: 0.5 },
  'tibialis-anterior': { amount: 0.058, peak: 0.3 },
  'fibularis-longus': { amount: 0.048, peak: 0.3 },
  'extensor-digitorum-longus': { amount: 0.035, peak: 0.3 },
};

/** Rounded bump from end to end of a muscle, highest at `peak` */
function bellyBump(t: number, peak: number): number {
  const u = clamp((t - 0.03) / 0.94, 0, 1);
  const v = u < peak ? (0.5 * u) / peak : 0.5 + (0.5 * (u - peak)) / (1 - peak);
  return Math.pow(Math.sin(Math.PI * v), 0.5);
}

/** How close to the midline bulk may push a vertex (GLB units) */
const BULK_MIDLINE_GAP = 0.008;

function bulkUp(geo: THREE.BufferGeometry, normName: string, cls: MuscleId | NonMuscleZone): void {
  const shape = MUSCLE_BULK[normName] ?? (BULK[cls] ? { amount: BULK[cls]! } : null);
  if (!shape) return;
  const peak = shape.peak ?? 0.5;
  if (!geo.attributes.normal) geo.computeVertexNormals();
  const mask = bellyProfile(geo, (t) => bellyBump(t, peak), true);
  const pos = geo.attributes.position as THREE.BufferAttribute;
  const nrm = geo.attributes.normal as THREE.BufferAttribute;
  for (let i = 0; i < pos.count; i++) {
    const x = pos.getX(i);
    const d = shape.amount * mask[i] * (shape.fade ? shape.fade(x, pos.getY(i), pos.getZ(i)) : 1);
    // Never past the midline: a vertex rides the limb on its side of x = 0, so an inner thigh
    // swelling across it would follow the other leg and stretch a sheet between them
    const sx = Math.sign(x);
    const keep = Math.min(Math.abs(x), BULK_MIDLINE_GAP);
    const nx = sx !== 0 ? sx * Math.max(keep, sx * (x + nrm.getX(i) * d)) : x;
    pos.setXYZ(i, nx, pos.getY(i) + nrm.getY(i) * d, pos.getZ(i) + nrm.getZ(i) * d);
  }
  pos.needsUpdate = true;
}

function bakeBellyForSubset(
  pos: THREE.BufferAttribute,
  ids: number[],
  out: Float32Array,
  profile: (t: number) => number,
  oriented = false,
): void {
  const n = ids.length;
  if (n < 8) return;
  let mx = 0, my = 0, mz = 0;
  for (const i of ids) {
    mx += pos.getX(i);
    my += pos.getY(i);
    mz += pos.getZ(i);
  }
  mx /= n; my /= n; mz /= n;
  let xx = 0, xy = 0, xz = 0, yy = 0, yz = 0, zz = 0;
  for (const i of ids) {
    const dx = pos.getX(i) - mx;
    const dy = pos.getY(i) - my;
    const dz = pos.getZ(i) - mz;
    xx += dx * dx; xy += dx * dy; xz += dx * dz;
    yy += dy * dy; yz += dy * dz; zz += dz * dz;
  }
  // Power iteration for the dominant eigenvector (the muscle's long axis)
  let ax = 0.3, ay = 1, az = 0.2;
  for (let k = 0; k < 24; k++) {
    const nx = xx * ax + xy * ay + xz * az;
    const ny = xy * ax + yy * ay + yz * az;
    const nz = xz * ax + yz * ay + zz * az;
    const len = Math.hypot(nx, ny, nz) || 1;
    ax = nx / len; ay = ny / len; az = nz / len;
  }
  // Distal is down the limbs and out along the arms: point the axis that way
  if (oriented && ax * Math.sign(mx) * 0.6 - ay < 0) {
    ax = -ax; ay = -ay; az = -az;
  }
  let tMin = Infinity, tMax = -Infinity;
  for (const i of ids) {
    const t = (pos.getX(i) - mx) * ax + (pos.getY(i) - my) * ay + (pos.getZ(i) - mz) * az;
    if (t < tMin) tMin = t;
    if (t > tMax) tMax = t;
  }
  const range = Math.max(1e-5, tMax - tMin);
  for (const i of ids) {
    const t =
      ((pos.getX(i) - mx) * ax + (pos.getY(i) - my) * ay + (pos.getZ(i) - mz) * az - tMin) / range;
    out[i] = profile(t);
  }
}

/** Exact measured scale converting OrganUI muscles.glb units (h=6.586) to 1.80m human height */
const GLB_MIN_Y = -3.2932;
const GLB_HEIGHT = 6.5862;
export const HUMAN_SCALE = 1.8 / GLB_HEIGHT; // ~0.2733

/** Anatomical joint positions measured from public/models/muscles.glb local space */
const BASE_BONE_GLB = {
  hips: new THREE.Vector3(0, -0.02, -0.08),
  abdomen: new THREE.Vector3(0, 0.56, -0.05),
  chest: new THREE.Vector3(0, 1.36, -0.08),
  neck: new THREE.Vector3(0, 2.18, -0.1),
  head: new THREE.Vector3(0, 2.58, -0.05),
  shoulderL: new THREE.Vector3(0.68, 1.98, -0.14),
  shoulderR: new THREE.Vector3(-0.68, 1.98, -0.14),
  elbowL: new THREE.Vector3(0.86, 1.0, -0.1),
  elbowR: new THREE.Vector3(-0.86, 1.0, -0.1),
  // Wrist pivot between the scaphoid and lunate (radiocarpal joint) of the real skeleton
  wristL: new THREE.Vector3(...HAND.L.wrist),
  wristR: new THREE.Vector3(...HAND.R.wrist),
  hipL: new THREE.Vector3(0.34, -0.08, -0.1),
  hipR: new THREE.Vector3(-0.34, -0.08, -0.1),
  kneeL: new THREE.Vector3(0.35, -1.66, -0.04),
  kneeR: new THREE.Vector3(-0.35, -1.66, -0.04),
  ankleL: new THREE.Vector3(0.35, -3.02, -0.14),
  ankleR: new THREE.Vector3(-0.35, -3.02, -0.14),
};
type BaseBoneKey = keyof typeof BASE_BONE_GLB;
type TwistBoneKey = `forearm${Side}${number}`;
type DigitBoneKey = `${Digit}${Side}${number}`;
type BoneKey = BaseBoneKey | TwistBoneKey | DigitBoneKey;

const SIDES: Side[] = ['L', 'R'];
const HAND_KIN: Record<Side, HandKinematics> = { L: handKinematics('L'), R: handKinematics('R') };

/** Rest position of every bone (identity rest rotations) */
const BONE_WORLD_GLB = { ...BASE_BONE_GLB } as Record<BoneKey, THREE.Vector3>;
for (const side of SIDES) {
  const elbow = BASE_BONE_GLB[`elbow${side}`];
  const wrist = BASE_BONE_GLB[`wrist${side}`];
  // Forearm twist bones from the elbow to the wrist: pronation is shared out along the forearm
  for (let k = 1; k <= TWIST_SEGMENTS; k++) {
    BONE_WORLD_GLB[boneName.twist(side, k) as TwistBoneKey] = elbow.clone().lerp(wrist, k / TWIST_SEGMENTS);
  }
  for (const d of DIGITS) {
    HAND_KIN[side].digits[d].pivots.forEach((p, j) => {
      BONE_WORLD_GLB[boneName.digit(d, side, j + 1) as DigitBoneKey] = p.clone();
    });
  }
}

const ALL_SUB_MUSCLE_IDS = Object.keys(SUB_MUSCLES) as SubMuscleId[];

/**
 * Maps every one of the 177 real anatomical skeletal muscle names inside
 * OrganUI's muscles.glb to a fine-grained SubMuscleId (or smooth obsidian
 * cranium/hand/foot zone). Multi-head single meshes are split cleanly below.
 */
export function classifySubMuscleName(name: string): SubMuscleId | NonMuscleZone {
  const n = name.toLowerCase();

  // Head / facial muscles -> not drawn; the smooth silhouette head replaces them
  if (
    /^(frontalis|occipitalis|epicranial|temporoparietalis|orbicularis|corrugator|procerus|nasalis|depressor-|levator-labii|zygomaticus|levator-anguli|risorius|buccinator|mentalis|masseter|temporalis|medial-pterygoid|lateral-pterygoid)/.test(
      n,
    )
  ) {
    return 'headShell';
  }

  // Neck
  if (
    /^(sternocleidomastoid|platysma|digastric|stylohyoid|mylohyoid|geniohyoid|sternohyoid|omohyoid|sternothyroid|thyrohyoid|scalenus|longus-|rectus-capitis|obliquus-capitis|splenius)/.test(
      n,
    )
  ) {
    return 'neck_front';
  }

  // Traps (trapezius is triangle-split into upper / mid below)
  if (n === 'trapezius' || n === 'levator-scapulae') return 'traps_upper';

  // Lats (latissimus-dorsi is triangle-split into upper / lower below)
  if (n === 'latissimus-dorsi') return 'lats_upper';

  // Upper Back (rhomboids, rotator cuff posterior, teres)
  if (
    /^(rhomboid|infraspinatus|supraspinatus|teres-major|teres-minor|serratus-posterior-superior)/.test(
      n,
    )
  ) {
    return 'upper_back';
  }

  // Lower Back (erector spinae & lumbar stabilizers)
  if (
    /^(iliocostalis|longissimus|spinalis|semispinalis|multifidus|rotatores|interspinales|intertransversarii|levatores-costarum|quadratus-lumborum|serratus-posterior-inferior)/.test(
      n,
    )
  ) {
    return 'lower_back';
  }

  // Chest (pectoralis-major is triangle-split into upper / mid / lower below)
  if (/^(pectoralis-major|subclavius)/.test(n)) return 'chest_mid';

  // Abs (rectus-abdominis is triangle-split into upper / lower below)
  if (n === 'rectus-abdominis') return 'abs_upper';
  if (n === 'pyramidalis') return 'abs_lower';

  // Obliques vs Serratus Anterior
  if (n === 'external-oblique') return 'obliques_ext';
  if (n === 'serratus-anterior') return 'serratus';

  // Delts (deltoid is triangle-split into front / side / rear below)
  if (n === 'deltoid' || n === 'subscapularis') return 'delt_front';

  // Biceps vs Brachialis
  if (n === 'brachialis') return 'brachialis';
  if (/^(biceps-brachii|coracobrachialis)$/.test(n)) return 'biceps_brachii';

  // Triceps (triceps-brachii is triangle-split into long / lateral below)
  if (n === 'triceps-brachii') return 'triceps_long';
  if (n === 'anconeus') return 'triceps_lateral';

  // Calves, lower leg, shin & Achilles tendon (checked BEFORE forearms!)
  if (n === 'calcaneal-tendon') return 'tendon';
  if (/^(gastrocnemius|plantaris|popliteus)/.test(n)) return 'calf_gastroc';
  if (/^(soleus|flexor-digitorum-longus|flexor-hallucis-longus|tibialis-posterior)/.test(n)) {
    return 'calf_soleus';
  }
  if (
    /^(tibialis-anterior|extensor-hallucis-longus|extensor-digitorum-longus|fibularis-)/.test(n)
  ) {
    return 'shin_tibialis';
  }

  // Foot intrinsic muscles -> deep obsidian (checked BEFORE forearms!)
  if (
    n.includes('-foot') ||
    /^(extensor-digitorum-brevis|extensor-hallucis-brevis|abductor-hallucis|flexor-digitorum-brevis|quadratus-plantae|flexor-hallucis-brevis|adductor-hallucis|plantar-interossei)/.test(
      n,
    )
  ) {
    return 'deep';
  }

  // Forearms: flexors vs brachioradialis/extensors
  if (
    /^(pronator|flexor-carpi|palmaris-longus|flexor-digitorum-superficialis|flexor-digitorum-profundus|flexor-pollicis-longus)/.test(
      n,
    )
  ) {
    return 'forearm_flexors';
  }
  if (
    /^(brachioradialis|supinator|extensor-carpi|extensor-digitorum$|extensor-digiti-minimi|abductor-pollicis-longus|extensor-pollicis|extensor-indicis)/.test(
      n,
    )
  ) {
    return 'forearm_extensors';
  }

  // Glutes: Maximus vs Medius/Minimus/TFL
  if (/^(gluteus-medius|gluteus-minimus|tensor-fasciae-latae)/.test(n)) return 'glute_med';
  if (/^(gluteus-maximus|piriformis|gemellus|obturator|quadratus-femoris)/.test(n)) {
    return 'glute_max';
  }

  // Quads & Inner Thigh (Chart: Rectus Femoris + Sartorius, Vastus Lateralis, Vastus Medialis & Adductors)
  if (/^(rectus-femoris|sartorius)/.test(n)) return 'quad_rectus';
  if (n === 'vastus-lateralis') return 'quad_outer';
  if (
    /^(vastus-medialis|vastus-intermedius|gracilis|pectineus|adductor-longus|adductor-brevis|adductor-magnus|adductor-minimus)$/.test(
      n,
    )
  ) {
    return 'quad_inner';
  }

  // Hamstrings: Biceps Femoris (Outer) vs Semitendinosus/Membranosus (Inner)
  if (n === 'biceps-femoris') return 'ham_outer';
  if (/^(semitendinosus|semimembranosus)$/.test(n)) return 'ham_inner';

  // Hands, feet & deep pelvic/intercostal fascia -> sleek deep matte obsidian
  return 'deep';
}

/**
 * Ordered signed-distance splits for multi-head GLB meshes following the Human Muscular System chart.
 * Evaluated via welded triangle-plane clipping so every sub-muscle seam is razor-smooth.
 */
const MULTI_HEAD_SPLITS: Record<
  string,
  {
    splits: Array<{
      evalDist: (x: number, y: number, z: number) => number;
      negId: SubMuscleId;
    }>;
    finalPosId: SubMuscleId;
  }
> = {
  'pectoralis-major': {
    splits: [
      {
        // Lower costal sweep dips beneath sternum then curves up smoothly into the armpit (matches chart)
        evalDist: (x, y) => {
          const ax = Math.abs(x);
          const lowerY =
            1.54 - clamp(ax - 0.1, 0, 0.25) * 0.48 + clamp(ax - 0.35, 0, 0.32) * 0.72;
          return y - lowerY;
        },
        negId: 'chest_lower',
      },
      {
        // Clavicular upper chest fan band slopes gently downward from sternum to front deltoid
        evalDist: (x, y) => y - (1.86 - clamp(Math.abs(x) - 0.1, 0, 0.52) * 0.14),
        negId: 'chest_mid',
      },
    ],
    finalPosId: 'chest_upper',
  },
  deltoid: {
    splits: [
      // Rounded teardrop lateral cap (Z span -0.40 -> +0.08 split cleanly into anatomical thirds)
      {
        evalDist: (_x, y, z) => z - (-0.24 + (y - 1.85) * 0.1),
        negId: 'delt_rear',
      },
      {
        evalDist: (_x, y, z) => z - (-0.08 - (y - 1.85) * 0.08),
        negId: 'delt_side',
      },
    ],
    finalPosId: 'delt_front',
  },
  'rectus-abdominis': {
    // Split directly inside the natural umbilical tendinous intersection (matches chart 4-row abs)
    splits: [{ evalDist: (_x, y) => y - 0.72, negId: 'abs_lower' }],
    finalPosId: 'abs_upper',
  },
  trapezius: {
    // Diamond/kite upper-to-mid trap division sweeping along the scapular spine
    splits: [
      {
        evalDist: (x, y) => y - (2.02 + clamp(Math.abs(x) - 0.08, 0, 0.55) * 0.22),
        negId: 'traps_mid',
      },
    ],
    finalPosId: 'traps_upper',
  },
  'latissimus-dorsi': {
    // Fan split dividing upper horizontal wing from lower diagonal sweep into thoracolumbar fascia
    splits: [
      {
        evalDist: (x, y) => y - (1.14 + clamp(Math.abs(x) - 0.18, 0, 0.45) * 0.18),
        negId: 'lats_lower',
      },
    ],
    finalPosId: 'lats_upper',
  },
  'triceps-brachii': {
    // Slight diagonal horseshoe separation between medial long head and outer lateral head
    splits: [
      {
        evalDist: (x, y) => Math.abs(x) - (0.77 + (y - 1.45) * 0.04),
        negId: 'triceps_long',
      },
    ],
    finalPosId: 'triceps_lateral',
  },
};

/**
 * Signed distance to the posterior thoracolumbar fascia diamond/kite shown on the chart.
 * Negative = inside silver-ivory fascia sheet; Positive = muscular latissimus dorsi wing.
 */
function thoracolumbarFasciaDist(x: number, y: number): number {
  if (y > 1.24) return 1;
  const maxW =
    y < 0.7
      ? THREE.MathUtils.lerp(0.06, 0.24, clamp((y - 0.29) / 0.41, 0, 1))
      : THREE.MathUtils.lerp(0.24, 0.025, clamp((y - 0.7) / 0.5, 0, 1));
  return Math.abs(x) - maxW;
}

const MULTI_HEAD_MESHES = new Set<string>([
  'pectoralis-major',
  'deltoid',
  'rectus-abdominis',
  'trapezius',
  'latissimus-dorsi',
  'triceps-brachii',
]);

/**
 * Meshes that bury sculpted surface anatomy or cause overlapping z-fighting seams
 * (e.g. deep abdominal sheets covering the 6-pack, internal ribcage sheets, etc.).
 */
const SKIP_MESHES = new Set<string>([
  'internal-oblique',
  'transversus-abdominis',
  'linea-alba',
  'internal-intercostals',
  'innermost-intercostals',
  'transversus-thoracis',
  'diaphragm',
  'pectoralis-minor',
  'external-anal-sphincter',
  // Thin sheet over the jaw and neck; the silhouette head and neck column replace it
  'platysma',
]);

/** Outer lateral X boundary of rectus-abdominis at height y (GLB units) */
function rectusOuterX(y: number): number {
  if (y < 0.0) return 0.11;
  if (y < 0.15) return THREE.MathUtils.lerp(0.11, 0.2, y / 0.15);
  if (y < 0.45) return THREE.MathUtils.lerp(0.2, 0.275, (y - 0.15) / 0.3);
  if (y < 0.9) return THREE.MathUtils.lerp(0.275, 0.295, (y - 0.45) / 0.45);
  if (y < 1.25) return THREE.MathUtils.lerp(0.295, 0.312, (y - 0.9) / 0.35);
  return 0.312;
}

/** Lower contour Y of pectoralis-major front border at |x| (GLB units, matches chart fan sweep) */
function pecLowerY(ax: number): number {
  if (ax < 0.1) return THREE.MathUtils.lerp(1.54, 1.48, ax / 0.1);
  if (ax < 0.32) return THREE.MathUtils.lerp(1.48, 1.24, (ax - 0.1) / 0.22);
  return THREE.MathUtils.lerp(1.24, 1.48, clamp((ax - 0.32) / 0.26, 0, 1));
}

/**
 * Smoothly clips the flat front aponeurosis sheet off `external-oblique` using exact
 * welded triangle-plane clipping along `rectusOuterX(y)` and `pecLowerY(ax)` so the
 * lateral oblique borders and lower pectoralis contour are razor-clean with zero sawtooth teeth.
 */
function clipExternalObliqueAponeurosis(geo: THREE.BufferGeometry): THREE.BufferGeometry {
  // Pass 1: Clip front sheet covering the sculpted six-pack (keep |x| >= rectusOuterX(y) - 0.012 on front)
  const pass1 = clipGeometryByDistance(
    geo,
    (x, y, z) => Math.max(0.06 - z, Math.abs(x) - (rectusOuterX(y) - 0.012)),
    { keepNeg: false, keepPos: true, seamDarken: 0.74 },
  );
  let cur = pass1.posGeo ?? geo.clone();

  // Pass 2: Clip front upper flap colliding with lower pectoralis major border
  const pass2 = clipGeometryByDistance(
    cur,
    (x, y, z) => {
      const ax = Math.abs(x);
      return Math.max(0.16 - z, ax - 0.44, pecLowerY(ax) - 0.01 - y);
    },
    { keepNeg: false, keepPos: true, seamDarken: 0.78 },
  );
  cur.dispose();
  cur = pass2.posGeo ?? geo.clone();

  // Gently tuck surviving medial/upper front seam vertices backward beneath rectus & pec borders
  const pos = cur.attributes.position as THREE.BufferAttribute;
  for (let i = 0; i < pos.count; i++) {
    const ax = Math.abs(pos.getX(i));
    const y = pos.getY(i);
    const z = pos.getZ(i);
    const cutX = rectusOuterX(y);
    if (z > 0.1 && ax < cutX + 0.04) {
      const t = 1 - smoothstep(cutX - 0.015, cutX + 0.04, ax);
      pos.setZ(i, z - t * 0.024);
    }
    if (z > 0.2 && y > 1.18) {
      const tp = smoothstep(1.18, 1.36, y);
      pos.setZ(i, pos.getZ(i) - tp * 0.022);
    }
  }
  pos.needsUpdate = true;
  return cur;
}

/**
 * Smoothly tucks the upper overlapping front margin of `rectus-abdominis` beneath the
 * curved lower border of `pectoralis-major` so zero jagged triangles clip through the chest.
 */
function tuckRectusUnderPecs(geo: THREE.BufferGeometry): void {
  const pos = geo.attributes.position as THREE.BufferAttribute;
  for (let i = 0; i < pos.count; i++) {
    const ax = Math.abs(pos.getX(i));
    const y = pos.getY(i);
    const z = pos.getZ(i);
    if (z > 0.28) {
      const borderY = pecLowerY(ax) - 0.02;
      if (y > borderY) {
        const t = smoothstep(borderY, borderY + 0.14, y);
        pos.setZ(i, z - t * 0.068);
      }
      // Subtle forward sculptural fullness on the lower-mid six-pack bellies (kept smooth)
      const bellyMask = smoothstep(0.18, 0.42, y) * (1 - smoothstep(1.18, 1.32, y));
      const sideMask = 1 - smoothstep(0.06, 0.24, Math.abs(ax - 0.13));
      pos.setZ(i, pos.getZ(i) + bellyMask * sideMask * 0.012);
    }
  }
  pos.needsUpdate = true;
  geo.computeVertexNormals();
}

function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

function smoothstep(a: number, b: number, x: number): number {
  const t = clamp((x - a) / (b - a), 0, 1);
  return t * t * (3 - 2 * t);
}

/** Parent of every bone in the skeleton hierarchy */
const BONE_PARENT = {
  hips: null,
  abdomen: 'hips',
  chest: 'abdomen',
  neck: 'chest',
  head: 'neck',
  shoulderL: 'chest',
  shoulderR: 'chest',
  elbowL: 'shoulderL',
  elbowR: 'shoulderR',
  wristL: boneName.twist('L', TWIST_SEGMENTS),
  wristR: boneName.twist('R', TWIST_SEGMENTS),
  hipL: 'hips',
  hipR: 'hips',
  kneeL: 'hipL',
  kneeR: 'hipR',
  ankleL: 'kneeL',
  ankleR: 'kneeR',
} as Record<BoneKey, BoneKey | null>;
for (const side of SIDES) {
  for (let k = 1; k <= TWIST_SEGMENTS; k++) {
    BONE_PARENT[boneName.twist(side, k) as BoneKey] = (k === 1 ? `elbow${side}` : boneName.twist(side, k - 1)) as BoneKey;
  }
  for (const d of DIGITS) {
    for (let j = 1; j <= 3; j++) {
      BONE_PARENT[boneName.digit(d, side, j) as BoneKey] = (j === 1 ? `wrist${side}` : boneName.digit(d, side, j - 1)) as BoneKey;
    }
  }
}

/** Bone index registry of the THREE.Skeleton (parents always come before their children) */
const BONE_NAMES: BoneKey[] = [];
{
  const visit = (key: BoneKey) => {
    BONE_NAMES.push(key);
    for (const child of Object.keys(BONE_PARENT) as BoneKey[]) if (BONE_PARENT[child] === key) visit(child);
  };
  visit('hips');
}
const BONE_IDX = Object.fromEntries(BONE_NAMES.map((name, i) => [name, i])) as Record<BoneKey, number>;
const boneIndexOf = (name: string) => BONE_IDX[name as BoneKey];
/** Bones from the shoulders outwards */
const ARM_BONE_INDICES = new Set(
  BONE_NAMES.filter((key) => {
    for (let k: BoneKey | null = key; k; k = BONE_PARENT[k]) if (k === 'shoulderL' || k === 'shoulderR') return true;
    return false;
  }).map((key) => BONE_IDX[key]),
);

/** Forearm axis per side: elbow → wrist */
const FOREARM = Object.fromEntries(
  SIDES.map((side) => {
    const e = BASE_BONE_GLB[`elbow${side}`];
    const w = BASE_BONE_GLB[`wrist${side}`];
    const ab = w.clone().sub(e);
    return [side, { e, ab, len2: ab.lengthSq(), axis: ab.clone().normalize() }];
  }),
) as Record<Side, { e: THREE.Vector3; ab: THREE.Vector3; len2: number; axis: THREE.Vector3 }>;

/** Position along the forearm: 0 at the elbow, 1 at the wrist pivot */
function forearmT(side: Side, x: number, y: number, z: number): number {
  const f = FOREARM[side];
  return ((x - f.e.x) * f.ab.x + (y - f.e.y) * f.ab.y + (z - f.e.z) * f.ab.z) / f.len2;
}

/** Wrist band: across the end of the forearm muscles, just above the wrist pivot */
const WRIST_CLIP = -0.012;
const WRIST_BAND_OFFSET = -0.036;
/** How much deeper the body core lies under the belly (GLB units) */
const BELLY_CORE_SINK = 0.04;
/** How far out from the midline (GLB units) the collarbones are drawn */
const CLAVICLE_SHOWN = 0.3;
const WRIST_BAND_HALF = 0.034;
/** Ankle band: above the ankle bones, round the end of the shin muscles */
const ANKLE_CLIP = 0.05;
const ANKLE_BAND_OFFSET = 0.075;
const ANKLE_BAND_HALF = 0.034;
const SHIN = Object.fromEntries(
  SIDES.map((side) => {
    const k = BASE_BONE_GLB[`knee${side}`];
    const a = BASE_BONE_GLB[`ankle${side}`];
    return [side, a.clone().sub(k).normalize()];
  }),
) as Record<Side, THREE.Vector3>;

/** Signed distance past the wrist band clip plane (positive towards the hand) */
function pastWrist(x: number, y: number, z: number): number {
  const side: Side = x >= 0 ? 'L' : 'R';
  const w = BASE_BONE_GLB[`wrist${side}`];
  const ax = FOREARM[side].axis;
  return (x - w.x) * ax.x + (y - w.y) * ax.y + (z - w.z) * ax.z - WRIST_CLIP;
}

/** Signed distance below the ankle band clip plane (positive towards the foot) */
function pastAnkle(x: number, y: number, z: number): number {
  const side: Side = x >= 0 ? 'L' : 'R';
  const a = BASE_BONE_GLB[`ankle${side}`];
  const ax = SHIN[side];
  // Height above the ankle pivot along the shin, measured downwards
  return (x - a.x) * ax.x + (y - a.y) * ax.y + (z - a.z) * ax.z + ANKLE_CLIP;
}

/** Intrinsic hand & foot muscles: the smooth hands and feet replace them */
function isHandOrFootIntrinsic(n: string): boolean {
  return (
    n.includes('-hand') ||
    n.includes('-foot') ||
    n === 'palmar-interossei' ||
    n === 'plantar-interossei' ||
    /^(abductor-pollicis-brevis|flexor-pollicis-brevis|opponens-pollicis|adductor-pollicis|palmaris-brevis)/.test(n) ||
    /^(extensor-digitorum-brevis|extensor-hallucis-brevis|abductor-hallucis|flexor-digitorum-brevis|quadratus-plantae|flexor-hallucis-brevis|adductor-hallucis)/.test(
      n,
    )
  );
}

/**
 * Computes clean anatomical smooth skinning weights for a single vertex in
 * OrganUI muscles.glb rest-pose coordinates.
 * Guarantees 100% normalized weights (sum === 1.0) and crisp natural bending!
 */
function computeVertexWeights(
  meshName: string,
  cls: MuscleId | NonMuscleZone,
  x: number,
  y: number,
  z: number,
  outIdx: [number, number, number, number],
  outW: [number, number, number, number],
): void {
  const isLeft = x >= 0;
  const ax = Math.abs(x);

  const set1 = (b: BoneKey) => {
    outIdx[0] = BONE_IDX[b];
    outIdx[1] = 0;
    outIdx[2] = 0;
    outIdx[3] = 0;
    outW[0] = 1;
    outW[1] = 0;
    outW[2] = 0;
    outW[3] = 0;
  };

  const set2 = (b0: BoneKey, b1: BoneKey, t1: number) => {
    const w1 = clamp(t1, 0, 1);
    const w0 = 1 - w1;
    outIdx[0] = BONE_IDX[b0];
    outIdx[1] = BONE_IDX[b1];
    outIdx[2] = 0;
    outIdx[3] = 0;
    outW[0] = w0;
    outW[1] = w1;
    outW[2] = 0;
    outW[3] = 0;
  };

  const side: Side = isLeft ? 'L' : 'R';
  const sh: BoneKey = isLeft ? 'shoulderL' : 'shoulderR';
  const el: BoneKey = isLeft ? 'elbowL' : 'elbowR';
  const setTwist = () => {
    const { i0, i1, f } = twistBlend(forearmT(side, x, y, z));
    set2(i0 === 0 ? el : (boneName.twist(side, i0) as BoneKey), boneName.twist(side, i1) as BoneKey, f);
  };
  const hp: BoneKey = isLeft ? 'hipL' : 'hipR';
  const kn: BoneKey = isLeft ? 'kneeL' : 'kneeR';
  const ak: BoneKey = isLeft ? 'ankleL' : 'ankleR';

  // Silhouette head: everything above the jaw line rides the head; its neck column blends
  // chest -> neck -> head like the neck muscles around it
  if (cls === 'headShell') {
    if (y >= 2.4) {
      set2('neck', 'head', Math.max(smoothstep(2.45, 2.75, y), smoothstep(2.46, 2.54, y + 0.42 * z)));
    } else {
      set2('chest', 'neck', smoothstep(1.92, 2.28, y));
    }
    return;
  }

  // Neck muscles blend smoothly chest -> neck -> head
  if (cls === 'neck') {
    if (y > 2.45) {
      set2('neck', 'head', smoothstep(2.45, 2.75, y));
    } else {
      set2('chest', 'neck', smoothstep(1.92, 2.28, y));
    }
    return;
  }

  // Forearms -> the twist bones along the forearm, so pronation turns the wrist end fully and
  // the elbow end not at all; the muscles end in the wrist band, so none ride on the hand
  if (cls === 'forearms') {
    if (y > 1.05) set2(sh, el, smoothstep(1.38, 0.98, y));
    else setTwist();
    return;
  }

  // Biceps & Triceps -> upper arm; their tendons below the elbow (y ≈ 1.0) ride with the
  // forearm over a short blend, so a bent elbow never leaves a tendon tip sticking out
  if (cls === 'biceps' || cls === 'triceps') {
    if (y < 1.15) {
      set2(sh, el, smoothstep(1.12, 0.92, y));
    } else if (y > 1.98 && ax < 0.72) {
      set2('chest', sh, smoothstep(0.54, 0.74, ax));
    } else {
      set1(sh);
    }
    return;
  }

  // Deltoid -> mostly shoulder with soft inner blend to chest so shoulder stays lush
  if (cls === 'delts') {
    set2('chest', sh, smoothstep(0.56, 0.78, ax) * 0.85 + 0.15);
    return;
  }

  // Chest -> chest; its tendon rides with the upper arm it inserts on, so a raised arm
  // stretches the armpit fold instead of leaving the tendon end behind as a spike
  if (cls === 'chest') {
    if (ax > 0.5 && y > 1.55) {
      set2('chest', sh, smoothstep(0.5, 0.68, ax) * 0.95);
    } else {
      set2('abdomen', 'chest', smoothstep(1.12, 1.38, y));
    }
    return;
  }

  // Traps -> mostly chest, gentle upper neck blend
  if (cls === 'traps') {
    if (y > 2.15) {
      set2('chest', 'neck', smoothstep(2.15, 2.55, y) * 0.55);
    } else {
      set2('abdomen', 'chest', smoothstep(1.0, 1.45, y));
    }
    return;
  }

  // Lats -> smooth V-taper blend abdomen -> chest; the tendon follows the upper arm
  if (cls === 'lats') {
    if (ax > 0.52 && y > 1.55) {
      set2('chest', sh, smoothstep(0.52, 0.68, ax) * smoothstep(1.55, 1.72, y) * 0.95);
    } else {
      set2('abdomen', 'chest', smoothstep(0.62, 1.45, y));
    }
    return;
  }

  // Upper Back & Lower Back (teres and rotator cuff tendons end on the upper arm)
  if (cls === 'upperBack') {
    if (ax > 0.52) set2('chest', sh, smoothstep(0.52, 0.7, ax) * 0.9);
    else set1('chest');
    return;
  }
  if (cls === 'lowerBack') {
    if (y < 0.6) set2('hips', 'abdomen', smoothstep(0.1, 0.6, y));
    else set2('abdomen', 'chest', smoothstep(0.85, 1.55, y));
    return;
  }

  // Abs & Obliques -> smooth spine bend hips -> abdomen -> chest
  if (cls === 'abs' || cls === 'obliques') {
    if (y < 0.45) set2('hips', 'abdomen', smoothstep(-0.08, 0.52, y));
    else if (y > 0.92) set2('abdomen', 'chest', smoothstep(0.92, 1.52, y));
    else set1('abdomen');
    return;
  }

  // Glutes -> smooth blend hips -> hipL/R
  if (cls === 'glutes') {
    set2('hips', hp, smoothstep(0.32, -0.35, y) * 0.65);
    return;
  }

  // Quads & Hamstrings -> thigh bone with clean hip top & knee bottom blends
  if (cls === 'quads' || cls === 'hamstrings') {
    if (y > 0.0) {
      set2('hips', hp, smoothstep(0.28, -0.1, y));
    } else if (y < -1.48) {
      set2(hp, kn, smoothstep(-1.42, -1.82, y) * 0.55);
    } else {
      set1(hp);
    }
    return;
  }

  // Calves & Achilles tendon
  if (cls === 'calves' || cls === 'tendon') {
    if (y < -2.72) {
      // The shin tendons end in the ankle band and stay on the shin; the Achilles tendon
      // hands over to the foot on its way down to the heel
      if (cls === 'calves') set1(kn);
      else set2(kn, ak, smoothstep(-2.86, -3.1, y));
    } else if (y > -1.48) {
      set2(hp, kn, smoothstep(-1.32, -1.58, y));
    } else {
      set1(kn);
    }
    return;
  }

  // Fallback for deep pelvis / adductors / intercostals by spatial region
  // Guard arm corridor (ax > 0.72) first so hanging hand/forearm vertices NEVER pin to hips!
  if (y > 2.25) {
    set1('head');
  } else if (ax > 0.72 && y > -0.85 && y < 1.38) {
    if (y < 1.0) setTwist();
    else set1(el);
  } else if (y > 1.35) {
    if (ax > 0.68) set1(sh);
    else set1('chest');
  } else if (y > 0.42) {
    if (ax > 0.68) set1(el);
    else set1('abdomen');
  } else if (y > -0.25) {
    if (ax > 0.75) setTwist();
    else if (ax > 0.25 && y < 0.08) set1(hp);
    else set1('hips');
  } else if (y > -1.65) {
    set1(hp);
  } else if (y > -3.02) {
    set1(kn);
  } else {
    set1(ak);
  }
}

/**
 * Skin weights of the skeleton: each bone rides rigidly on its joint, except the spine, which
 * bends with the back muscles, and the forearm bones, which twist along the forearm.
 */
function skeletonVertexWeights(
  name: string,
  x: number,
  y: number,
  z: number,
  outIdx: [number, number, number, number],
  outW: [number, number, number, number],
): void {
  const side: Side = name.startsWith('right-') ? 'R' : name.startsWith('left-') ? 'L' : x >= 0 ? 'L' : 'R';
  const set = (b0: BoneKey, b1: BoneKey = b0, t = 0) => {
    outIdx[0] = BONE_IDX[b0];
    outIdx[1] = BONE_IDX[b1];
    outIdx[2] = outIdx[3] = 0;
    outW[1] = b0 === b1 ? 0 : clamp(t, 0, 1);
    outW[0] = 1 - outW[1];
    outW[2] = outW[3] = 0;
  };
  if (/cervical|atlas|axis-c2/.test(name)) {
    if (y > 2.45) set('neck', 'head', smoothstep(2.45, 2.75, y));
    else set('chest', 'neck', smoothstep(1.92, 2.28, y));
  } else if (/lumbar/.test(name)) {
    if (y < 0.6) set('hips', 'abdomen', smoothstep(0.1, 0.6, y));
    else set('abdomen', 'chest', smoothstep(0.85, 1.55, y));
  } else if (/sacrum|hip-bone|coccyx/.test(name)) {
    set('hips');
  } else if (/humerus/.test(name)) {
    set(`shoulder${side}`);
  } else if (/radius|ulna/.test(name)) {
    const { i0, i1, f } = twistBlend(forearmT(side, x, y, z));
    set(i0 === 0 ? `elbow${side}` : (boneName.twist(side, i0) as BoneKey), boneName.twist(side, i1) as BoneKey, f);
  } else if (/femur/.test(name)) {
    set(`hip${side}`);
  } else if (/patella/.test(name)) {
    set(`hip${side}`, `knee${side}`, 0.4);
  } else if (/tibia|fibula/.test(name)) {
    set(`knee${side}`);
  } else {
    // Rib cage, sternum, inner clavicles and the thoracic spine
    set('chest');
  }
}

/** Ellipsoid tilted about the X axis by `tilt` radians (top leaning back for positive tilt). */
function tiltedEllipsoidSdf(
  center: [number, number, number],
  radii: [number, number, number],
  tilt: number,
): Sdf {
  const local = ellipsoidSdf(0, 0, 0, radii[0], radii[1], radii[2]);
  const c = Math.cos(tilt);
  const s = Math.sin(tilt);
  return (x, y, z) => {
    const py = y - center[1];
    const pz = z - center[2];
    return local(x - center[0], c * py + s * pz, -s * py + c * pz);
  };
}

/**
 * Solid lofted along +y through horizontal cross-sections. Each knot is
 * [y, half-width, front z, back z, egg]: the section spans back z..front z, is a rounded
 * superellipse (flat-fronted like a face) and is `egg` times wider towards the back.
 * The knots are resampled finely and smoothed so the surface has no creases.
 */
function loftSdf(knots: Array<[number, number, number, number, number]>, power = 2.6): Sdf {
  const STEP = 0.005;
  const y0 = knots[0][0];
  const y1 = knots[knots.length - 1][0];
  const n = Math.ceil((y1 - y0) / STEP) + 1;
  const cols = [1, 2, 3, 4].map((c) => {
    const col = new Float32Array(n);
    let seg = 0;
    for (let i = 0; i < n; i++) {
      const y = Math.min(y1, y0 + i * STEP);
      while (seg < knots.length - 2 && y > knots[seg + 1][0]) seg++;
      const [ya, yb] = [knots[seg][0], knots[seg + 1][0]];
      col[i] = THREE.MathUtils.lerp(knots[seg][c], knots[seg + 1][c], (y - ya) / (yb - ya));
    }
    // Box-filter a few times (≈ cubic B-spline) to round off the knots
    const tmp = new Float32Array(n);
    for (let pass = 0; pass < 4; pass++) {
      for (let i = 0; i < n; i++) {
        let sum = 0;
        for (let o = -3; o <= 3; o++) sum += col[Math.min(n - 1, Math.max(0, i + o))];
        tmp[i] = sum / 7;
      }
      col.set(tmp);
    }
    return col;
  });
  const [halfW, front, back, egg] = cols;
  return (x, y, z) => {
    const fi = THREE.MathUtils.clamp((y - y0) / STEP, 0, n - 1);
    const i = Math.min(n - 2, Math.floor(fi));
    const f = fi - i;
    const a = halfW[i] + (halfW[i + 1] - halfW[i]) * f;
    const zf = front[i] + (front[i + 1] - front[i]) * f;
    const zb = back[i] + (back[i + 1] - back[i]) * f;
    const e = egg[i] + (egg[i + 1] - egg[i]) * f;
    const b = (zf - zb) * 0.5;
    const t = (z - (zf + zb) * 0.5) / b;
    const w = a * (1 - e * THREE.MathUtils.clamp(t, -1, 1));
    const norm = Math.pow(Math.pow(Math.abs(x / w), power) + Math.pow(Math.abs(t), power), 1 / power);
    return Math.max((norm - 1) * Math.min(w, b), y0 - y, y - y1);
  };
}

/**
 * Smooth, featureless "silhouette" head (mannequin style) sized to the real scalp and facial
 * muscles it replaces: a lofted skull and face with a tapering jaw, ears and a faint seam down
 * the middle, plus a neck column just beneath the neck muscles so no light shows between them.
 */
function buildSilhouetteHead(): THREE.BufferGeometry | null {
  // [y, half-width, front z, back z, egg] from the chin up to the crown
  const skull = loftSdf([
    [2.44, 0.05, 0.27, 0.18, 0],
    [2.47, 0.105, 0.31, 0.07, 0.15],
    [2.51, 0.145, 0.33, -0.02, 0.25],
    [2.56, 0.18, 0.345, -0.1, 0.3],
    [2.62, 0.205, 0.352, -0.17, 0.3],
    [2.7, 0.225, 0.355, -0.25, 0.25],
    [2.78, 0.243, 0.355, -0.31, 0.18],
    [2.86, 0.262, 0.35, -0.37, 0.12],
    [2.94, 0.28, 0.346, -0.4, 0.08],
    [3.0, 0.288, 0.345, -0.405, 0.05],
    [3.06, 0.287, 0.336, -0.4, 0.05],
    [3.12, 0.275, 0.316, -0.38, 0.05],
    [3.18, 0.25, 0.282, -0.345, 0.05],
    [3.23, 0.215, 0.236, -0.3, 0.05],
    [3.27, 0.165, 0.172, -0.235, 0],
    [3.295, 0.09, 0.08, -0.14, 0],
    [3.305, 0.02, 0.0, -0.06, 0],
  ]);
  const ear = (side: 1 | -1) => tiltedEllipsoidSdf([side * 0.268, 2.83, -0.07], [0.03, 0.098, 0.058], 0.2);
  // Neck: slightly deeper than wide, leaning forward with the cervical curve
  const NECK_DEPTH = 1.12;
  const neckColumn = taperedCapsuleSdf([0, 2.66, -0.04 / NECK_DEPTH], [0, 2.2, -0.08 / NECK_DEPTH], 0.135, 0.15);
  const neck: Sdf = (x, y, z) => neckColumn(x, y, z / NECK_DEPTH);
  const smooth = smoothUnion(0.03, skull, ear(1), ear(-1));
  // Mannequin seam: a faint ridge down the middle of the face, over the crown and down the back
  const head: Sdf = (x, y, z) =>
    smooth(x, y, z) - 0.006 * Math.exp(-Math.abs(x) / 0.02) * smoothstep(2.5, 2.64, y);
  return meshSdf(
    smoothUnion(0.09, head, neck),
    new THREE.Vector3(-0.38, 1.98, -0.47),
    new THREE.Vector3(0.38, 3.36, 0.45),
    0.011,
    0,
    4,
  );
}

/** Muscle groups whose surfaces enclose the body core */
const CORE_SOURCE_CLASSES = new Set<MuscleId | NonMuscleZone>([
  'neck', 'traps', 'delts', 'chest', 'abs', 'obliques', 'lats', 'upperBack', 'lowerBack',
  'glutes', 'quads', 'hamstrings', 'deep', 'tendon',
]);

/**
 * Body core from the neck to the top of the thighs, ~1.5 cm beneath the muscles. The muscle
 * meshes are separate shells with gaps between them (sacrum, pelvic floor, groin, sternum,
 * linea alba); the core closes them so nothing is see-through, and only shows inside them.
 */
function createBodyCoreRegion(): ShellRegion {
  return new ShellRegion({
    min: new THREE.Vector3(-0.82, -0.62, -0.56),
    max: new THREE.Vector3(0.82, 2.8, 0.52),
    voxel: 0.024,
    radius: () => 0,
    fills: [],
  });
}

/** How the body core is sealed: wider around the pelvic floor, whose gaps are largest */
const BODY_CORE_OPTIONS: CoreOptions = {
  seal: (x, y) =>
    THREE.MathUtils.lerp(
      0.04,
      0.085,
      smoothstep(-0.48, -0.3, y) * (1 - smoothstep(0.25, 0.45, y)) * (1 - smoothstep(0.3, 0.42, Math.abs(x))),
    ),
  inset: 0.055,
  plugs: [
    // The upper arms close the shoulders (the arms themselves are not part of the core)
    ...[1, -1].map((side) =>
      taperedCapsuleSdf([side * 0.64, 2.0, -0.14], [side * 0.88, 0.96, -0.12], 0.15, 0.12),
    ),
    // Rib cage and abdomen, well inside the muscles, keep the trunk solid where the
    // outside leaks in between muscles
    ellipsoidSdf(0, 1.2, 0, 0.42, 0.75, 0.29),
    ellipsoidSdf(0, 0.55, 0.02, 0.36, 0.35, 0.24),
    // Pelvic basin and sacrum: no muscle covers the sacrum, coccyx or perineum, so without
    // these the outside floods straight through the pelvis between the glutes
    ellipsoidSdf(0, 0, -0.06, 0.3, 0.26, 0.26),
    ellipsoidSdf(0, 0.1, -0.22, 0.1, 0.16, 0.08),
  ],
  exclude: [
    // The upper arms stay free of the core, so raising an arm never stretches a web from it
    ...[1, -1].map((side) => taperedCapsuleSdf([side * 0.71, 1.9, -0.13], [side * 0.9, 0.85, -0.1], 0.13, 0.15)),
    // The rib cage and shoulder girdle fill the chest and shoulders: a core there would show
    // wherever the pecs, lats and shoulders move off it (a raised arm opens the armpit)
    ellipsoidSdf(0, 1.74, -0.04, 0.98, 0.5, 0.66),
  ],
  // Open to the front, back and sides; the neck and thigh cuts stay closed
  openFaces: [true, true, false, false, true, true],
  blurPasses: 2,
  smoothIterations: 4,
};

/**
 * Loads muscles.glb. Hosts that cannot serve .glb files can ship it as base64 text
 * (`*.b64.txt`) via VITE_MUSCLE_MODEL_PATH; it is decoded and parsed in memory, so no
 * data: URL fetch is needed (strict content security policies block those).
 */
async function loadMuscleModel() {
  const loader = new GLTFLoader();
  const path = (import.meta.env.VITE_MUSCLE_MODEL_PATH as string | undefined) ?? 'models/muscles.glb';
  const url = `${import.meta.env.BASE_URL}${path}`;
  if (!path.endsWith('.b64.txt')) return loader.loadAsync(url);
  const res = await fetch(url);
  if (!res.ok) throw new Error(`Failed to fetch ${url}: ${res.status}`);
  const bin = atob((await res.text()).trim());
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return loader.parseAsync(bytes.buffer, '');
}

/** The skeleton (public/models/bones.glb), shipped the same way as the muscles */
async function loadBonesModel() {
  const musclePath = (import.meta.env.VITE_MUSCLE_MODEL_PATH as string | undefined) ?? 'models/muscles.glb';
  const path = musclePath.replace(/muscles(\.[^/]*)$/, 'bones$1');
  const url = `${import.meta.env.BASE_URL}${path}`;
  try {
    const loader = new GLTFLoader();
    if (!path.endsWith('.b64.txt')) return await loader.loadAsync(url);
    const res = await fetch(url);
    if (!res.ok) throw new Error(`${res.status}`);
    const bin = atob((await res.text()).trim());
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    return await loader.parseAsync(bytes.buffer, '');
  } catch (err) {
    console.warn(`Skeleton not loaded from ${url}`, err);
    return null;
  }
}

/**
 * Loads the 177-muscle human body from `/models/muscles.glb` and the skeleton from
 * `/models/bones.glb` (both BodyParts3D, CC BY-SA 2.1 Japan; see public/models/ATTRIBUTION.md)
 * and binds every mesh to the articulated THREE.Skeleton, with smooth hands, feet and head.
 */
export async function loadRealMuscleHumanoid(
  maxAnisotropy = 4,
): Promise<RealHumanoidRig> {
  const [gltf, bonesGltf] = await Promise.all([loadMuscleModel(), loadBonesModel()]);

  // Seamless 512×512 anatomical striated muscle fascicle PBR map suite
  const fiberMaps = createMuscleFiberPBRMaps(maxAnisotropy);

  // Scene node sits ALWAYS at identity so SkinnedMesh vertex shaders never double-apply root motion!
  const sceneNode = new THREE.Group();
  const root = new THREE.Group();
  sceneNode.add(root);

  const scaleGroup = new THREE.Group();
  scaleGroup.scale.setScalar(HUMAN_SCALE);
  scaleGroup.position.y = -GLB_MIN_Y * HUMAN_SCALE; // Shifts feet from -3.293*S -> y=0.000!
  root.add(scaleGroup);

  // Build hierarchical THREE.Bone skeleton at exact anatomical rest-pose coordinates
  const bones: Record<BoneKey, THREE.Bone> = {} as Record<BoneKey, THREE.Bone>;
  const makeBone = (key: BoneKey, parent?: BoneKey): THREE.Bone => {
    const bone = new THREE.Bone();
    bone.name = key;
    if (!parent) {
      bone.position.copy(BONE_WORLD_GLB[key]);
      scaleGroup.add(bone);
    } else {
      const local = BONE_WORLD_GLB[key].clone().sub(BONE_WORLD_GLB[parent]);
      bone.position.copy(local);
      bones[parent].add(bone);
    }
    bones[key] = bone;
    return bone;
  };

  for (const key of BONE_NAMES) makeBone(key, BONE_PARENT[key] ?? undefined);

  const boneList = BONE_NAMES.map((k) => bones[k]);
  sceneNode.updateMatrixWorld(true);
  const restBindMatrix = scaleGroup.matrixWorld.clone();
  const skeleton = new THREE.Skeleton(boneList);

  // Light anatomical-atlas ivory muscle materials with a red belly-weighted highlight tint
  const disposableMats: THREE.Material[] = [];
  const disposableGeos: THREE.BufferGeometry[] = [];
  const trackMat = <T extends THREE.Material>(m: T): T => {
    disposableMats.push(m);
    return m;
  };

  const muscleMaterials = {} as Record<SubMuscleId, THREE.MeshPhysicalMaterial>;
  const highlightUniforms = {} as Record<SubMuscleId, MuscleHighlightUniforms>;
  for (const id of ALL_SUB_MUSCLE_IDS) {
    const mat = new THREE.MeshPhysicalMaterial({
      color: FIGURE_PALETTE.studio.muscle,
      map: fiberMaps.albedoMap,
      normalMap: fiberMaps.normalMap,
      normalScale: new THREE.Vector2(0.32, 0.32),
      roughnessMap: fiberMaps.roughnessMap,
      roughness: 1.0, // multiplied by roughnessMap -> soft satin plaster finish
      metalness: 0.0,
      clearcoat: 0.12,
      clearcoatRoughness: 0.55,
      sheen: 0.25,
      sheenRoughness: 0.8,
      sheenColor: new THREE.Color(0xffffff),
      vertexColors: true,
      emissive: new THREE.Color(0x000000),
      emissiveMap: fiberMaps.emissiveMaskMap,
      emissiveIntensity: 0,
    });
    const uniforms: MuscleHighlightUniforms = {
      uHlColor: { value: new THREE.Color(0xc8231b) },
      uHlAmt: { value: 0 },
    };
    highlightUniforms[id] = uniforms;
    mat.onBeforeCompile = (shader) => {
      shader.uniforms.uHlColor = uniforms.uHlColor;
      shader.uniforms.uHlAmt = uniforms.uHlAmt;
      shader.vertexShader = shader.vertexShader
        .replace(
          '#include <common>',
          `#include <common>
          attribute float aBelly;
          varying float vBelly;`,
        )
        .replace(
          '#include <begin_vertex>',
          `#include <begin_vertex>
          vBelly = aBelly;`,
        );
      shader.fragmentShader = shader.fragmentShader
        .replace(
          '#include <common>',
          `#include <common>
          uniform vec3 uHlColor;
          uniform float uHlAmt;
          varying float vBelly;`,
        )
        .replace(
          '#include <color_fragment>',
          `#include <color_fragment>
          {
            // Anatomy-atlas red tint: saturated across the belly, fading into white tendon ends
            float hl = uHlAmt * mix(0.12, 1.0, vBelly);
            float ao = 1.0;
            #ifdef USE_COLOR
              ao = clamp(vColor.r, 0.0, 1.0);
            #endif
            float fiber = 1.0;
            #ifdef USE_MAP
              fiber = sampledDiffuseColor.r;
            #endif
            vec3 tinted = uHlColor * ao * mix(0.86, 1.06, fiber);
            diffuseColor.rgb = mix(diffuseColor.rgb, tinted, clamp(hl, 0.0, 1.0));
          }`,
        )
        .replace(
          '#include <emissivemap_fragment>',
          `#include <emissivemap_fragment>
          #ifdef USE_COLOR
            totalEmissiveRadiance *= mix(0.56, 1.02, clamp(vColor.r, 0.0, 1.0));
          #endif
          totalEmissiveRadiance *= mix(0.2, 1.0, vBelly);`,
        );
    };
    mat.customProgramCacheKey = () => 'vecta-muscle-atlas-hl-v3';
    muscleMaterials[id] = trackMat(mat);
  }

  const tendonMat = trackMat(
    new THREE.MeshPhysicalMaterial({
      color: FIGURE_PALETTE.studio.tendon, // pearly white fascia/tendon (Achilles, patellar, thoracolumbar)
      roughness: 0.38,
      metalness: 0.0,
      clearcoat: 0.35,
      clearcoatRoughness: 0.3,
    }),
  );

  const deepMat = trackMat(
    new THREE.MeshPhysicalMaterial({
      color: FIGURE_PALETTE.studio.deep,
      map: fiberMaps.albedoMap,
      normalMap: fiberMaps.normalMap,
      normalScale: new THREE.Vector2(0.26, 0.26),
      roughnessMap: fiberMaps.roughnessMap,
      roughness: 1.0,
      metalness: 0.0,
      clearcoat: 0.1,
      clearcoatRoughness: 0.5,
      vertexColors: true,
    }),
  );

  // Convert every single muscle mesh in muscles.glb into properly weighted SkinnedMeshes,
  // splitting multi-head muscles into zero-crack sub-muscle index buffers sharing vertices!
  const skinnedGroup = new THREE.Group();
  skinnedGroup.scale.copy(scaleGroup.scale);
  skinnedGroup.position.copy(scaleGroup.position);
  sceneNode.add(skinnedGroup);

  const selectableMeshes: THREE.Mesh[] = [];
  const tmpIdx: [number, number, number, number] = [0, 0, 0, 0];
  const tmpW: [number, number, number, number] = [0, 0, 0, 0];

  gltf.scene.updateMatrixWorld(true);
  const srcMeshes: THREE.Mesh[] = [];
  gltf.scene.traverse((child) => {
    if ((child as THREE.Mesh).isMesh) srcMeshes.push(child as THREE.Mesh);
  });

  const applySkinAttributes = (
    geo: THREE.BufferGeometry,
    rawName: string,
    weightCls: MuscleId | NonMuscleZone,
  ) => {
    const pos = geo.attributes.position as THREE.BufferAttribute;
    const count = pos.count;
    const skinIndices = new Uint16Array(count * 4);
    const skinWeights = new Float32Array(count * 4);
    for (let i = 0; i < count; i++) {
      computeVertexWeights(
        rawName,
        weightCls,
        pos.getX(i),
        pos.getY(i),
        pos.getZ(i),
        tmpIdx,
        tmpW,
      );
      skinIndices[i * 4] = tmpIdx[0];
      skinIndices[i * 4 + 1] = tmpIdx[1];
      skinIndices[i * 4 + 2] = tmpIdx[2];
      skinIndices[i * 4 + 3] = tmpIdx[3];
      skinWeights[i * 4] = tmpW[0];
      skinWeights[i * 4 + 1] = tmpW[1];
      skinWeights[i * 4 + 2] = tmpW[2];
      skinWeights[i * 4 + 3] = tmpW[3];
    }
    geo.setAttribute('skinIndex', new THREE.Uint16BufferAttribute(skinIndices, 4));
    geo.setAttribute('skinWeight', new THREE.Float32BufferAttribute(skinWeights, 4));
    if (!geo.attributes.normal) geo.computeVertexNormals();
  };

  const deinterleaveVec3 = (
    attr: THREE.BufferAttribute | THREE.InterleavedBufferAttribute,
  ): THREE.Float32BufferAttribute => {
    const out = new Float32Array(attr.count * 3);
    for (let i = 0; i < attr.count; i++) {
      out[i * 3] = attr.getX(i);
      out[i * 3 + 1] = attr.getY(i);
      out[i * 3 + 2] = attr.getZ(i);
    }
    return new THREE.Float32BufferAttribute(out, 3);
  };

  const geoBox = new THREE.Box3();
  // Limb surfaces under the wrist and ankle bands (they size the bands)
  const wristBandPts: Record<Side, number[]> = { L: [], R: [] };
  const ankleBandPts: Record<Side, number[]> = { L: [], R: [] };
  const collectBandPoints = (geo: THREE.BufferGeometry, out: Record<Side, number[]>, keep: (x: number, y: number, z: number) => boolean) => {
    const p = geo.attributes.position as THREE.BufferAttribute;
    const add = (x: number, y: number, z: number) => {
      if (keep(x, y, z)) out[x >= 0 ? 'L' : 'R'].push(x, y, z);
    };
    for (let i = 0; i < p.count; i++) add(p.getX(i), p.getY(i), p.getZ(i));
    // Long simplified triangles can cross the band with no corner inside it: sample their edges
    const index = geo.index;
    if (!index) return;
    for (let t = 0; t < index.count; t += 3) {
      for (let e = 0; e < 3; e++) {
        const a = index.getX(t + e);
        const b = index.getX(t + ((e + 1) % 3));
        for (let k = 1; k < 4; k++) {
          const f = k / 4;
          add(
            p.getX(a) + (p.getX(b) - p.getX(a)) * f,
            p.getY(a) + (p.getY(b) - p.getY(a)) * f,
            p.getZ(a) + (p.getZ(b) - p.getZ(a)) * f,
          );
        }
      }
    }
  };
  const nearPlane = (dist: (x: number, y: number, z: number) => number, lo: number, hi: number) =>
    (x: number, y: number, z: number) => {
      const d = dist(x, y, z);
      return d > lo && d < hi;
    };
  /** Cuts the part of a mesh past a plane (positive distance) away */
  const clipPast = (geo: THREE.BufferGeometry, dist: (x: number, y: number, z: number) => number) => {
    const p = geo.attributes.position as THREE.BufferAttribute;
    let crosses = false;
    for (let i = 0; i < p.count && !crosses; i++) crosses = dist(p.getX(i), p.getY(i), p.getZ(i)) > 0;
    if (!crosses || !geo.index) return geo;
    const { negGeo } = clipGeometryByDistance(geo, dist, { keepNeg: true, keepPos: false, seamDarken: 1 });
    geo.dispose();
    return negGeo;
  };
  // Body core under the muscles
  const coreRegion = createBodyCoreRegion();
  const coreBox = new THREE.Box3(coreRegion.opts.min, coreRegion.opts.max);
  // Skin weights of every muscle, sampled by the body core so it bends with them
  const muscleWeights = new SkinWeightField(BONE_NAMES.length, 0.05);

  for (const src of srcMeshes) {
    const rawName = src.name || src.parent?.name || '';
    const normName = rawName.toLowerCase();
    if (SKIP_MESHES.has(normName) || isHandOrFootIntrinsic(normName)) continue;

    const subCls = classifySubMuscleName(rawName);
    const isZone = subCls === 'headShell' || subCls === 'tendon' || subCls === 'deep';
    const parentCls: MuscleId | NonMuscleZone = isZone
      ? subCls
      : SUB_MUSCLES[subCls].parentId;

    let baseGeo = src.geometry.clone();
    // OrganUI muscles.glb packs POSITION & NORMAL in an InterleavedBufferAttribute (stride 6).
    // De-interleave immediately so applyMatrix4, computeVertexNormals, clipping & WebGL all stay exact!
    if ((baseGeo.attributes.position as THREE.InterleavedBufferAttribute).isInterleavedBufferAttribute) {
      baseGeo.setAttribute('position', deinterleaveVec3(baseGeo.attributes.position));
    }
    if (
      baseGeo.attributes.normal &&
      (baseGeo.attributes.normal as THREE.InterleavedBufferAttribute).isInterleavedBufferAttribute
    ) {
      baseGeo.setAttribute('normal', deinterleaveVec3(baseGeo.attributes.normal));
    }
    baseGeo.applyMatrix4(src.matrixWorld);

    if (subCls === 'headShell') {
      // The thin facial & scalp muscles are replaced by the smooth silhouette head
      baseGeo.dispose();
      continue;
    }
    // Long tendons end in the wrist and ankle bands: the smooth hands and feet replace them
    if (parentCls === 'forearms') {
      const clipped = clipPast(baseGeo, pastWrist);
      if (!clipped) continue;
      baseGeo = clipped;
    } else if (parentCls === 'calves' && normName !== 'calcaneal-tendon') {
      const clipped = clipPast(baseGeo, pastAnkle);
      if (!clipped) continue;
      baseGeo = clipped;
    }
    bulkUp(baseGeo, normName, parentCls);
    if (parentCls === 'forearms') {
      collectBandPoints(baseGeo, wristBandPts, nearPlane(pastWrist, WRIST_BAND_OFFSET - WRIST_CLIP - WRIST_BAND_HALF, 0.001));
    } else if (parentCls === 'calves' && normName !== 'calcaneal-tendon') {
      // The Achilles tendon runs behind the band, free to follow the heel
      collectBandPoints(
        baseGeo,
        ankleBandPts,
        nearPlane(pastAnkle, ANKLE_CLIP - ANKLE_BAND_OFFSET - ANKLE_BAND_HALF, ANKLE_CLIP - ANKLE_BAND_OFFSET + ANKLE_BAND_HALF),
      );
    }

    if (normName === 'rectus-abdominis') {
      tuckRectusUnderPecs(baseGeo);
    }

    // The core is sampled from the final muscle shapes, so it stays beneath them
    geoBox.setFromBufferAttribute(baseGeo.attributes.position as THREE.BufferAttribute);
    if (CORE_SOURCE_CLASSES.has(parentCls) && geoBox.intersectsBox(coreBox)) {
      coreRegion.addGeometry(baseGeo);
    }

    applySkinAttributes(baseGeo, rawName, parentCls);
    muscleWeights.addGeometry(baseGeo);

    // OrganUI muscles.glb ships with ZERO UVs — generate anatomical fiber-direction UVs & smooth AO
    // BEFORE clipping/splitting so newly interpolated seam vertices inherit clean UVs, normals & AO!
    if (subCls !== 'tendon') {
      generateAnatomicalFiberUVs(baseGeo, normName, parentCls);
      bakeAnatomicalCreviceAO(baseGeo, normName, parentCls);
    }

    if (normName === 'external-oblique') {
      const clipped = clipExternalObliqueAponeurosis(baseGeo);
      baseGeo.dispose();
      baseGeo = clipped;
    }

    // Carve the iconic posterior thoracolumbar fascia diamond from the lower medial latissimus-dorsi
    if (normName === 'latissimus-dorsi' && baseGeo.index) {
      const { negGeo: fasciaGeo, posGeo: muscleLatGeo } = clipGeometryByDistance(
        baseGeo,
        (x, y) => thoracolumbarFasciaDist(x, y),
        { keepNeg: true, keepPos: true, seamDarken: 0.82 },
      );
      if (fasciaGeo) {
        disposableGeos.push(fasciaGeo);
        const fasciaMesh = new THREE.SkinnedMesh(fasciaGeo, tendonMat);
        fasciaMesh.name = 'thoracolumbar-fascia';
        fasciaMesh.castShadow = true;
        fasciaMesh.receiveShadow = true;
        fasciaMesh.frustumCulled = false;
        fasciaMesh.bind(skeleton, restBindMatrix);
        skinnedGroup.add(fasciaMesh);
      }
      baseGeo.dispose();
      baseGeo = muscleLatGeo ?? src.geometry.clone();
    }

    // Multi-head split path with exact welded triangle-plane clipping for razor-smooth seams
    const splitDef = MULTI_HEAD_SPLITS[normName];
    if (!isZone && splitDef && MULTI_HEAD_MESHES.has(normName) && baseGeo.index) {
      const headGeos = splitGeometryIntoSubHeads(baseGeo, splitDef.splits, splitDef.finalPosId);
      baseGeo.dispose();

      for (const { id: headId, geo: subGeo } of headGeos) {
        disposableGeos.push(subGeo);
        bakeMuscleBelly(subGeo);

        const skinned = new THREE.SkinnedMesh(subGeo, muscleMaterials[headId]);
        skinned.name = `${rawName}:${headId}`;
        skinned.castShadow = true;
        skinned.receiveShadow = true;
        skinned.frustumCulled = false;
        skinned.bind(skeleton, restBindMatrix);
        skinned.userData.subMuscleId = headId;
        skinned.userData.muscleId = SUB_MUSCLES[headId].parentId;
        skinned.layers.enable(1);
        selectableMeshes.push(skinned);
        skinnedGroup.add(skinned);
      }

      continue;
    }

    disposableGeos.push(baseGeo);
    if (!isZone) bakeMuscleBelly(baseGeo);
    const mat =
      subCls === 'tendon' ? tendonMat : subCls === 'deep' ? deepMat : muscleMaterials[subCls];

    const skinned = new THREE.SkinnedMesh(baseGeo, mat);
    skinned.name = rawName;
    skinned.castShadow = true;
    skinned.receiveShadow = true;
    skinned.frustumCulled = false;
    skinned.bind(skeleton, restBindMatrix);

    if (!isZone) {
      skinned.userData.subMuscleId = subCls;
      skinned.userData.muscleId = parentCls;
      skinned.layers.enable(1);
      selectableMeshes.push(skinned);
    }

    skinnedGroup.add(skinned);
  }

  // Picking bounds: a few spread-out vertices per mesh stand in for the whole mesh. The sphere
  // through them, grown by how far any vertex lies from its nearest sample at rest, holds the
  // posed mesh as long as skinning keeps neighbourhoods roughly rigid (a generous margin covers
  // the rest)
  const pickSamples = selectableMeshes.map((mesh) => {
    const pos = mesh.geometry.attributes.position as THREE.BufferAttribute;
    const count = pos.count;
    const minDist = new Float32Array(count).fill(Infinity);
    const picks: number[] = [];
    let next = 0;
    let reach = 0;
    for (let k = 0; k < Math.min(48, count); k++) {
      picks.push(next);
      const px = pos.getX(next);
      const py = pos.getY(next);
      const pz = pos.getZ(next);
      reach = 0;
      for (let i = 0; i < count; i++) {
        const d = Math.hypot(pos.getX(i) - px, pos.getY(i) - py, pos.getZ(i) - pz);
        if (d < minDist[i]) minDist[i] = d;
        if (minDist[i] > reach) {
          reach = minDist[i];
          next = i;
        }
      }
    }
    return { mesh: mesh as THREE.SkinnedMesh, picks, margin: reach * 1.3 + 0.03 };
  });
  const pickPoints: THREE.Vector3[] = Array.from({ length: 48 }, () => new THREE.Vector3());
  const refreshPickBounds = () => {
    for (const { mesh, picks, margin } of pickSamples) {
      const pts = pickPoints.slice(0, picks.length);
      picks.forEach((i, k) => mesh.getVertexPosition(i, pts[k]));
      if (!mesh.boundingSphere) mesh.boundingSphere = new THREE.Sphere();
      mesh.boundingSphere.setFromPoints(pts);
      mesh.boundingSphere.radius += margin;
    }
  };

  // Body core: closes the gaps between the separate muscle shells (sacrum, pelvic floor,
  // groin, sternum, linea alba) and bends with the muscles around it
  const innerCoreMat = trackMat(
    new THREE.MeshPhysicalMaterial({
      color: FIGURE_PALETTE.studio.core,
      roughness: 0.9,
      metalness: 0.0,
      // The same soft sheen as the muscles, so the gaps read as shade and not as holes
      sheen: 0.2,
      sheenRoughness: 0.8,
      sheenColor: new THREE.Color(0xffffff),
    }),
  );
  const coreGeo = coreRegion.buildCore(BODY_CORE_OPTIONS);
  if (coreGeo) {
    // The rectus abdominis is a thin sheet, finer than the voxels the core is built on, and the
    // core comes out just under it; sink the core's front face over the belly so no bend of the
    // trunk can push it through
    const cp = coreGeo.attributes.position as THREE.BufferAttribute;
    const cn = coreGeo.attributes.normal as THREE.BufferAttribute;
    for (let i = 0; i < cp.count; i++) {
      const facing = smoothstep(0.15, 0.5, cn.getZ(i));
      if (facing === 0) continue;
      const y = cp.getY(i);
      const sink =
        BELLY_CORE_SINK *
        facing *
        (1 - smoothstep(0.24, 0.36, Math.abs(cp.getX(i)))) *
        smoothstep(0.05, 0.25, y) *
        (1 - smoothstep(1.3, 1.5, y));
      cp.setXYZ(i, cp.getX(i) - cn.getX(i) * sink, y - cn.getY(i) * sink, cp.getZ(i) - cn.getZ(i) * sink);
    }
    coreGeo.computeVertexNormals();
    disposableGeos.push(coreGeo);
    muscleWeights.transfer(coreGeo, 10);
    // The core only bends with the trunk: near the armpit it would pick up shoulder weights from
    // the lats and pecs, and a raised arm would pull a horn of it out of the side
    const coreIdx = coreGeo.attributes.skinIndex as THREE.BufferAttribute;
    for (let i = 0; i < coreIdx.count; i++) {
      for (let c = 0; c < 4; c++) {
        if (ARM_BONE_INDICES.has(coreIdx.getComponent(i, c))) coreIdx.setComponent(i, c, BONE_IDX.chest);
      }
    }
    const core = new THREE.SkinnedMesh(coreGeo, innerCoreMat);
    core.name = 'body-core';
    core.receiveShadow = true;
    core.frustumCulled = false;
    core.bind(skeleton, restBindMatrix);
    skinnedGroup.add(core);
  }

  const addSkinnedCore = (
    geo: THREE.BufferGeometry,
    weightFn: (x: number, y: number, z: number) => void,
    castShadow = false,
  ) => {
    disposableGeos.push(geo);
    const p = geo.attributes.position as THREE.BufferAttribute;
    const idxArr = new Uint16Array(p.count * 4);
    const wArr = new Float32Array(p.count * 4);
    for (let i = 0; i < p.count; i++) {
      weightFn(p.getX(i), p.getY(i), p.getZ(i));
      idxArr[i * 4] = tmpIdx[0];
      idxArr[i * 4 + 1] = tmpIdx[1];
      wArr[i * 4] = tmpW[0];
      wArr[i * 4 + 1] = tmpW[1];
    }
    geo.setAttribute('skinIndex', new THREE.Uint16BufferAttribute(idxArr, 4));
    geo.setAttribute('skinWeight', new THREE.Float32BufferAttribute(wArr, 4));
    const mesh = new THREE.SkinnedMesh(geo, innerCoreMat);
    mesh.castShadow = castShadow;
    mesh.receiveShadow = true;
    mesh.frustumCulled = false;
    mesh.bind(skeleton, restBindMatrix);
    skinnedGroup.add(mesh);
  };

  // Elbow: a joint filler and the olecranon (elbow point), both riding with the forearm, so a
  // bent elbow shows a solid point instead of the gap where the triceps tendon thins out
  for (const side of [1, -1] as const) {
    const el = side > 0 ? BONE_IDX.elbowL : BONE_IDX.elbowR;
    const onForearm = () => {
      tmpIdx[0] = el;
      tmpIdx[1] = 0;
      tmpW[0] = 1;
      tmpW[1] = 0;
    };
    const joint = new THREE.SphereGeometry(1, 20, 14);
    joint.scale(0.085, 0.085, 0.072);
    joint.translate(side * 0.86, 1.0, -0.13);
    addSkinnedCore(joint, onForearm);
    // Olecranon: the elbow point, tapering down the back of the forearm along the ulna
    const tip: [number, number, number] = [side * 0.862, 0.995, -0.196];
    const along: [number, number, number] = [tip[0] + side * 0.038, tip[1] - 0.158, tip[2] + 0.026];
    const olecranon = meshSdf(
      taperedCapsuleSdf(tip, along, 0.044, 0.026),
      new THREE.Vector3(side * 0.862 - 0.1, 0.78, -0.3),
      new THREE.Vector3(side * 0.862 + 0.1, 1.1, -0.1),
      0.008,
      0,
      2,
    );
    if (olecranon) addSkinnedCore(olecranon, onForearm, true);
  }

  // Hand & foot skin shells (skinned exactly like the tendons they enclose) and the head
  const extremityMat = trackMat(
    new THREE.MeshPhysicalMaterial({
      color: FIGURE_PALETTE.studio.extremity,
      roughness: 0.62,
      metalness: 0.0,
      clearcoat: 0.1,
      clearcoatRoughness: 0.5,
      sheen: 0.15,
      sheenRoughness: 0.7,
      sheenColor: new THREE.Color(0xffffff),
    }),
  );
  const headGeo = buildSilhouetteHead();
  if (headGeo) {
    disposableGeos.push(headGeo);
    applySkinAttributes(headGeo, 'head-shell', 'headShell');
    const head = new THREE.SkinnedMesh(headGeo, extremityMat);
    head.name = 'head-shell';
    head.castShadow = true;
    head.receiveShadow = true;
    head.frustumCulled = false;
    head.bind(skeleton, restBindMatrix);
    skinnedGroup.add(head);
  }

  const addSkinned = (geo: THREE.BufferGeometry, name: string, mat: THREE.Material, castShadow = true) => {
    disposableGeos.push(geo);
    const mesh = new THREE.SkinnedMesh(geo, mat);
    mesh.name = name;
    mesh.castShadow = castShadow;
    mesh.receiveShadow = true;
    mesh.frustumCulled = false;
    mesh.bind(skeleton, restBindMatrix);
    skinnedGroup.add(mesh);
    return mesh;
  };
  const rigidSkin = (geo: THREE.BufferGeometry, bone: BoneKey) => {
    const n = geo.attributes.position.count;
    const idx = new Uint16Array(n * 4);
    const w = new Float32Array(n * 4);
    for (let i = 0; i < n; i++) {
      idx[i * 4] = BONE_IDX[bone];
      w[i * 4] = 1;
    }
    geo.setAttribute('skinIndex', new THREE.Uint16BufferAttribute(idx, 4));
    geo.setAttribute('skinWeight', new THREE.Float32BufferAttribute(w, 4));
    return geo;
  };
  /** Joint ball inside a band: as large as fits, centred on the pivot */
  const ballInside = (b: BandShape, pivot: THREE.Vector3, offset: number, cap: number) => {
    const c = b.centre.clone().sub(pivot).addScaledVector(b.axis, -offset);
    return {
      rLateral: Math.min(cap * 1.15, b.r1 - Math.abs(c.dot(b.e1)) - 0.012),
      rBend: Math.min(cap, b.r2 - Math.abs(c.dot(b.e2)) - 0.012),
    };
  };

  // Smooth hands, each in a white band round the end of the forearm muscles
  const wristBands = {} as Record<Side, BandShape>;
  for (const side of SIDES) {
    const pivot = BASE_BONE_GLB[`wrist${side}`];
    wristBands[side] = fitBand(
      wristBandPts[side], pivot, FOREARM[side].axis, HAND_KIN[side].n,
      WRIST_BAND_OFFSET, WRIST_BAND_HALF, 0.006, 0.22,
    );
    const band = buildBand(wristBands[side]);
    if (band) addSkinned(rigidSkin(band, boneName.twist(side, TWIST_SEGMENTS) as BoneKey), 'wrist-band', tendonMat);
  }
  const handGeos: Partial<Record<Side, THREE.BufferGeometry>> = {};
  const handL = buildHand(HAND_KIN.L, ballInside(wristBands.L, BASE_BONE_GLB.wristL, WRIST_BAND_OFFSET, 0.07));
  if (handL) {
    handGeos.L = handL;
    handGeos.R = mirrorGeometry(handL);
    for (const side of SIDES) {
      const geo = handGeos[side]!;
      handWeights(geo, HAND_KIN[side], boneIndexOf, BONE_IDX[`wrist${side}`]);
      smoothSkinWeights(geo, BONE_NAMES.length, 12);
      addSkinned(geo, 'hand', extremityMat);
    }
  }

  // Smooth feet below a white ankle band, and the ankle bones (malleoli) on the shin
  const ankleBands = {} as Record<Side, BandShape>;
  for (const side of SIDES) {
    const pivot = BASE_BONE_GLB[`ankle${side}`];
    ankleBands[side] = fitBand(
      ankleBandPts[side], pivot, SHIN[side], new THREE.Vector3(0, 0, 1),
      -ANKLE_BAND_OFFSET, ANKLE_BAND_HALF, 0.006, 0.3,
    );
    const band = buildBand(ankleBands[side]);
    if (band) addSkinned(rigidSkin(band, `knee${side}`), 'ankle-band', tendonMat);
    const malleoli = buildMalleoli(side);
    if (malleoli) addSkinned(rigidSkin(malleoli, `knee${side}`), 'malleoli', extremityMat);
  }
  const footL = buildFoot(
    'L',
    BASE_BONE_GLB.ankleL,
    ballInside(ankleBands.L, BASE_BONE_GLB.ankleL, -ANKLE_BAND_OFFSET, 0.095),
    GLB_MIN_Y,
  );
  if (footL) {
    addSkinned(rigidSkin(footL, 'ankleL'), 'foot', extremityMat);
    addSkinned(rigidSkin(mirrorGeometry(footL), 'ankleR'), 'foot', extremityMat);
  }

  // Skeleton inside the muscles: fills the gaps between them like the real bones
  const boneMat = trackMat(
    new THREE.MeshPhysicalMaterial({
      color: FIGURE_PALETTE.studio.bone,
      roughness: 0.5,
      metalness: 0.0,
      clearcoat: 0.25,
      clearcoatRoughness: 0.45,
    }),
  );
  if (bonesGltf) {
    bonesGltf.scene.updateMatrixWorld(true);
    const parts: THREE.BufferGeometry[] = [];
    bonesGltf.scene.traverse((child) => {
      const mesh = child as THREE.Mesh;
      if (!mesh.isMesh) return;
      const name = (mesh.name || mesh.parent?.name || '').toLowerCase();
      let geo: THREE.BufferGeometry | null = new THREE.BufferGeometry();
      geo.setAttribute('position', deinterleaveVec3(mesh.geometry.attributes.position));
      if (mesh.geometry.index) geo.setIndex(Array.from(mesh.geometry.index.array));
      geo.applyMatrix4(mesh.matrixWorld);
      mesh.geometry.dispose();
      // The ends of the shin and forearm bones stay inside the ankle and wrist bands: the smooth
      // feet and hands (which bend away from them) take over below
      // (the forearm bones and the fibula stop short of them: between the tendons they would
      // show as slivers that taper into the band)
      if (/tibia/.test(name)) geo = clipPast(geo, pastAnkle);
      else if (/fibula/.test(name)) geo = clipPast(geo, (x, y, z) => pastAnkle(x, y, z) + 0.2);
      else if (/radius|ulna/.test(name)) geo = clipPast(geo, (x, y, z) => pastWrist(x, y, z) + 0.16);
      // Only the inner collarbone shows: the shoulder muscles part over the outer end when the
      // arm swings forward, and the bone would stick out of the gap
      else if (/clavicle/.test(name)) geo = clipPast(geo, (x) => Math.abs(x) - CLAVICLE_SHOWN);
      if (!geo) return;
      geo.computeVertexNormals();
      // The bulked-up muscles would bury the bones that lie just under the skin. Others sink:
      // the forearm bones would show as slivers between the tendons, and the head of the upper
      // arm bone would peek out of the armpit with the arm overhead
      const prominence: ((y: number) => number) | null = /clavicle/.test(name)
        ? () => 0.02
        : /sternum|xiphoid/.test(name)
          ? () => 0.016
          : /radius|ulna/.test(name)
            ? () => -0.012
            : /humerus/.test(name)
              ? (y) => -0.03 * smoothstep(1.62, 1.9, y)
              : null;
      if (prominence) {
        const pp = geo.attributes.position as THREE.BufferAttribute;
        const nn = geo.attributes.normal as THREE.BufferAttribute;
        for (let i = 0; i < pp.count; i++) {
          const d = prominence(pp.getY(i));
          pp.setXYZ(i, pp.getX(i) + nn.getX(i) * d, pp.getY(i) + nn.getY(i) * d, pp.getZ(i) + nn.getZ(i) * d);
        }
      }
      const p = geo.attributes.position as THREE.BufferAttribute;
      const idx = new Uint16Array(p.count * 4);
      const w = new Float32Array(p.count * 4);
      for (let i = 0; i < p.count; i++) {
        skeletonVertexWeights(name, p.getX(i), p.getY(i), p.getZ(i), tmpIdx, tmpW);
        idx.set(tmpIdx, i * 4);
        w.set(tmpW, i * 4);
      }
      geo.setAttribute('skinIndex', new THREE.Uint16BufferAttribute(idx, 4));
      geo.setAttribute('skinWeight', new THREE.Float32BufferAttribute(w, 4));
      parts.push(geo);
    });
    const merged = parts.length ? mergeGeometries(parts) : null;
    parts.forEach((g) => g.dispose());
    if (merged) addSkinned(merged, 'skeleton', boneMat).userData.noProbe = true;
  }

  // Floor-contact probes: extremes of the rest geometry each bone (mostly) drives, in bone space
  const probeCollectors = BONE_NAMES.map(() => extremePointsCollector(48));
  skinnedGroup.children.forEach((child) => {
    const mesh = child as THREE.SkinnedMesh;
    if (!mesh.isSkinnedMesh || mesh.userData.noProbe) return;
    const p = mesh.geometry.attributes.position as THREE.BufferAttribute;
    const si = mesh.geometry.attributes.skinIndex as THREE.BufferAttribute;
    const sw = mesh.geometry.attributes.skinWeight as THREE.BufferAttribute;
    for (let i = 0; i < p.count; i += 2) {
      let bone = -1;
      for (let k = 0; k < 4; k++) {
        if (sw.getComponent(i, k) >= 0.6) bone = si.getComponent(i, k);
      }
      if (bone < 0) continue;
      const rest = BONE_WORLD_GLB[BONE_NAMES[bone]];
      probeCollectors[bone].add(p.getX(i) - rest.x, p.getY(i) - rest.y, p.getZ(i) - rest.z);
    }
  });
  // A hand rests on its palm and flat fingers: fold them into the wrist's probes
  for (const side of SIDES) {
    const geo = handGeos[side];
    if (!geo) continue;
    const w = BASE_BONE_GLB[`wrist${side}`];
    const collector = probeCollectors[BONE_IDX[`wrist${side}`]];
    poseHandPoints(geo, HAND_KIN[side], GRIP_FLOOR, boneIndexOf, (x, y, z) => collector.add(x - w.x, y - w.y, z - w.z));
  }
  const contactProbes: ContactProbes = {};
  for (const name of Object.keys(BASE_BONE_GLB) as BaseBoneKey[]) {
    const pts = probeCollectors[BONE_IDX[name]].result();
    if (pts) contactProbes[name] = pts;
  }

  // Forearm twist and finger pose
  const hands: HandPoser = {
    state: { pronL: 0, pronR: 0, gripL: GRIP_RELAXED, gripR: GRIP_RELAXED },
    apply: () => {
      const st = hands.state;
      for (const side of SIDES) {
        const pron = side === 'L' ? st.pronL : st.pronR;
        const grip = THREE.MathUtils.clamp(side === 'L' ? st.gripL : st.gripR, 0, GRIP_FIST);
        // Pronation turns the palm towards the body: about elbow → wrist, positive on the left
        const step = ((side === 'L' ? 1 : -1) * pron) / TWIST_SEGMENTS;
        for (let k = 1; k <= TWIST_SEGMENTS; k++) {
          bones[boneName.twist(side, k) as BoneKey].quaternion.setFromAxisAngle(FOREARM[side].axis, step);
        }
        for (const d of DIGITS) {
          for (let j = 1; j <= 3; j++) {
            digitRotation(HAND_KIN[side].digits[d], j - 1, grip, bones[boneName.digit(d, side, j) as BoneKey].quaternion);
          }
        }
      }
    },
    grip: {
      L: { centre: HAND_KIN.L.gripCentre.clone(), across: HAND_KIN.L.a.clone(), palm: HAND_KIN.L.n.clone() },
      R: { centre: HAND_KIN.R.gripCentre.clone(), across: HAND_KIN.R.a.clone(), palm: HAND_KIN.R.n.clone() },
    },
  };
  hands.apply();

  // World anchor points attached directly to bones for floating labels & neon point light
  const muscleAnchors = {} as Record<SubMuscleId, THREE.Object3D>;
  const addAnchor = (bone: BoneKey, id: SubMuscleId, localGlb: [number, number, number]) => {
    const obj = new THREE.Object3D();
    obj.position.set(localGlb[0], localGlb[1], localGlb[2]);
    bones[bone].add(obj);
    muscleAnchors[id] = obj;
  };

  addAnchor('neck', 'neck_front', [-0.24, 0.16, 0.14]);
  addAnchor('chest', 'traps_upper', [0.3, 0.92, -0.22]);
  addAnchor('chest', 'traps_mid', [-0.3, 0.44, -0.34]);
  addAnchor('shoulderR', 'delt_front', [-0.22, 0.02, 0.16]);
  addAnchor('shoulderR', 'delt_side', [-0.28, 0.02, -0.02]);
  addAnchor('shoulderR', 'delt_rear', [-0.24, 0.0, -0.2]);
  addAnchor('chest', 'chest_upper', [-0.38, 0.62, 0.48]);
  addAnchor('chest', 'chest_mid', [-0.42, 0.36, 0.54]);
  addAnchor('chest', 'chest_lower', [-0.42, 0.08, 0.48]);
  addAnchor('shoulderL', 'biceps_brachii', [0.22, -0.45, 0.18]);
  addAnchor('shoulderL', 'brachialis', [0.26, -0.66, 0.06]);
  addAnchor('shoulderR', 'triceps_long', [-0.18, -0.44, -0.22]);
  addAnchor('shoulderR', 'triceps_lateral', [-0.26, -0.46, -0.18]);
  addAnchor('elbowL', 'forearm_flexors', [0.24, -0.34, 0.16]);
  addAnchor('elbowR', 'forearm_extensors', [-0.3, -0.34, -0.06]);
  addAnchor('abdomen', 'abs_upper', [0.24, 0.56, 0.5]);
  addAnchor('abdomen', 'abs_lower', [0.22, -0.1, 0.42]);
  addAnchor('abdomen', 'obliques_ext', [-0.48, 0.14, 0.14]);
  addAnchor('chest', 'serratus', [-0.52, 0.14, 0.24]);
  addAnchor('chest', 'lats_upper', [-0.56, 0.14, -0.24]);
  addAnchor('abdomen', 'lats_lower', [-0.5, 0.22, -0.28]);
  addAnchor('chest', 'upper_back', [0.34, 0.48, -0.36]);
  addAnchor('abdomen', 'lower_back', [0.26, 0.05, -0.32]);
  addAnchor('hips', 'glute_max', [-0.42, -0.08, -0.44]);
  addAnchor('hips', 'glute_med', [0.54, 0.2, -0.14]);
  addAnchor('hipR', 'quad_rectus', [-0.18, -0.65, 0.34]);
  addAnchor('hipR', 'quad_outer', [-0.34, -0.78, 0.2]);
  addAnchor('hipL', 'quad_inner', [0.16, -0.98, 0.24]);
  addAnchor('hipL', 'ham_outer', [0.28, -0.75, -0.3]);
  addAnchor('hipR', 'ham_inner', [-0.18, -0.78, -0.3]);
  addAnchor('kneeR', 'calf_gastroc', [-0.2, -0.44, -0.36]);
  addAnchor('kneeR', 'calf_soleus', [-0.24, -0.78, -0.26]);
  addAnchor('kneeL', 'shin_tibialis', [0.18, -0.58, 0.2]);

  // Dispose original unskinned GLB geometries/materials
  srcMeshes.forEach((m) => {
    m.geometry.dispose();
    if (Array.isArray(m.material)) m.material.forEach((mat) => mat.dispose());
    else m.material.dispose();
  });

  const joints: HumanoidJoints = {
    root,
    hips: bones.hips,
    abdomen: bones.abdomen,
    chest: bones.chest,
    neck: bones.neck,
    head: bones.head,
    shoulderL: bones.shoulderL,
    shoulderR: bones.shoulderR,
    elbowL: bones.elbowL,
    elbowR: bones.elbowR,
    wristL: bones.wristL,
    wristR: bones.wristR,
    hipL: bones.hipL,
    hipR: bones.hipR,
    kneeL: bones.kneeL,
    kneeR: bones.kneeR,
    ankleL: bones.ankleL,
    ankleR: bones.ankleR,
  };

  return {
    sceneNode,
    root,
    joints,
    selectableMeshes,
    refreshPickBounds,
    muscleMaterials,
    muscleAnchors,
    highlightUniforms,
    contactProbes,
    hands,
    applyPalette: (theme) => {
      const pal = FIGURE_PALETTE[theme];
      for (const id of ALL_SUB_MUSCLE_IDS) muscleMaterials[id].color.setHex(pal.muscle);
      deepMat.color.setHex(pal.deep);
      tendonMat.color.setHex(pal.tendon);
      innerCoreMat.color.setHex(pal.core);
      extremityMat.color.setHex(pal.extremity);
      boneMat.color.setHex(pal.bone);
    },
    dispose: () => {
      disposableGeos.forEach((g) => g.dispose());
      disposableMats.forEach((m) => m.dispose());
      fiberMaps.dispose();
      skeleton.dispose();
    },
  };
}
