import * as THREE from 'three';
import type { MuscleId, SubMuscleId } from '../types/anatomy';

export interface MuscleFiberPBRMaps {
  albedoMap: THREE.CanvasTexture;
  normalMap: THREE.CanvasTexture;
  roughnessMap: THREE.CanvasTexture;
  emissiveMaskMap: THREE.CanvasTexture;
  dispose: () => void;
}

function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

function smoothstep(a: number, b: number, x: number): number {
  const t = clamp((x - a) / (b - a), 0, 1);
  return t * t * (3 - 2 * t);
}

/**
 * Generates a tileable seamless 512×512 silky anatomical skeletal-muscle fascicle PBR map suite.
 * Deliberately subtle (like a ZBrush sculpted obsidian anatomical statue): soft rounded cosine
 * fascicle bellies with gentle sheen relief — zero harsh corrugated corduroy or barcode stripes!
 */
export function createMuscleFiberPBRMaps(maxAnisotropy: number): MuscleFiberPBRMaps {
  const size = 512;
  const height = new Float32Array(size * size);

  for (let y = 0; y < size; y++) {
    const v = (y / size) * Math.PI * 2;
    for (let x = 0; x < size; x++) {
      const u = (x / size) * Math.PI * 2;

      // Very gentle periodic organic drift along fiber length
      const warp = Math.sin(v * 1 + Math.cos(u * 2) * 0.25) * 0.032;
      const uw = u + warp;

      // Smooth rounded muscle fascicle bellies (cosine, NOT sharp rectified |sin| valleys!)
      const coarse = (0.5 + 0.5 * Math.cos(uw * 12)) * 0.58;
      const med = (0.5 + 0.5 * Math.cos(uw * 26 + 1.1)) * 0.28;
      const fine = (0.5 + 0.5 * Math.cos(uw * 52 + 2.3)) * 0.14;

      height[y * size + x] = clamp(coarse + med + fine, 0, 1);
    }
  }

  const albedoCanvas = document.createElement('canvas');
  albedoCanvas.width = size;
  albedoCanvas.height = size;
  const aCtx = albedoCanvas.getContext('2d')!;
  const aImg = aCtx.createImageData(size, size);

  const normalCanvas = document.createElement('canvas');
  normalCanvas.width = size;
  normalCanvas.height = size;
  const nCtx = normalCanvas.getContext('2d')!;
  const nImg = nCtx.createImageData(size, size);

  const roughCanvas = document.createElement('canvas');
  roughCanvas.width = size;
  roughCanvas.height = size;
  const rCtx = roughCanvas.getContext('2d')!;
  const rImg = rCtx.createImageData(size, size);

  const emCanvas = document.createElement('canvas');
  emCanvas.width = size;
  emCanvas.height = size;
  const eCtx = emCanvas.getContext('2d')!;
  const eImg = eCtx.createImageData(size, size);

  // Subtle sculpted relief (soft satin anatomical sheen, zero corrugated tin look)
  const normalStrength = 1.05;

  for (let y = 0; y < size; y++) {
    const ym = (y - 1 + size) % size;
    const yp = (y + 1) % size;
    for (let x = 0; x < size; x++) {
      const xm = (x - 1 + size) % size;
      const xp = (x + 1) % size;

      const h = height[y * size + x];
      const idx = (y * size + x) * 4;

      // Delicate 16% tonal modulation (silky fibers, never zebra stripes)
      const aVal = Math.round(clamp(214 + h * 41, 0, 255));
      aImg.data[idx] = aVal;
      aImg.data[idx + 1] = aVal;
      aImg.data[idx + 2] = aVal;
      aImg.data[idx + 3] = 255;

      // Soft tangent-space normal map from toroidal central differences
      const dX = (height[y * size + xp] - height[y * size + xm]) * normalStrength;
      const dY = (height[yp * size + x] - height[ym * size + x]) * normalStrength;
      const invLen = 1 / Math.sqrt(dX * dX + dY * dY + 1);
      nImg.data[idx] = Math.round(((-dX * invLen) * 0.5 + 0.5) * 255);
      nImg.data[idx + 1] = Math.round(((-dY * invLen) * 0.5 + 0.5) * 255);
      nImg.data[idx + 2] = Math.round((invLen * 0.5 + 0.5) * 255);
      nImg.data[idx + 3] = 255;

      // Smooth satin-matte roughness contrast: ridges 0.36, grooves 0.56
      const rVal = Math.round(clamp((0.56 - h * 0.2) * 255, 0, 255));
      rImg.data[idx] = rVal;
      rImg.data[idx + 1] = rVal;
      rImg.data[idx + 2] = rVal;
      rImg.data[idx + 3] = 255;

      // Gentle linear emissive fiber mask (0.82 -> 1.0) so glowing neon lime stays smooth & silky!
      const eVal = Math.round(clamp((0.82 + h * 0.18) * 255, 0, 255));
      eImg.data[idx] = eVal;
      eImg.data[idx + 1] = eVal;
      eImg.data[idx + 2] = eVal;
      eImg.data[idx + 3] = 255;
    }
  }

  aCtx.putImageData(aImg, 0, 0);
  nCtx.putImageData(nImg, 0, 0);
  rCtx.putImageData(rImg, 0, 0);
  eCtx.putImageData(eImg, 0, 0);

  const configure = (canvas: HTMLCanvasElement, isColor: boolean): THREE.CanvasTexture => {
    const tex = new THREE.CanvasTexture(canvas);
    tex.wrapS = THREE.RepeatWrapping;
    tex.wrapT = THREE.RepeatWrapping;
    tex.anisotropy = Math.min(8, maxAnisotropy);
    tex.colorSpace = isColor ? THREE.SRGBColorSpace : THREE.NoColorSpace;
    tex.needsUpdate = true;
    return tex;
  };

  const albedoMap = configure(albedoCanvas, true);
  const normalMap = configure(normalCanvas, false);
  const roughnessMap = configure(roughCanvas, false);
  const emissiveMaskMap = configure(emCanvas, false);

  return {
    albedoMap,
    normalMap,
    roughnessMap,
    emissiveMaskMap,
    dispose: () => {
      albedoMap.dispose();
      normalMap.dispose();
      roughnessMap.dispose();
      emissiveMaskMap.dispose();
    },
  };
}

