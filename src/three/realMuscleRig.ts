import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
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
import {
  ellipsoidSdf,
  ShellRegion,
  taperedCapsuleSdf,
  type ShellRegionOptions,
} from './extremityShells';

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
  /** Shared PBR materials per fine-grained SubMuscleId */
  muscleMaterials: Record<SubMuscleId, THREE.MeshPhysicalMaterial>;
  /** World anchor Object3Ds per SubMuscleId for projected labels & glow light */
  muscleAnchors: Record<SubMuscleId, THREE.Object3D>;
  /** Per-material highlight uniforms (red anatomical-atlas tint, fades toward tendon ends) */
  highlightUniforms: Record<SubMuscleId, MuscleHighlightUniforms>;
  /** Bone-local extreme points of the geometry each bone drives (for floor contact) */
  contactProbes: ContactProbes;
  /** Swap the non-highlighted figure palette between light atlas ivory and dark obsidian */
  applyPalette: (theme: 'studio' | 'obsidian') => void;
  dispose: () => void;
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
    head: 0xb0b1b3,
    tendon: 0xeeeeec,
    core: 0x9c9ea1,
    extremity: 0x9e9fa1,
  },
  obsidian: {
    muscle: 0x3d444d,
    deep: 0x252a30,
    head: 0x20242a,
    tendon: 0x737a72,
    core: 0x181b1f,
    extremity: 0x2c3137,
  },
} as const;

/**
 * Bakes a per-vertex `aBelly` weight (0 at the tendon ends of a muscle, 1 across its
 * fleshy belly) by projecting every vertex onto the mesh's principal (longest) axis.
 * Lets the red highlight fade softly into white tendons like an anatomy atlas plate.
 */
function bakeMuscleBelly(geo: THREE.BufferGeometry): void {
  const pos = geo.attributes.position as THREE.BufferAttribute;
  const n = pos.count;
  const out = new Float32Array(n).fill(1);
  // muscles.glb stores left & right muscles in ONE mesh: analyse each body side on its own
  const left: number[] = [];
  const right: number[] = [];
  for (let i = 0; i < n; i++) (pos.getX(i) >= 0 ? left : right).push(i);
  bakeBellyForSubset(pos, left, out);
  bakeBellyForSubset(pos, right, out);
  geo.setAttribute('aBelly', new THREE.Float32BufferAttribute(out, 1));
}

function bakeBellyForSubset(
  pos: THREE.BufferAttribute,
  ids: number[],
  out: Float32Array,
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
    out[i] = smoothstep(0.0, 0.16, t) * (1 - smoothstep(0.84, 1.0, t));
  }
}

/** Exact measured scale converting OrganUI muscles.glb units (h=6.586) to 1.80m human height */
const GLB_MIN_Y = -3.2932;
const GLB_HEIGHT = 6.5862;
export const HUMAN_SCALE = 1.8 / GLB_HEIGHT; // ~0.2733

/** Exact anatomical joint positions measured from public/models/muscles.glb local space */
const BONE_WORLD_GLB = {
  hips: new THREE.Vector3(0, -0.02, -0.08),
  abdomen: new THREE.Vector3(0, 0.56, -0.05),
  chest: new THREE.Vector3(0, 1.36, -0.08),
  neck: new THREE.Vector3(0, 2.18, -0.1),
  head: new THREE.Vector3(0, 2.58, -0.05),
  shoulderL: new THREE.Vector3(0.68, 1.98, -0.14),
  shoulderR: new THREE.Vector3(-0.68, 1.98, -0.14),
  elbowL: new THREE.Vector3(0.86, 1.0, -0.1),
  elbowR: new THREE.Vector3(-0.86, 1.0, -0.1),
  wristL: new THREE.Vector3(1.08, 0.08, 0.05),
  wristR: new THREE.Vector3(-1.08, 0.08, 0.05),
  hipL: new THREE.Vector3(0.34, -0.08, -0.1),
  hipR: new THREE.Vector3(-0.34, -0.08, -0.1),
  kneeL: new THREE.Vector3(0.35, -1.66, -0.04),
  kneeR: new THREE.Vector3(-0.35, -1.66, -0.04),
  ankleL: new THREE.Vector3(0.35, -3.02, -0.14),
  ankleR: new THREE.Vector3(-0.35, -3.02, -0.14),
};

