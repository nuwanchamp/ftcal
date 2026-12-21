import * as THREE from 'three';
import type { EquipmentType } from '../types/anatomy';
import { DECLINE_BOX_HEIGHT, type SupportSpec } from './groundContact';

/** Height of the exercise mat's top surface (m) */
export const MAT_TOP = 0.016;

export interface EquipmentRig {
  group: THREE.Group;
  setActive: (type: EquipmentType) => void;
  /** Show the extra apparatus an exercise's support needs (the decline push-up bench) */
  setProp: (prop: SupportSpec['prop'] | null) => void;
  dispose: () => void;
}

/**
 * Builds minimalist architectural calisthenics apparatus:
 * Pull-up rig (bar y=2.24m), Parallel dip bars (rail y=1.18m),
 * Low inverted-row bar (rail y=0.92m), and dark studio exercise mat.
 */
export function buildEquipmentRig(): EquipmentRig {
  const group = new THREE.Group();
  const geos: THREE.BufferGeometry[] = [];
  const mats: THREE.Material[] = [];

  const trackGeo = <T extends THREE.BufferGeometry>(g: T): T => {
    geos.push(g);
    return g;
  };
  const trackMat = <T extends THREE.Material>(m: T): T => {
    mats.push(m);
    return m;
  };

  const steelMat = trackMat(
    new THREE.MeshPhysicalMaterial({
      color: 0x202428,
      metalness: 0.72,
      roughness: 0.36,
      clearcoat: 0.15,
    }),
  );

  const knurlBarMat = trackMat(
    new THREE.MeshStandardMaterial({
      color: 0x8b9299,
      metalness: 0.9,
      roughness: 0.28,
    }),
  );

  const rubberMat = trackMat(
    new THREE.MeshStandardMaterial({
      color: 0x16181b,
      metalness: 0.04,
      roughness: 0.88,
    }),
  );

  const matSurface = trackMat(
    new THREE.MeshStandardMaterial({
      color: 0x23272c,
      metalness: 0.02,
      roughness: 0.9,
      polygonOffset: true,
      polygonOffsetFactor: -1,
      polygonOffsetUnits: -1,
    }),
  );

  const addTube = (
    parent: THREE.Group,
    r: number,
    len: number,
    pos: [number, number, number],
    rot: [number, number, number] = [0, 0, 0],
    mat: THREE.Material = steelMat,
  ) => {
    const mesh = new THREE.Mesh(trackGeo(new THREE.CylinderGeometry(r, r, len, 18)), mat);
    mesh.position.set(pos[0], pos[1], pos[2]);
    mesh.rotation.set(rot[0], rot[1], rot[2]);
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    parent.add(mesh);
    return mesh;
  };

  // === 1. FLOOR MAT ===
  const floorGroup = new THREE.Group();
  const matMesh = new THREE.Mesh(trackGeo(new THREE.BoxGeometry(0.95, MAT_TOP, 2.15)), matSurface);
  matMesh.position.set(0, MAT_TOP / 2, 0);
  matMesh.receiveShadow = true;
  floorGroup.add(matMesh);
  // Subtle lime accent trim line along front & back edges
  const trimMat = trackMat(
    new THREE.MeshStandardMaterial({
      color: 0x99c212,
      roughness: 0.55,
      metalness: 0.1,
    }),
  );
  for (const z of [-1.06, 1.06]) {
    const trim = new THREE.Mesh(trackGeo(new THREE.BoxGeometry(0.91, 0.017, 0.012)), trimMat);
    trim.position.set(0, 0.0085, z);
    floorGroup.add(trim);
  }
  group.add(floorGroup);

  // Padded bench under the toes for decline push-ups (top at MAT_TOP + DECLINE_BOX_HEIGHT)
  const declineBox = new THREE.Group();
  const boxW = 0.6;
  const boxD = 0.26;
  const padH = 0.035;
  const baseH = DECLINE_BOX_HEIGHT - padH;
  const boxZ = -0.935;
  const boxBase = new THREE.Mesh(trackGeo(new THREE.BoxGeometry(boxW, baseH, boxD)), steelMat);
  boxBase.position.set(0, MAT_TOP + baseH / 2, boxZ);
  const boxPad = new THREE.Mesh(
    trackGeo(new THREE.BoxGeometry(boxW + 0.01, padH, boxD + 0.01)),
    rubberMat,
  );
  boxPad.position.set(0, MAT_TOP + baseH + padH / 2, boxZ);
  const boxTrim = new THREE.Mesh(trackGeo(new THREE.BoxGeometry(boxW + 0.012, 0.012, 0.012)), trimMat);
  boxTrim.position.set(0, MAT_TOP + baseH + 0.006, boxZ + boxD / 2 + 0.001);
  for (const mesh of [boxBase, boxPad, boxTrim]) {
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    declineBox.add(mesh);
  }
  declineBox.visible = false;
  group.add(declineBox);

  // === 2. PULL-UP BAR RIG (bar at y = 2.24m, z = 0) ===
  const pullupGroup = new THREE.Group();
  for (const s of [-1, 1]) {
    const x = s * 0.72;
    // Vertical stanchion
    addTube(pullupGroup, 0.028, 2.34, [x, 1.17, 0]);
    // Base stabilizer rail
    addTube(pullupGroup, 0.024, 1.08, [x, 0.024, 0], [Math.PI / 2, 0, 0]);
    // End rubber caps
    addTube(pullupGroup, 0.03, 0.04, [x, 0.024, 0.54], [Math.PI / 2, 0, 0], rubberMat);
    addTube(pullupGroup, 0.03, 0.04, [x, 0.024, -0.54], [Math.PI / 2, 0, 0], rubberMat);
    // Diagonal gusset braces
    addTube(pullupGroup, 0.018, 0.44, [x, 0.2, 0.2], [Math.PI / 4, 0, 0]);
    addTube(pullupGroup, 0.018, 0.44, [x, 0.2, -0.2], [-Math.PI / 4, 0, 0]);
    // Top cap
    addTube(pullupGroup, 0.032, 0.03, [x, 2.34, 0], [0, 0, 0], rubberMat);
  }
  // Overhead knurled pull-up bar
  addTube(pullupGroup, 0.019, 1.46, [0, 2.24, 0], [0, 0, Math.PI / 2], knurlBarMat);
  // Rear cross-member stabilizer
  addTube(pullupGroup, 0.02, 1.44, [0, 0.025, -0.46], [0, 0, Math.PI / 2], steelMat);
  group.add(pullupGroup);

  // === 3. PARALLEL DIP BARS (rails at y = 1.18m, x = ±0.34m) ===
  const dipGroup = new THREE.Group();
  for (const s of [-1, 1]) {
    const x = s * 0.34;
    // Top grip bar
    addTube(dipGroup, 0.021, 0.92, [x, 1.18, 0], [Math.PI / 2, 0, 0], knurlBarMat);
    // Front & rear upright legs
    addTube(dipGroup, 0.022, 1.18, [x, 0.59, 0.42]);
    addTube(dipGroup, 0.022, 1.18, [x, 0.59, -0.42]);
    // Bottom crossbar connecting front/back legs
    addTube(dipGroup, 0.024, 0.98, [x, 0.024, 0], [Math.PI / 2, 0, 0]);
    // Rubber floor caps
    addTube(dipGroup, 0.029, 0.04, [x, 0.024, 0.49], [Math.PI / 2, 0, 0], rubberMat);
    addTube(dipGroup, 0.029, 0.04, [x, 0.024, -0.49], [Math.PI / 2, 0, 0], rubberMat);
  }
  // Rear linking bar at floor level
  addTube(dipGroup, 0.018, 0.68, [0, 0.024, -0.44], [0, 0, Math.PI / 2], steelMat);
  group.add(dipGroup);

  // === 4. LOW INVERTED ROW BAR (bar at y = 0.92m, z = 0.1) ===
  const lowBarGroup = new THREE.Group();
  for (const s of [-1, 1]) {
    const x = s * 0.62;
    addTube(lowBarGroup, 0.022, 0.92, [x, 0.46, 0.1]);
    addTube(lowBarGroup, 0.022, 0.68, [x, 0.022, 0.1], [Math.PI / 2, 0, 0]);
    addTube(lowBarGroup, 0.027, 0.036, [x, 0.022, 0.44], [Math.PI / 2, 0, 0], rubberMat);
    addTube(lowBarGroup, 0.027, 0.036, [x, 0.022, -0.24], [Math.PI / 2, 0, 0], rubberMat);
  }
  addTube(lowBarGroup, 0.018, 1.24, [0, 0.92, 0.1], [0, 0, Math.PI / 2], knurlBarMat);
  group.add(lowBarGroup);

  const setActive = (type: EquipmentType) => {
    floorGroup.visible = type === 'floor';
    pullupGroup.visible = type === 'pullupBar';
    dipGroup.visible = type === 'dipBars';
    lowBarGroup.visible = type === 'lowBar';
  };

  setActive('none');

  return {
    group,
    setActive,
    setProp: (prop) => {
      declineBox.visible = prop === 'declineBox';
    },
    dispose: () => {
      geos.forEach((g) => g.dispose());
      mats.forEach((m) => m.dispose());
    },
  };
}