/**
 * Generates true biological fiber-direction UV coordinates directly from rest-pose
 * vertex coordinates (OrganUI muscles.glb ships with ZERO UVs!).
 * U runs ACROSS muscle fibers; V runs ALONG muscle fibers.
 */
export function generateAnatomicalFiberUVs(
  geo: THREE.BufferGeometry,
  normName: string,
  parentId: MuscleId | 'headShell' | 'tendon' | 'deep',
): void {
  const pos = geo.attributes.position as THREE.BufferAttribute;
  const count = pos.count;
  const uvs = new Float32Array(count * 2);

  for (let i = 0; i < count; i++) {
    const x = pos.getX(i);
    const y = pos.getY(i);
    const z = pos.getZ(i);
    const ax = Math.abs(x);
    let u = 0;
    let v = 0;

    if (normName === 'pectoralis-major') {
      const dx = ax - 0.72;
      const dy = y - 1.84;
      const dz = z - 0.14;
      const dist = Math.sqrt(dx * dx + dy * dy + dz * dz);
      const angle = Math.atan2(dy, -dx);
      u = angle * 1.15;
      v = dist * 1.5;
    } else if (normName === 'deltoid') {
      const dx = ax - 0.85;
      const dy = y - 1.54;
      const dz = z + 0.15;
      const dist = Math.sqrt(dx * dx + dy * dy + dz * dz);
      const azimuth = Math.atan2(dz, dx * 0.65);
      u = azimuth * 0.85;
      v = dist * 1.9;
    } else if (normName === 'latissimus-dorsi') {
      const dx = ax - 0.68;
      const dy = y - 1.74;
      const dz = z + 0.14;
      const dist = Math.sqrt(dx * dx + dy * dy + dz * dz);
      const angle = Math.atan2(dy, -dx);
      u = angle * 1.35;
      v = dist * 1.1;
    } else if (normName === 'trapezius') {
      const dx = ax - 0.58;
      const dy = y - 2.02;
      const angle = Math.atan2(dy, -dx);
      const dist = Math.sqrt(dx * dx + dy * dy);
      u = angle * 1.15;
      v = dist * 1.4;
    } else if (normName === 'rectus-abdominis' || normName === 'pyramidalis') {
      u = ax * 2.2;
      v = y * 1.35;
    } else if (normName === 'external-oblique') {
      u = (y * 0.78 + z * 0.62) * 1.35;
      v = (z * 0.78 - y * 0.62) * 1.1;
    } else if (normName === 'serratus-anterior') {
      u = (y * 0.86 + z * 0.5) * 1.85;
      v = (z * 0.86 - y * 0.5) * 1.2;
    } else if (parentId === 'glutes') {
      const dx = ax - 0.56;
      const dy = y + 0.18;
      const angle = Math.atan2(dy, -dx);
      u = angle * 1.1;
      v = (ax + Math.abs(z)) * 1.4;
    } else if (parentId === 'biceps' || parentId === 'triceps' || parentId === 'forearms') {
      const armCenterX = THREE.MathUtils.lerp(0.68, 1.08, clamp((1.98 - y) / 1.9, 0, 1));
      const armCenterZ = THREE.MathUtils.lerp(-0.14, 0.04, clamp((1.98 - y) / 1.9, 0, 1));
      const angle = Math.atan2(z - armCenterZ, ax - armCenterX);
      u = (angle / (Math.PI * 2)) * 1.9;
      v = y * 1.6;
    } else if (parentId === 'quads' || parentId === 'hamstrings' || parentId === 'calves') {
      const legCenterX = 0.35;
      const legCenterZ = parentId === 'calves' ? -0.14 : -0.05;
      const angle = Math.atan2(z - legCenterZ, ax - legCenterX);
      const wrapScale = parentId === 'calves' ? 1.6 : 1.9;
      u = (angle / (Math.PI * 2)) * wrapScale;
      v = y * 1.35;
    } else if (parentId === 'neck') {
      u = (ax * 0.8 + z * 0.6) * 2.1;
      v = y * 1.8;
    } else {
      u = (ax + Math.abs(z) * 0.35) * 1.75;
      v = y * 1.3;
    }

    uvs[i * 2] = u;
    uvs[i * 2 + 1] = v;
  }

  geo.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
}