const ALL_SUB_MUSCLE_IDS = Object.keys(SUB_MUSCLES) as SubMuscleId[];

/**
 * Maps every one of the 177 real anatomical skeletal muscle names inside
 * OrganUI's muscles.glb to a fine-grained SubMuscleId (or smooth obsidian
 * cranium/hand/foot zone). Multi-head single meshes are split cleanly below.
 */
export function classifySubMuscleName(name: string): SubMuscleId | NonMuscleZone {
  const n = name.toLowerCase();

  // Head / facial muscles -> sleek matte obsidian faceless mannequin shell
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

/**
 * Bone index registry for our 18-bone anatomical THREE.Skeleton.
 */
const BONE_NAMES = [
  'hips',
  'abdomen',
  'chest',
  'neck',
  'head',
  'shoulderL',
  'shoulderR',
  'elbowL',
  'elbowR',
  'wristL',
  'wristR',
  'hipL',
  'hipR',
  'kneeL',
  'kneeR',
  'ankleL',
  'ankleR',
] as const;

type BoneKey = (typeof BONE_NAMES)[number];
const BONE_IDX: Record<BoneKey, number> = Object.fromEntries(
  BONE_NAMES.map((name, i) => [name, i]),
) as Record<BoneKey, number>;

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
  _z: number,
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

  const sh: BoneKey = isLeft ? 'shoulderL' : 'shoulderR';
  const el: BoneKey = isLeft ? 'elbowL' : 'elbowR';
  const wr: BoneKey = isLeft ? 'wristL' : 'wristR';
  const hp: BoneKey = isLeft ? 'hipL' : 'hipR';
  const kn: BoneKey = isLeft ? 'kneeL' : 'kneeR';
  const ak: BoneKey = isLeft ? 'ankleL' : 'ankleR';

  // Head shell (solid on head bone)
  if (cls === 'headShell') {
    set1('head');
    return;
  }

  // Hand intrinsic muscles (including palmar-interossei which lacks '-hand' suffix!)
  if (
    meshName.includes('-hand') ||
    meshName === 'palmar-interossei' ||
    (/pollicis/.test(meshName) && !/longus/.test(meshName) && !/^extensor-/.test(meshName))
  ) {
    set1(wr);
    return;
  }

  // Foot intrinsic muscles (including plantar-interossei & brevis toe muscles!)
  if (
    meshName.includes('-foot') ||
    meshName === 'plantar-interossei' ||
    /^(abductor-hallucis|flexor-digitorum-brevis|extensor-digitorum-brevis|extensor-hallucis-brevis|quadratus-plantae|flexor-hallucis-brevis|adductor-hallucis)/.test(
      meshName,
    )
  ) {
    set1(ak);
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

  // Forearms -> elbow, handing over fully to the wrist so finger tendons move with the hand
  if (cls === 'forearms') {
    if (y < 0.24) {
      set2(el, wr, smoothstep(0.24, 0.04, y));
    } else if (y > 1.05) {
      set2(sh, el, smoothstep(1.38, 0.98, y));
    } else {
      set1(el);
    }
    return;
  }

  // Biceps & Triceps -> upper arm blending softly into elbow at crease
  if (cls === 'biceps' || cls === 'triceps') {
    if (y < 1.15) {
      set2(sh, el, smoothstep(1.18, 0.78, y) * 0.55);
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

  // Chest -> mostly chest, subtle shoulder attachment blend on far outer lateral edge
  if (cls === 'chest') {
    if (ax > 0.56 && y > 1.6) {
      set2('chest', sh, smoothstep(0.56, 0.84, ax) * 0.55);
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

  // Lats -> smooth V-taper blend abdomen -> chest -> tiny shoulder follow
  if (cls === 'lats') {
    if (ax > 0.58 && y > 1.55) {
      set2('chest', sh, smoothstep(0.58, 0.82, ax) * 0.4);
    } else {
      set2('abdomen', 'chest', smoothstep(0.62, 1.45, y));
    }
    return;
  }

  // Upper Back & Lower Back
  if (cls === 'upperBack') {
    set1('chest');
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
      // Fully on the ankle below the joint so toe tendons stay inside the foot shell
      set2(kn, ak, smoothstep(-2.78, -3.04, y));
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
    set1(y < 0.12 ? wr : el);
  } else if (y > 1.35) {
    if (ax > 0.68) set1(sh);
    else set1('chest');
  } else if (y > 0.42) {
    if (ax > 0.68) set1(el);
    else set1('abdomen');
  } else if (y > -0.25) {
    if (ax > 0.75) set1(wr);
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
 * Hand & foot shell regions in muscles.glb space (left side = +x, mirrored for the right).
 * Fingers/toes get tubes around their tendons; palm, wrist, midfoot and ankle get
 * per-slice hull fills (inset under the muscles above the wrist/ankle).
 */
function createExtremityShellRegions(): Array<{ region: ShellRegion; weightCls: MuscleId }> {
  const out: Array<{ region: ShellRegion; weightCls: MuscleId }> = [];
  const FINGER_R = 0.021;
  const TOE_R = 0.022;
  for (const side of [1, -1] as const) {
    const xLo = (a: number, b: number) => (side > 0 ? a : -b);
    const xHi = (a: number, b: number) => (side > 0 ? b : -a);

    const hand: ShellRegionOptions = {
      min: new THREE.Vector3(xLo(0.8, 1.4), -0.68, -0.22),
      max: new THREE.Vector3(xHi(0.8, 1.4), 0.62, 0.42),
      voxel: 0.0072,
      blurPasses: 3,
      // Full tubes below the wrist, fading out across the distal forearm
      radius: (_x, y) => FINGER_R * (1 - smoothstep(0.04, 0.14, y)),
      fills: [
        {
          axis: 1,
          // Wrist/forearm core keeps going under the muscle bellies so its end stays hidden
          weight: (y) => 1 - smoothstep(0.42, 0.56, y),
          offset: (y) => THREE.MathUtils.lerp(FINGER_R, -0.014, smoothstep(0.04, 0.16, y)),
          linkRadius: 0.028,
        },
      ],
    };
    out.push({ region: new ShellRegion(hand), weightCls: 'forearms' });

    const foot: ShellRegionOptions = {
      min: new THREE.Vector3(xLo(0.1, 0.64), -3.36, -0.44),
      max: new THREE.Vector3(xHi(0.1, 0.64), -2.3, 0.58),
      voxel: 0.008,
      // Thin at the back of the heel so the smooth calcaneus pad (not the flat Achilles) shapes it
      radius: (_x, y, z) =>
        TOE_R * (1 - smoothstep(-3.04, -2.86, y)) * THREE.MathUtils.lerp(0.35, 1, smoothstep(-0.26, -0.14, z)),
      fills: [
        {
          // Foot body: slices across the length of the foot (toes stay separate);
          // hands the back of the heel over to the calcaneus pad below
          axis: 2,
          weight: (z) => smoothstep(-0.34, -0.18, z),
          offset: () => TOE_R,
          filter: (_x, y) => y < -2.98,
          linkRadius: 0.026,
        },
      ],
      solids: [
        // Heel (calcaneus + fat pad), placed from the Achilles insertion and plantar muscle origins
        ellipsoidSdf(side * 0.29, -3.19, -0.255, 0.076, 0.09, 0.105),
        // Ankle & distal shin core along the measured leg axis, inset under the tendons
        taperedCapsuleSdf([side * 0.3, -3.06, -0.12], [side * 0.33, -2.45, -0.18], 0.08, 0.06),
      ],
    };
    out.push({ region: new ShellRegion(foot), weightCls: 'calves' });
  }
  return out;
}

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

/**
 * Loads the real MIT-licensed 177-muscle sculpted human body from `/models/muscles.glb`
 * and binds every muscle mesh cleanly to our articulated 18-bone THREE.Skeleton!
 */
export async function loadRealMuscleHumanoid(
  maxAnisotropy = 4,
): Promise<RealHumanoidRig> {
  const gltf = await loadMuscleModel();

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

  makeBone('hips');
  makeBone('abdomen', 'hips');
  makeBone('chest', 'abdomen');
  makeBone('neck', 'chest');
  makeBone('head', 'neck');
  makeBone('shoulderL', 'chest');
  makeBone('shoulderR', 'chest');
  makeBone('elbowL', 'shoulderL');
  makeBone('elbowR', 'shoulderR');
  makeBone('wristL', 'elbowL');
  makeBone('wristR', 'elbowR');
  makeBone('hipL', 'hips');
  makeBone('hipR', 'hips');
  makeBone('kneeL', 'hipL');
  makeBone('kneeR', 'hipR');
  makeBone('ankleL', 'kneeL');
  makeBone('ankleR', 'kneeR');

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

  const headShellMat = trackMat(
    new THREE.MeshPhysicalMaterial({
      color: FIGURE_PALETTE.studio.head,
      map: fiberMaps.albedoMap,
      roughness: 0.62,
      metalness: 0.0,
      clearcoat: 0.12,
      clearcoatRoughness: 0.5,
    }),
  );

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

  // Solid skin shells for hands & feet, grown from the real tendons/intrinsic muscles
  const shellRegions = createExtremityShellRegions();
  const regionBoxes = shellRegions.map(
    ({ region }) => new THREE.Box3(region.opts.min, region.opts.max),
  );
  const geoBox = new THREE.Box3();

  for (const src of srcMeshes) {
    const rawName = src.name || src.parent?.name || '';
    const normName = rawName.toLowerCase();
    if (SKIP_MESHES.has(normName)) continue;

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

    geoBox.setFromBufferAttribute(baseGeo.attributes.position as THREE.BufferAttribute);
    shellRegions.forEach(({ region }, i) => {
      if (geoBox.intersectsBox(regionBoxes[i])) region.addGeometry(baseGeo);
    });

    if (normName === 'rectus-abdominis') {
      tuckRectusUnderPecs(baseGeo);
    }

    applySkinAttributes(baseGeo, rawName, parentCls);

    // OrganUI muscles.glb ships with ZERO UVs — generate anatomical fiber-direction UVs & smooth AO
    // BEFORE clipping/splitting so newly interpolated seam vertices inherit clean UVs, normals & AO!
    if (subCls !== 'headShell' && subCls !== 'tendon') {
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
      subCls === 'headShell'
        ? headShellMat
        : subCls === 'tendon'
          ? tendonMat
          : subCls === 'deep'
            ? deepMat
            : muscleMaterials[subCls];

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

  // Create smooth anatomical cranium core inside the obsidian facial muscles so head silhouette looks completely solid & smooth from every angle!
  const skullGeo = new THREE.SphereGeometry(0.24, 24, 20);
  skullGeo.scale(0.88, 1.15, 1.05);
  skullGeo.translate(0, 2.86, -0.02);
  disposableGeos.push(skullGeo);
  const skullSkinCount = skullGeo.attributes.position.count;
  const sIdx = new Uint16Array(skullSkinCount * 4);
  const sW = new Float32Array(skullSkinCount * 4);
  for (let i = 0; i < skullSkinCount; i++) {
    sIdx[i * 4] = BONE_IDX.head;
    sW[i * 4] = 1;
  }
  skullGeo.setAttribute('skinIndex', new THREE.Uint16BufferAttribute(sIdx, 4));
  skullGeo.setAttribute('skinWeight', new THREE.Float32BufferAttribute(sW, 4));
  const skullMesh = new THREE.SkinnedMesh(skullGeo, headShellMat);
  skullMesh.castShadow = true;
  skullMesh.receiveShadow = true;
  skullMesh.frustumCulled = false;
  skullMesh.bind(skeleton, restBindMatrix);
  skinnedGroup.add(skullMesh);

  // Sculpted obsidian inner torso core + sternum filler + solid foot shells so no holes or skeletal gaps show!
  const innerCoreMat = trackMat(
    new THREE.MeshPhysicalMaterial({
      color: FIGURE_PALETTE.studio.core,
      roughness: 0.7,
      metalness: 0.0,
      clearcoat: 0.1,
      clearcoatRoughness: 0.5,
    }),
  );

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

  // Main dark inner torso/pelvis silhouette (safely recessed behind abdominal wall)
  const coreGeo = new THREE.CapsuleGeometry(0.285, 1.38, 12, 22);
  coreGeo.scale(1.14, 1.0, 0.72);
  coreGeo.translate(0, 1.04, -0.04);
  addSkinnedCore(coreGeo, (_x, cy) => {
    computeVertexWeights('inner-core', 'abs', 0, cy, 0, tmpIdx, tmpW);
  });

  // Contoured obsidian sternum & upper chest plate filling the notch between left/right pectoralis major
  const sternumGeo = new THREE.CapsuleGeometry(0.145, 0.56, 10, 18);
  sternumGeo.scale(1.2, 1.0, 0.56);
  sternumGeo.translate(0, 1.66, 0.255);
  addSkinnedCore(sternumGeo, () => {
    tmpIdx[0] = BONE_IDX.chest;
    tmpIdx[1] = 0;
    tmpW[0] = 1;
    tmpW[1] = 0;
  });

  // Hand & foot skin shells (skinned exactly like the tendons they enclose)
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
  for (const { region, weightCls } of shellRegions) {
    const shellGeo = region.build();
    if (!shellGeo) continue;
    disposableGeos.push(shellGeo);
    applySkinAttributes(shellGeo, 'extremity-shell', weightCls);
    const shell = new THREE.SkinnedMesh(shellGeo, extremityMat);
    shell.name = 'extremity-shell';
    shell.castShadow = true;
    shell.receiveShadow = true;
    shell.frustumCulled = false;
    shell.bind(skeleton, restBindMatrix);
    skinnedGroup.add(shell);
  }

  // Floor-contact probes: extremes of the rest geometry each bone (mostly) drives, in bone space
  const probeCollectors = BONE_NAMES.map(() => extremePointsCollector(48));
  skinnedGroup.children.forEach((child) => {
    const mesh = child as THREE.SkinnedMesh;
    if (!mesh.isSkinnedMesh) return;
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
  const contactProbes: ContactProbes = {};
  BONE_NAMES.forEach((name, i) => {
    const pts = probeCollectors[i].result();
    if (pts) contactProbes[name] = pts;
  });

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
    muscleMaterials,
    muscleAnchors,
    highlightUniforms,
    contactProbes,
    applyPalette: (theme) => {
      const pal = FIGURE_PALETTE[theme];
      for (const id of ALL_SUB_MUSCLE_IDS) muscleMaterials[id].color.setHex(pal.muscle);
      deepMat.color.setHex(pal.deep);
      headShellMat.color.setHex(pal.head);
      tendonMat.color.setHex(pal.tendon);
      innerCoreMat.color.setHex(pal.core);
      extremityMat.color.setHex(pal.extremity);
    },
    dispose: () => {
      disposableGeos.forEach((g) => g.dispose());
      disposableMats.forEach((m) => m.dispose());
      fiberMaps.dispose();
      skeleton.dispose();
    },
  };
}
