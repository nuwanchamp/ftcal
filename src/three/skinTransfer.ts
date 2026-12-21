import * as THREE from 'three';

interface Cell {
  x: number;
  y: number;
  z: number;
  n: number;
  w: Float32Array;
}

const OFFSET = 512;
const keyOf = (i: number, j: number, k: number) =>
  ((i + OFFSET) * 1024 + (j + OFFSET)) * 1024 + (k + OFFSET);

/**
 * Skin weights sampled from already-skinned meshes, so procedural filler surfaces (the body
 * core under the muscles) bend exactly like the muscles around them.
 *
 * Source vertices are binned into cells holding their mean position and mean bone weights;
 * a target vertex blends nearby cells by distance, then weights are smoothed over the
 * target mesh so neighbouring vertices never tear apart.
 */
export class SkinWeightField {
  private readonly cells = new Map<number, Cell>();
  private readonly boneCount: number;
  private readonly cell: number;

  constructor(boneCount: number, cell: number) {
    this.boneCount = boneCount;
    this.cell = cell;
  }

  /** Adds every vertex of a geometry that already has skinIndex / skinWeight attributes. */
  addGeometry(geo: THREE.BufferGeometry, filter?: (x: number, y: number, z: number) => boolean) {
    const pos = geo.attributes.position as THREE.BufferAttribute;
    const si = geo.attributes.skinIndex as THREE.BufferAttribute | undefined;
    const sw = geo.attributes.skinWeight as THREE.BufferAttribute | undefined;
    if (!si || !sw) return;
    for (let v = 0; v < pos.count; v++) {
      const x = pos.getX(v);
      const y = pos.getY(v);
      const z = pos.getZ(v);
      if (filter && !filter(x, y, z)) continue;
      const key = keyOf(
        Math.floor(x / this.cell),
        Math.floor(y / this.cell),
        Math.floor(z / this.cell),
      );
      let c = this.cells.get(key);
      if (!c) {
        c = { x: 0, y: 0, z: 0, n: 0, w: new Float32Array(this.boneCount) };
        this.cells.set(key, c);
      }
      c.x += x;
      c.y += y;
      c.z += z;
      c.n++;
      for (let k = 0; k < 4; k++) {
        const wk = sw.getComponent(v, k);
        if (wk > 0) c.w[si.getComponent(v, k)] += wk;
      }
    }
  }

  /**
   * Writes skinIndex / skinWeight (4 influences) onto `geo`, sampled from the field and then
   * smoothed `smoothIterations` times over the mesh's edges.
   */
  transfer(geo: THREE.BufferGeometry, smoothIterations = 8): void {
    const B = this.boneCount;
    const pos = geo.attributes.position as THREE.BufferAttribute;
    const count = pos.count;
    let dense = new Float32Array(count * B);
    const cell = this.cell;
    const sigma2 = 2 * cell * cell;

    for (let v = 0; v < count; v++) {
      const x = pos.getX(v);
      const y = pos.getY(v);
      const z = pos.getZ(v);
      const ci = Math.floor(x / cell);
      const cj = Math.floor(y / cell);
      const ck = Math.floor(z / cell);
      const out = dense.subarray(v * B, v * B + B);
      // Widen the search until some source cells are found
      for (let ring = 1; ring <= 6; ring++) {
        let total = 0;
        for (let dk = -ring; dk <= ring; dk++) {
          for (let dj = -ring; dj <= ring; dj++) {
            for (let di = -ring; di <= ring; di++) {
              const c = this.cells.get(keyOf(ci + di, cj + dj, ck + dk));
              if (!c) continue;
              const dx = c.x / c.n - x;
              const dy = c.y / c.n - y;
              const dz = c.z / c.n - z;
              const g = Math.exp(-(dx * dx + dy * dy + dz * dz) / (sigma2 * ring * ring));
              if (g < 1e-6) continue;
              const s = g / c.n;
              for (let b = 0; b < B; b++) if (c.w[b]) out[b] += c.w[b] * s;
              total += g;
            }
          }
        }
        if (total > 1e-4) break;
        out.fill(0);
      }
      normalize(out);
    }

    if (smoothIterations > 0 && geo.index) dense = smoothDense(dense, B, geo.index, count, smoothIterations);
    writeTop4(geo, dense, B, count);
  }
}

/**
 * Smooths a mesh's existing skin weights over its edges, so bone influences blend across the
 * surface instead of switching between neighbouring vertices.
 */