/**
 * Exact triangle-plane clipper that slices triangles straddling `evalDist(x,y,z) === 0`
 * by inserting welded interpolated seam vertices directly on the zero-contour!
 * Completely eliminates jagged sawtooth zigzag borders on clipped obliques and sub-muscle splits!
 */
export function clipGeometryByDistance(
  geo: THREE.BufferGeometry,
  evalDist: (x: number, y: number, z: number) => number,
  options?: { keepNeg?: boolean; keepPos?: boolean; seamDarken?: number },
): { negGeo: THREE.BufferGeometry | null; posGeo: THREE.BufferGeometry | null } {
  const keepNeg = options?.keepNeg ?? true;
  const keepPos = options?.keepPos ?? true;
  const seamDarken = options?.seamDarken ?? 0.84;

  const srcIdx = geo.index;
  if (!srcIdx) return { negGeo: geo.clone(), posGeo: null };

  const posAttr = geo.attributes.position as THREE.BufferAttribute;
  const normAttr = geo.attributes.normal as THREE.BufferAttribute | undefined;
  const uvAttr = geo.attributes.uv as THREE.BufferAttribute | undefined;
  const colAttr = geo.attributes.color as THREE.BufferAttribute | undefined;
  const sIdxAttr = geo.attributes.skinIndex as THREE.BufferAttribute | undefined;
  const sWAttr = geo.attributes.skinWeight as THREE.BufferAttribute | undefined;

  const vCount = posAttr.count;
  const dists = new Float32Array(vCount);
  for (let i = 0; i < vCount; i++) {
    dists[i] = evalDist(posAttr.getX(i), posAttr.getY(i), posAttr.getZ(i));
  }

  // Unpack attributes via getX/Y/Z/W so InterleavedBufferAttributes (used by muscles.glb)
  // are de-interleaved to exact `vCount * itemSize` lengths matching skinIndex/skinWeight 1-to-1!
  const copyAttr = (
    attr: THREE.BufferAttribute | THREE.InterleavedBufferAttribute,
    itemSize: number,
  ): number[] => {
    const out = new Array<number>(vCount * itemSize);
    for (let i = 0; i < vCount; i++) {
      const base = i * itemSize;
      out[base] = attr.getX(i);
      if (itemSize >= 2) out[base + 1] = attr.getY(i);
      if (itemSize >= 3) out[base + 2] = attr.getZ(i);
      if (itemSize >= 4) out[base + 3] = attr.getW(i);
    }
    return out;
  };

  const positions = copyAttr(posAttr, 3);
  const normals: number[] | null = normAttr ? copyAttr(normAttr, 3) : null;
  const uvs: number[] | null = uvAttr ? copyAttr(uvAttr, 2) : null;
  const colors: number[] | null = colAttr ? copyAttr(colAttr, 3) : null;
  const skinIndices: number[] | null = sIdxAttr ? copyAttr(sIdxAttr, 4) : null;
  const skinWeights: number[] | null = sWAttr ? copyAttr(sWAttr, 4) : null;

  const edgeCache = new Map<string, number>();

  const getSeamVertex = (a: number, b: number): number => {
    const key = a < b ? `${a}_${b}` : `${b}_${a}`;
    const existing = edgeCache.get(key);
    if (existing !== undefined) return existing;

    const da = dists[a];
    const db = dists[b];
    const denom = da - db;
    const t = Math.abs(denom) > 1e-7 ? clamp(da / denom, 0.002, 0.998) : 0.5;
    const it = 1 - t;

    const newIndex = positions.length / 3;
    positions.push(
      positions[a * 3] * it + positions[b * 3] * t,
      positions[a * 3 + 1] * it + positions[b * 3 + 1] * t,
      positions[a * 3 + 2] * it + positions[b * 3 + 2] * t,
    );

    if (normals) {
      const nx = normals[a * 3] * it + normals[b * 3] * t;
      const ny = normals[a * 3 + 1] * it + normals[b * 3 + 1] * t;
      const nz = normals[a * 3 + 2] * it + normals[b * 3 + 2] * t;
      const len = Math.hypot(nx, ny, nz) || 1;
      normals.push(nx / len, ny / len, nz / len);
    }

    if (uvs) {
      uvs.push(
        uvs[a * 2] * it + uvs[b * 2] * t,
        uvs[a * 2 + 1] * it + uvs[b * 2 + 1] * t,
      );
    }

    if (colors) {
      colors.push(
        (colors[a * 3] * it + colors[b * 3] * t) * seamDarken,
        (colors[a * 3 + 1] * it + colors[b * 3 + 1] * t) * seamDarken,
        (colors[a * 3 + 2] * it + colors[b * 3 + 2] * t) * seamDarken,
      );
    }

    if (skinIndices && skinWeights) {
      // Nearest endpoint preserves exact valid bone indices & normalized weights
      const src = t < 0.5 ? a : b;
      skinIndices.push(
        skinIndices[src * 4],
        skinIndices[src * 4 + 1],
        skinIndices[src * 4 + 2],
        skinIndices[src * 4 + 3],
      );
      skinWeights.push(
        skinWeights[src * 4],
        skinWeights[src * 4 + 1],
        skinWeights[src * 4 + 2],
        skinWeights[src * 4 + 3],
      );
    }

    edgeCache.set(key, newIndex);
    return newIndex;
  };

  const negTris: number[] = [];
  const posTris: number[] = [];
  const arr = srcIdx.array;

  for (let i = 0; i < arr.length; i += 3) {
    const i0 = arr[i];
    const i1 = arr[i + 1];
    const i2 = arr[i + 2];
    const d0 = dists[i0];
    const d1 = dists[i1];
    const d2 = dists[i2];
    const s0 = d0 >= 0;
    const s1 = d1 >= 0;
    const s2 = d2 >= 0;

    if (s0 === s1 && s1 === s2) {
      if (s0) {
        if (keepPos) posTris.push(i0, i1, i2);
      } else if (keepNeg) {
        negTris.push(i0, i1, i2);
      }
      continue;
    }

    // Rotate triangle indices so `v0` is the lone vertex on its side (preserving winding!)
    let v0: number, v1: number, v2: number, lonePos: boolean;
    if (s0 !== s1 && s0 !== s2) {
      v0 = i0; v1 = i1; v2 = i2; lonePos = s0;
    } else if (s1 !== s0 && s1 !== s2) {
      v0 = i1; v1 = i2; v2 = i0; lonePos = s1;
    } else {
      v0 = i2; v1 = i0; v2 = i1; lonePos = s2;
    }

    const p01 = getSeamVertex(v0, v1);
    const p02 = getSeamVertex(v0, v2);

    if (lonePos) {
      if (keepPos) posTris.push(v0, p01, p02);
      if (keepNeg) negTris.push(p01, v1, v2, p01, v2, p02);
    } else {
      if (keepNeg) negTris.push(v0, p01, p02);
      if (keepPos) posTris.push(p01, v1, v2, p01, v2, p02);
    }
  }

  const buildGeo = (tris: number[]): THREE.BufferGeometry | null => {
    if (tris.length === 0) return null;
    const out = new THREE.BufferGeometry();
    out.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
    if (normals) out.setAttribute('normal', new THREE.Float32BufferAttribute(normals, 3));
    if (uvs) out.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
    if (colors) out.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
    if (skinIndices) out.setAttribute('skinIndex', new THREE.Uint16BufferAttribute(skinIndices, 4));
    if (skinWeights) out.setAttribute('skinWeight', new THREE.Float32BufferAttribute(skinWeights, 4));
    out.setIndex(tris);
    return out;
  };

  return {
    negGeo: keepNeg ? buildGeo(negTris) : null,
    posGeo: keepPos ? buildGeo(posTris) : null,
  };
}