export function smoothSkinWeights(geo: THREE.BufferGeometry, boneCount: number, iterations: number): void {
  const si = geo.attributes.skinIndex as THREE.BufferAttribute;
  const sw = geo.attributes.skinWeight as THREE.BufferAttribute;
  if (!si || !sw || !geo.index) return;
  const count = si.count;
  // Work on the bones this mesh uses only
  const compact = new Int32Array(boneCount).fill(-1);
  const used: number[] = [];
  for (let v = 0; v < count; v++) {
    for (let k = 0; k < 4; k++) {
      const b = si.getComponent(v, k);
      if (sw.getComponent(v, k) > 0 && compact[b] < 0) {
        compact[b] = used.length;
        used.push(b);
      }
    }
  }
  const B = used.length;
  let dense = new Float32Array(count * B);
  for (let v = 0; v < count; v++) {
    for (let k = 0; k < 4; k++) {
      const w = sw.getComponent(v, k);
      if (w > 0) dense[v * B + compact[si.getComponent(v, k)]] += w;
    }
  }
  dense = smoothDense(dense, B, geo.index, count, iterations);
  writeTop4(geo, dense, B, count, used);
}

/** Laplacian smoothing of dense per-vertex weight vectors over the mesh edges */
function smoothDense(
  dense: Float32Array<ArrayBuffer>,
  B: number,
  index: THREE.BufferAttribute,
  count: number,
  iterations: number,
): Float32Array<ArrayBuffer> {
  const { offsets, neighbors } = adjacency(index, count);
  let next = new Float32Array(count * B);
  for (let it = 0; it < iterations; it++) {
    for (let v = 0; v < count; v++) {
      const n0 = offsets[v];
      const n1 = offsets[v + 1];
      const base = v * B;
      if (n1 === n0) {
        for (let b = 0; b < B; b++) next[base + b] = dense[base + b];
        continue;
      }
      const inv = 0.5 / (n1 - n0);
      for (let b = 0; b < B; b++) next[base + b] = dense[base + b] * 0.5;
      for (let e = n0; e < n1; e++) {
        const nb = neighbors[e] * B;
        for (let b = 0; b < B; b++) next[base + b] += dense[nb + b] * inv;
      }
    }
    const tmp = dense;
    dense = next;
    next = tmp;
  }
  return dense;
}

/** Writes the 4 strongest influences of dense weight vectors as skinIndex / skinWeight */
function writeTop4(
  geo: THREE.BufferGeometry,
  dense: Float32Array<ArrayBuffer>,
  B: number,
  count: number,
  boneOf?: number[],
): void {
  const skinIndex = new Uint16Array(count * 4);
  const skinWeight = new Float32Array(count * 4);
  for (let v = 0; v < count; v++) {
    const base = v * B;
    const top = [-1, -1, -1, -1];
    for (let b = 0; b < B; b++) {
      const w = dense[base + b];
      if (w <= 0) continue;
      for (let t = 0; t < 4; t++) {
        if (top[t] < 0 || w > dense[base + top[t]]) {
          for (let u = 3; u > t; u--) top[u] = top[u - 1];
          top[t] = b;
          break;
        }
      }
    }
    let sum = 0;
    for (let t = 0; t < 4; t++) if (top[t] >= 0) sum += dense[base + top[t]];
    for (let t = 0; t < 4; t++) {
      skinIndex[v * 4 + t] = top[t] >= 0 ? (boneOf ? boneOf[top[t]] : top[t]) : 0;
      skinWeight[v * 4 + t] = top[t] >= 0 && sum > 0 ? dense[base + top[t]] / sum : 0;
    }
    if (sum <= 0) skinWeight[v * 4] = 1;
  }
  geo.setAttribute('skinIndex', new THREE.Uint16BufferAttribute(skinIndex, 4));
  geo.setAttribute('skinWeight', new THREE.Float32BufferAttribute(skinWeight, 4));
}

function normalize(w: Float32Array) {
  let s = 0;
  for (let b = 0; b < w.length; b++) s += w[b];
  if (s > 0) for (let b = 0; b < w.length; b++) w[b] /= s;
}

/**
 * Vertex adjacency (CSR) from a triangle index. On a closed mesh every edge is used once in
 * each direction, so following each triangle's directed edges lists every neighbour once.
 */
function adjacency(index: THREE.BufferAttribute, count: number) {
  const deg = new Uint32Array(count + 1);
  const n = index.count;
  for (let t = 0; t < n; t += 3) {
    deg[index.getX(t)]++;
    deg[index.getX(t + 1)]++;
    deg[index.getX(t + 2)]++;
  }
  const offsets = new Uint32Array(count + 1);
  for (let v = 0; v < count; v++) offsets[v + 1] = offsets[v] + deg[v];
  const fillPos = offsets.slice(0, count);
  const neighbors = new Uint32Array(offsets[count]);
  for (let t = 0; t < n; t += 3) {
    const a = index.getX(t);
    const b = index.getX(t + 1);
    const c = index.getX(t + 2);
    neighbors[fillPos[a]++] = b;
    neighbors[fillPos[b]++] = c;
    neighbors[fillPos[c]++] = a;
  }
  return { offsets, neighbors };
}