/**
 * Splits a single geometry cleanly into ordered anatomical sub-head geometries by running
 * exact smooth plane-clippers sequentially — guaranteeing razor-crisp boundaries with ZERO
 * sawtooth zigzag triangles between Upper/Mid/Lower Chest, Front/Side/Rear Delts, etc.!
 */
export function splitGeometryIntoSubHeads(
  baseGeo: THREE.BufferGeometry,
  splits: Array<{
    evalDist: (x: number, y: number, z: number) => number;
    negId: SubMuscleId;
  }>,
  finalPosId: SubMuscleId,
): Array<{ id: SubMuscleId; geo: THREE.BufferGeometry }> {
  const results: Array<{ id: SubMuscleId; geo: THREE.BufferGeometry }> = [];
  let remaining: THREE.BufferGeometry | null = baseGeo.clone();

  for (const step of splits) {
    if (!remaining) break;
    const { negGeo, posGeo } = clipGeometryByDistance(remaining, step.evalDist, {
      keepNeg: true,
      keepPos: true,
      seamDarken: 0.78,
    });
    remaining.dispose();
    if (negGeo) results.push({ id: step.negId, geo: negGeo });
    remaining = posGeo;
  }

  if (remaining) {
    results.push({ id: finalPosId, geo: remaining });
  }
  return results;
}

/**
 * Bakes smooth, clean crevice ambient occlusion into vertex colors (`COLOR_0`) to give
 * rich volumetric muscle separation without harsh speckling or muddy shadows.
 */
export function bakeAnatomicalCreviceAO(
  geo: THREE.BufferGeometry,
  normName: string,
  parentId: MuscleId | 'headShell' | 'tendon' | 'deep',
): void {
  const pos = geo.attributes.position as THREE.BufferAttribute;
  const norm = geo.attributes.normal as THREE.BufferAttribute;
  const count = pos.count;

  const sumX = new Float32Array(count);
  const sumY = new Float32Array(count);
  const sumZ = new Float32Array(count);
  const nbrCount = new Uint16Array(count);

  const idx = geo.index;
  if (idx) {
    const arr = idx.array;
    const addEdge = (u: number, v: number) => {
      sumX[u] += pos.getX(v);
      sumY[u] += pos.getY(v);
      sumZ[u] += pos.getZ(v);
      nbrCount[u]++;
      sumX[v] += pos.getX(u);
      sumY[v] += pos.getY(u);
      sumZ[v] += pos.getZ(u);
      nbrCount[v]++;
    };
    for (let i = 0; i < arr.length; i += 3) {
      addEdge(arr[i], arr[i + 1]);
      addEdge(arr[i + 1], arr[i + 2]);
      addEdge(arr[i + 2], arr[i]);
    }
  }

  let minY = Infinity;
  let maxY = -Infinity;
  for (let i = 0; i < count; i++) {
    const vy = pos.getY(i);
    if (vy < minY) minY = vy;
    if (vy > maxY) maxY = vy;
  }
  const spanY = Math.max(0.05, maxY - minY);

  const colors = new Float32Array(count * 3);

  for (let i = 0; i < count; i++) {
    const x = pos.getX(i);
    const y = pos.getY(i);
    const z = pos.getZ(i);
    const ax = Math.abs(x);

    let ao = 0.94;
    if (nbrCount[i] > 0) {
      const avgX = sumX[i] / nbrCount[i];
      const avgY = sumY[i] / nbrCount[i];
      const avgZ = sumZ[i] / nbrCount[i];
      const curv =
        (x - avgX) * norm.getX(i) +
        (y - avgY) * norm.getY(i) +
        (z - avgZ) * norm.getZ(i);
      ao = clamp(0.93 + curv * 14.0, 0.52, 1.05);
    }

    // Subtle origin/insertion tendon darkening on limb bellies
    if (
      parentId === 'biceps' ||
      parentId === 'triceps' ||
      parentId === 'quads' ||
      parentId === 'hamstrings' ||
      parentId === 'calves'
    ) {
      const tY = (y - minY) / spanY;
      const endShade = smoothstep(0.0, 0.14, tY) * smoothstep(1.0, 0.88, tY);
      ao *= 0.78 + endShade * 0.22;
    }

    // Crisp anatomical chest sternum separation & curved lower costal fan groove
    if (normName === 'pectoralis-major') {
      const sternum = smoothstep(0.015, 0.09, ax);
      ao *= 0.56 + sternum * 0.44;
      const lowerCurveY =
        1.54 - clamp(ax - 0.1, 0, 0.25) * 0.48 + clamp(ax - 0.35, 0, 0.32) * 0.72;
      const lowerEdge = smoothstep(lowerCurveY - 0.1, lowerCurveY + 0.08, y);
      ao *= 0.68 + lowerEdge * 0.32;
    }

    // Crisp sculpted 4-row six-pack: midline linea alba, outer semilunaris, and umbilical intersection at y=0.72
    if (normName === 'rectus-abdominis') {
      const linea = smoothstep(0.022, 0.08, ax);
      ao *= 0.42 + linea * 0.58;
      const outer = 1 - smoothstep(0.24, 0.31, ax) * 0.42;
      ao *= outer;
      const d1 = Math.exp(-Math.pow((y - 0.72) / 0.032, 2)); // Umbilical intersection (matches abs_upper/abs_lower split!)
      const d2 = Math.exp(-Math.pow((y - 0.98) / 0.034, 2));
      const d3 = Math.exp(-Math.pow((y - 1.24) / 0.034, 2));
      ao *= 1 - clamp((d1 + d2 + d3) * 0.5, 0, 0.54);
    }

    // Clean subtle lateral edge shadow on external oblique along the linea semilunaris
    if (normName === 'external-oblique') {
      const ridge = smoothstep(0.28, 0.39, ax);
      ao *= 0.74 + ridge * 0.26;
    }

    // Crisp scapular/midline definition across the trapezius diamond
    if (normName === 'trapezius') {
      const midline = smoothstep(0.015, 0.075, ax);
      ao *= 0.72 + midline * 0.28;
    }

    // Crisp intergluteal cleft & lower gluteal fold
    if (parentId === 'glutes') {
      const cleft = smoothstep(0.02, 0.095, ax);
      ao *= 0.58 + cleft * 0.42;
    }

    const c = clamp(ao, 0.34, 1.0);
    colors[i * 3] = c;
    colors[i * 3 + 1] = c;
    colors[i * 3 + 2] = c;
  }

  geo.setAttribute('color', new THREE.BufferAttribute(colors, 3));
}
