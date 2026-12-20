import * as THREE from 'three';

/**
 * Procedural "skin" shells for the hands and feet.
 *
 * muscles.glb has no bones or skin, so its hands and feet are only thin tendons and small
 * intrinsic muscles with nothing between them. This module samples those real surfaces
 * and grows a smooth, closed shell around them:
 *
 *  1. Triangles inside a region are sampled densely into seed voxels.
 *  2. An exact Euclidean distance transform gives tubes of radius r(x,y,z) around every seed.
 *  3. Each slice along a fill axis is split into connected components (fingers / toes stay
 *     separate, the palm or midfoot merges) and each component's convex hull is filled.
 *  4. The field is blurred and polygonised with surface nets, then Taubin-smoothed.
 *
 * All coordinates are in muscles.glb units.
 */

export interface ShellFill {
  /** Slice axis: 0 = x, 1 = y, 2 = z */
  axis: 0 | 1 | 2;
  /** 0..1 fill strength by coordinate along the axis (0 = no fill) */
  weight: (coord: number) => number;
  /** Outward (+) / inward (-) offset of the hull surface by coordinate along the axis */
  offset: (coord: number) => number;
  /** Only seeds passing this filter shape the hull */
  filter?: (x: number, y: number, z: number) => boolean;
  /** Seeds closer than this (GLB units) in a slice belong to the same component */
  linkRadius: number;
}

export interface ShellRegionOptions {
  min: THREE.Vector3;
  max: THREE.Vector3;
  voxel: number;
  /** Tube radius around sampled surfaces at a point (<= 0 means no tube there) */
  radius: (x: number, y: number, z: number) => number;
  fills: ShellFill[];
  /** Extra analytic solids (signed distance, negative inside) unioned into the shell */
  solids?: Array<(x: number, y: number, z: number) => number>;
  blurPasses?: number;
  smoothIterations?: number;
}

interface ShellGrid {
  nx: number;
  ny: number;
  nz: number;
  seeds: Uint8Array;
  min: THREE.Vector3;
}

/** Collects surface samples for one region, then builds its shell geometry. */
export class ShellRegion {
  readonly opts: ShellRegionOptions;
  private readonly nx: number;
  private readonly ny: number;
  private readonly nz: number;
  private readonly seeds: Uint8Array;
  private readonly tmpA = new THREE.Vector3();
  private readonly tmpB = new THREE.Vector3();
  private readonly tmpC = new THREE.Vector3();

  constructor(opts: ShellRegionOptions) {
    this.opts = opts;
    const size = new THREE.Vector3().subVectors(opts.max, opts.min);
    this.nx = Math.ceil(size.x / opts.voxel) + 1;
    this.ny = Math.ceil(size.y / opts.voxel) + 1;
    this.nz = Math.ceil(size.z / opts.voxel) + 1;
    this.seeds = new Uint8Array(this.nx * this.ny * this.nz);
  }

  private contains(x: number, y: number, z: number): boolean {
    const { min, max } = this.opts;
    return x >= min.x && x <= max.x && y >= min.y && y <= max.y && z >= min.z && z <= max.z;
  }

  private markSeed(x: number, y: number, z: number): void {
    const { min, voxel } = this.opts;
    const i = Math.round((x - min.x) / voxel);
    const j = Math.round((y - min.y) / voxel);
    const k = Math.round((z - min.z) / voxel);
    if (i < 1 || j < 1 || k < 1 || i >= this.nx - 1 || j >= this.ny - 1 || k >= this.nz - 1) return;
    this.seeds[i + this.nx * (j + this.ny * k)] = 1;
  }

  /** Densely samples every triangle of `geo` that touches this region. */
  addGeometry(geo: THREE.BufferGeometry): void {
    const pos = geo.attributes.position as THREE.BufferAttribute;
    const index = geo.index;
    const triCount = index ? index.count / 3 : pos.count / 3;
    const step = this.opts.voxel * 0.7;
    const a = this.tmpA;
    const b = this.tmpB;
    const c = this.tmpC;
    for (let t = 0; t < triCount; t++) {
      const ia = index ? index.getX(t * 3) : t * 3;
      const ib = index ? index.getX(t * 3 + 1) : t * 3 + 1;
      const ic = index ? index.getX(t * 3 + 2) : t * 3 + 2;
      a.fromBufferAttribute(pos, ia);
      b.fromBufferAttribute(pos, ib);
      c.fromBufferAttribute(pos, ic);
      if (!this.contains(a.x, a.y, a.z) && !this.contains(b.x, b.y, b.z) && !this.contains(c.x, c.y, c.z)) {
        continue;
      }
      const maxEdge = Math.max(a.distanceTo(b), b.distanceTo(c), c.distanceTo(a));
      const n = Math.max(1, Math.ceil(maxEdge / step));
      for (let i = 0; i <= n; i++) {
        for (let j = 0; j <= n - i; j++) {
          const u = i / n;
          const v = j / n;
          const w = 1 - u - v;
          const x = a.x * w + b.x * u + c.x * v;
          const y = a.y * w + b.y * u + c.y * v;
          const z = a.z * w + b.z * u + c.z * v;
          if (this.contains(x, y, z)) this.markSeed(x, y, z);
        }
      }
    }
  }

  /** Builds the closed, smoothed shell. Returns null when no surface was sampled. */
  build(): THREE.BufferGeometry | null {
    const grid = this.croppedGrid();
    if (!grid) return null;
    const { nx, ny, nz, seeds, min } = grid;
    const { voxel, radius, fills } = this.opts;
    const N = nx * ny * nz;
    const FAR = 0.06; // field floor (GLB units)

    // 1. Exact squared distance (in voxels²) to the nearest seed
    const dist2 = new Float32Array(N);
    let seedCount = 0;
    for (let i = 0; i < N; i++) {
      if (seeds[i]) {
        dist2[i] = 0;
        seedCount++;
      } else {
        dist2[i] = 1e10;
      }
    }
    if (seedCount === 0) return null;
    edt3d(dist2, nx, ny, nz);

    // 2. Tube field: positive inside
    const field = new Float32Array(N);
    for (let k = 0; k < nz; k++) {
      const z = min.z + k * voxel;
      for (let j = 0; j < ny; j++) {
        const y = min.y + j * voxel;
        for (let i = 0; i < nx; i++) {
          const x = min.x + i * voxel;
          const idx = i + nx * (j + ny * k);
          const r = radius(x, y, z);
          const d = Math.sqrt(dist2[idx]) * voxel;
          field[idx] = r > 0 ? Math.max(-FAR, r - d) : -FAR;
        }
      }
    }

    // 3. Per-slice connected-component convex hull fills
    for (const fill of fills) this.applyFill(grid, field, fill, FAR);
    if (this.opts.solids?.length) this.applySolids(grid, field, this.opts.solids, FAR);

    // 4. Close the grid border so the surface is watertight, then blur
    const blurPasses = this.opts.blurPasses ?? 2;
    for (let p = 0; p < blurPasses; p++) blur121(field, nx, ny, nz);
    forceBorder(field, nx, ny, nz, -FAR);

    // 5. Surface nets
    const geo = surfaceNets(field, nx, ny, nz, min, voxel);
    if (!geo) return null;
    taubinSmooth(geo, this.opts.smoothIterations ?? 6);
    geo.computeVertexNormals();
    return geo;
  }

  /** Crops the sampling grid to the seeds plus a margin, so only occupied space is processed. */
  private croppedGrid(): ShellGrid | null {
    const { nx, ny, nz, seeds } = this;
    const { min, voxel } = this.opts;
    let i0 = nx, j0 = ny, k0 = nz, i1 = -1, j1 = -1, k1 = -1;
    for (let k = 0; k < nz; k++) {
      for (let j = 0; j < ny; j++) {
        const row = nx * (j + ny * k);
        for (let i = 0; i < nx; i++) {
          if (!seeds[row + i]) continue;
          if (i < i0) i0 = i;
          if (i > i1) i1 = i;
          if (j < j0) j0 = j;
          if (j > j1) j1 = j;
          if (k < k0) k0 = k;
          if (k > k1) k1 = k;
        }
      }
    }
    if (i1 < 0) return null;
    // Room for tubes, hull offsets, analytic solids & blur around the samples
    const pad = Math.ceil(0.07 / voxel) + 3;
    i0 = Math.max(0, i0 - pad);
    j0 = Math.max(0, j0 - pad);
    k0 = Math.max(0, k0 - pad);
    i1 = Math.min(nx - 1, i1 + pad);
    j1 = Math.min(ny - 1, j1 + pad);
    k1 = Math.min(nz - 1, k1 + pad);
    const cx = i1 - i0 + 1;
    const cy = j1 - j0 + 1;
    const cz = k1 - k0 + 1;
    const cropped = new Uint8Array(cx * cy * cz);
    for (let k = 0; k < cz; k++) {
      for (let j = 0; j < cy; j++) {
        const src = i0 + nx * (j + j0 + ny * (k + k0));
        cropped.set(seeds.subarray(src, src + cx), cx * (j + cy * k));
      }
    }
    return {
      nx: cx,
      ny: cy,
      nz: cz,
      seeds: cropped,
      min: new THREE.Vector3(min.x + i0 * voxel, min.y + j0 * voxel, min.z + k0 * voxel),
    };
  }

  private applySolids(
    grid: ShellGrid,
    field: Float32Array,
    solids: Array<(x: number, y: number, z: number) => number>,
    FAR: number,
  ): void {
    const { nx, ny, nz, min } = grid;
    const { voxel } = this.opts;
    for (let k = 0; k < nz; k++) {
      const z = min.z + k * voxel;
      for (let j = 0; j < ny; j++) {
        const y = min.y + j * voxel;
        for (let i = 0; i < nx; i++) {
          const x = min.x + i * voxel;
          const idx = i + nx * (j + ny * k);
          for (const sdf of solids) {
            const v = Math.max(-FAR, -sdf(x, y, z));
            if (v > field[idx]) field[idx] = v;
          }
        }
      }
    }
  }

  private applyFill(grid: ShellGrid, field: Float32Array, fill: ShellFill, FAR: number): void {
    const { nx, ny, nz, seeds, min } = grid;
    const { voxel } = this.opts;
    const dims = [nx, ny, nz];
    const A = fill.axis;
    const B = A === 0 ? 1 : 0;
    const C = A === 2 ? 1 : 2;
    const nb = dims[B];
    const nc = dims[C];
    const strideOf = (axis: number) => (axis === 0 ? 1 : axis === 1 ? nx : nx * ny);
    const sA = strideOf(A);
    const sB = strideOf(B);
    const sC = strideOf(C);
    const minArr = [min.x, min.y, min.z];

    const occ = new Float32Array(nb * nc);
    const label = new Int32Array(nb * nc);
    const linkCells = fill.linkRadius / voxel;
    const link2 = linkCells * linkCells;
    const coordTmp = [0, 0, 0];

    for (let s = 1; s < dims[A] - 1; s++) {
      const coord = minArr[A] + s * voxel;
      const w = THREE.MathUtils.clamp(fill.weight(coord), 0, 1);
      if (w <= 0) continue;
      const offset = THREE.MathUtils.lerp(-FAR, fill.offset(coord), w);

      // Seeds in this slice
      const pts: number[] = [];
      occ.fill(1e10);
      for (let c = 0; c < nc; c++) {
        for (let b = 0; b < nb; b++) {
          const idx = s * sA + b * sB + c * sC;
          if (!seeds[idx]) continue;
          if (fill.filter) {
            coordTmp[A] = coord;
            coordTmp[B] = minArr[B] + b * voxel;
            coordTmp[C] = minArr[C] + c * voxel;
            if (!fill.filter(coordTmp[0], coordTmp[1], coordTmp[2])) continue;
          }
          pts.push(b, c);
          occ[b + nb * c] = 0;
        }
      }
      if (pts.length < 6) continue;

      // Connected components of seeds dilated by linkRadius
      edt2d(occ, nb, nc);
      label.fill(-1);
      const comps: number[][] = [];
      const queue: number[] = [];
      for (let p = 0; p < pts.length; p += 2) {
        const start = pts[p] + nb * pts[p + 1];
        if (label[start] >= 0) continue;
        const id = comps.length;
        comps.push([]);
        label[start] = id;
        queue.length = 0;
        queue.push(start);
        while (queue.length) {
          const cell = queue.pop()!;
          const cb = cell % nb;
          const cc = (cell - cb) / nb;
          for (let dc = -1; dc <= 1; dc++) {
            for (let db = -1; db <= 1; db++) {
              const b2 = cb + db;
              const c2 = cc + dc;
              if (b2 < 0 || c2 < 0 || b2 >= nb || c2 >= nc) continue;
              const n2 = b2 + nb * c2;
              if (label[n2] >= 0 || occ[n2] > link2) continue;
              label[n2] = id;
              queue.push(n2);
            }
          }
        }
      }
      for (let p = 0; p < pts.length; p += 2) {
        const id = label[pts[p] + nb * pts[p + 1]];
        comps[id].push(pts[p], pts[p + 1]);
      }

      // Fill each component's convex hull with a signed distance
      const margin = Math.ceil((Math.max(0, offset) + 2 * voxel) / voxel) + 1;
      for (const comp of comps) {
        if (comp.length < 6) continue;
        const hull = convexHull(comp);
        if (hull.length < 6) continue;
        let bMin = Infinity, bMax = -Infinity, cMin = Infinity, cMax = -Infinity;
        for (let h = 0; h < hull.length; h += 2) {
          bMin = Math.min(bMin, hull[h]);
          bMax = Math.max(bMax, hull[h]);
          cMin = Math.min(cMin, hull[h + 1]);
          cMax = Math.max(cMax, hull[h + 1]);
        }
        // Edge normals (inward) for the CCW hull
        const edges: number[] = [];
        for (let h = 0; h < hull.length; h += 2) {
          const x0 = hull[h], y0 = hull[h + 1];
          const x1 = hull[(h + 2) % hull.length], y1 = hull[(h + 3) % hull.length];
          const ex = x1 - x0, ey = y1 - y0;
          const len = Math.hypot(ex, ey) || 1;
          edges.push(x0, y0, -ey / len, ex / len);
        }
        const b0 = Math.max(0, bMin - margin), b1 = Math.min(nb - 1, bMax + margin);
        const c0 = Math.max(0, cMin - margin), c1 = Math.min(nc - 1, cMax + margin);
        for (let c = c0; c <= c1; c++) {
          for (let b = b0; b <= b1; b++) {
            let sd = Infinity;
            for (let e = 0; e < edges.length; e += 4) {
              const d = (b - edges[e]) * edges[e + 2] + (c - edges[e + 1]) * edges[e + 3];
              if (d < sd) sd = d;
            }
            const val = sd * voxel + offset;
            if (val <= -FAR) continue;
            const idx = s * sA + b * sB + c * sC;
            if (val > field[idx]) field[idx] = val;
          }
        }
      }
    }
  }
}

/** Andrew's monotone chain on flat [x0,y0,x1,y1,...] integer points; returns CCW hull. */
function convexHull(flat: number[]): number[] {
  const n = flat.length / 2;
  const order = Array.from({ length: n }, (_, i) => i);
  order.sort((p, q) => flat[p * 2] - flat[q * 2] || flat[p * 2 + 1] - flat[q * 2 + 1]);
  const cross = (o: number, a: number, b: number) =>
    (flat[a * 2] - flat[o * 2]) * (flat[b * 2 + 1] - flat[o * 2 + 1]) -
    (flat[a * 2 + 1] - flat[o * 2 + 1]) * (flat[b * 2] - flat[o * 2]);
  const lower: number[] = [];
  for (const p of order) {
    while (lower.length >= 2 && cross(lower[lower.length - 2], lower[lower.length - 1], p) <= 0) lower.pop();
    lower.push(p);
  }
  const upper: number[] = [];
  for (let i = order.length - 1; i >= 0; i--) {
    const p = order[i];
    while (upper.length >= 2 && cross(upper[upper.length - 2], upper[upper.length - 1], p) <= 0) upper.pop();
    upper.push(p);
  }
  upper.pop();
  lower.pop();
  const out: number[] = [];
  for (const p of lower.concat(upper)) out.push(flat[p * 2], flat[p * 2 + 1]);
  return out;
}

/** Felzenszwalb–Huttenlocher 1D squared distance transform (in place over a strided line). */
function edt1d(
  data: Float32Array,
  offset: number,
  stride: number,
  n: number,
  f: Float32Array,
  v: Int32Array,
  zz: Float32Array,
): void {
  for (let i = 0; i < n; i++) f[i] = data[offset + i * stride];
  let k = 0;
  v[0] = 0;
  zz[0] = -Infinity;
  zz[1] = Infinity;
  for (let q = 1; q < n; q++) {
    let s = (f[q] + q * q - (f[v[k]] + v[k] * v[k])) / (2 * q - 2 * v[k]);
    while (s <= zz[k]) {
      k--;
      s = (f[q] + q * q - (f[v[k]] + v[k] * v[k])) / (2 * q - 2 * v[k]);
    }
    k++;
    v[k] = q;
    zz[k] = s;
    zz[k + 1] = Infinity;
  }
  k = 0;
  for (let q = 0; q < n; q++) {
    while (zz[k + 1] < q) k++;
    const d = q - v[k];
    data[offset + q * stride] = d * d + f[v[k]];
  }
}

function edt3d(data: Float32Array, nx: number, ny: number, nz: number): void {
  const m = Math.max(nx, ny, nz);
  const f = new Float32Array(m);
  const v = new Int32Array(m);
  const zz = new Float32Array(m + 1);
  for (let k = 0; k < nz; k++) for (let j = 0; j < ny; j++) edt1d(data, nx * (j + ny * k), 1, nx, f, v, zz);
  for (let k = 0; k < nz; k++) for (let i = 0; i < nx; i++) edt1d(data, i + nx * ny * k, nx, ny, f, v, zz);
  for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) edt1d(data, i + nx * j, nx * ny, nz, f, v, zz);
}

function edt2d(data: Float32Array, nb: number, nc: number): void {
  const m = Math.max(nb, nc);
  const f = new Float32Array(m);
  const v = new Int32Array(m);
  const zz = new Float32Array(m + 1);
  for (let c = 0; c < nc; c++) edt1d(data, nb * c, 1, nb, f, v, zz);
  for (let b = 0; b < nb; b++) edt1d(data, b, nb, nc, f, v, zz);
}

/** Separable [1,2,1]/4 blur along all three axes. */
function blur121(data: Float32Array, nx: number, ny: number, nz: number): void {
  const line = new Float32Array(Math.max(nx, ny, nz));
  const pass = (offset: number, stride: number, n: number) => {
    for (let i = 0; i < n; i++) line[i] = data[offset + i * stride];
    for (let i = 0; i < n; i++) {
      const a = line[i > 0 ? i - 1 : i];
      const c = line[i < n - 1 ? i + 1 : i];
      data[offset + i * stride] = (a + 2 * line[i] + c) * 0.25;
    }
  };
  for (let k = 0; k < nz; k++) for (let j = 0; j < ny; j++) pass(nx * (j + ny * k), 1, nx);
  for (let k = 0; k < nz; k++) for (let i = 0; i < nx; i++) pass(i + nx * ny * k, nx, ny);
  for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) pass(i + nx * j, nx * ny, nz);
}

function forceBorder(data: Float32Array, nx: number, ny: number, nz: number, value: number): void {
  for (let k = 0; k < nz; k++) {
    for (let j = 0; j < ny; j++) {
      for (let i = 0; i < nx; i++) {
        if (i === 0 || j === 0 || k === 0 || i === nx - 1 || j === ny - 1 || k === nz - 1) {
          data[i + nx * (j + ny * k)] = value;
        }
      }
    }
  }
}

const CUBE_CORNERS = [
  [0, 0, 0], [1, 0, 0], [0, 1, 0], [1, 1, 0],
  [0, 0, 1], [1, 0, 1], [0, 1, 1], [1, 1, 1],
];
const CUBE_EDGES = [
  [0, 1], [2, 3], [4, 5], [6, 7],
  [0, 2], [1, 3], [4, 6], [5, 7],
  [0, 4], [1, 5], [2, 6], [3, 7],
];

/** Naive surface nets over a scalar field (positive = inside), iso = 0. */
function surfaceNets(
  field: Float32Array,
  nx: number,
  ny: number,
  nz: number,
  min: THREE.Vector3,
  voxel: number,
): THREE.BufferGeometry | null {
  const cx = nx - 1;
  const cy = ny - 1;
  const cz = nz - 1;
  const cellVert = new Int32Array(cx * cy * cz).fill(-1);
  const positions: number[] = [];
  const corner = new Float32Array(8);

  for (let k = 0; k < cz; k++) {
    for (let j = 0; j < cy; j++) {
      for (let i = 0; i < cx; i++) {
        let mask = 0;
        for (let c = 0; c < 8; c++) {
          const [di, dj, dk] = CUBE_CORNERS[c];
          const val = field[i + di + nx * (j + dj + ny * (k + dk))];
          corner[c] = val;
          if (val > 0) mask |= 1 << c;
        }
        if (mask === 0 || mask === 255) continue;
        let sx = 0, sy = 0, sz = 0, cnt = 0;
        for (const [a, b] of CUBE_EDGES) {
          const va = corner[a];
          const vb = corner[b];
          if (va > 0 === vb > 0) continue;
          const t = va / (va - vb);
          const [ai, aj, ak] = CUBE_CORNERS[a];
          const [bi, bj, bk] = CUBE_CORNERS[b];
          sx += ai + (bi - ai) * t;
          sy += aj + (bj - aj) * t;
          sz += ak + (bk - ak) * t;
          cnt++;
        }
        cellVert[i + cx * (j + cy * k)] = positions.length / 3;
        positions.push(
          min.x + (i + sx / cnt) * voxel,
          min.y + (j + sy / cnt) * voxel,
          min.z + (k + sz / cnt) * voxel,
        );
      }
    }
  }
  if (positions.length === 0) return null;

  const indices: number[] = [];
  const cell = (i: number, j: number, k: number) => cellVert[i + cx * (j + cy * k)];
  const quad = (a: number, b: number, c: number, d: number, flip: boolean) => {
    if (a < 0 || b < 0 || c < 0 || d < 0) return;
    if (flip) indices.push(a, c, b, a, d, c);
    else indices.push(a, b, c, a, c, d);
  };

  for (let k = 1; k < cz; k++) {
    for (let j = 1; j < cy; j++) {
      for (let i = 0; i < cx; i++) {
        const v0 = field[i + nx * (j + ny * k)] > 0;
        const v1 = field[i + 1 + nx * (j + ny * k)] > 0;
        if (v0 === v1) continue;
        quad(cell(i, j - 1, k - 1), cell(i, j, k - 1), cell(i, j, k), cell(i, j - 1, k), !v0);
      }
    }
  }
  for (let k = 1; k < cz; k++) {
    for (let j = 0; j < cy; j++) {
      for (let i = 1; i < cx; i++) {
        const v0 = field[i + nx * (j + ny * k)] > 0;
        const v1 = field[i + nx * (j + 1 + ny * k)] > 0;
        if (v0 === v1) continue;
        quad(cell(i - 1, j, k - 1), cell(i - 1, j, k), cell(i, j, k), cell(i, j, k - 1), !v0);
      }
    }
  }
  for (let k = 0; k < cz; k++) {
    for (let j = 1; j < cy; j++) {
      for (let i = 1; i < cx; i++) {
        const v0 = field[i + nx * (j + ny * k)] > 0;
        const v1 = field[i + nx * (j + ny * (k + 1))] > 0;
        if (v0 === v1) continue;
        quad(cell(i - 1, j - 1, k), cell(i, j - 1, k), cell(i, j, k), cell(i - 1, j, k), !v0);
      }
    }
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setIndex(indices);
  return geo;
}

/** Taubin λ|μ smoothing: removes voxel stair-stepping without shrinking the shell. */
function taubinSmooth(geo: THREE.BufferGeometry, iterations: number): void {
  const pos = geo.attributes.position as THREE.BufferAttribute;
  const idx = geo.index!;
  const n = pos.count;
  const neighbors: Set<number>[] = Array.from({ length: n }, () => new Set<number>());
  for (let t = 0; t < idx.count; t += 3) {
    const a = idx.getX(t), b = idx.getX(t + 1), c = idx.getX(t + 2);
    neighbors[a].add(b).add(c);
    neighbors[b].add(a).add(c);
    neighbors[c].add(a).add(b);
  }
  const adj = neighbors.map((s) => Array.from(s));
  const arr = pos.array as Float32Array;
  const tmp = new Float32Array(arr.length);
  const step = (factor: number) => {
    for (let i = 0; i < n; i++) {
      const nb = adj[i];
      if (nb.length === 0) {
        tmp[i * 3] = arr[i * 3];
        tmp[i * 3 + 1] = arr[i * 3 + 1];
        tmp[i * 3 + 2] = arr[i * 3 + 2];
        continue;
      }
      let sx = 0, sy = 0, sz = 0;
      for (const j of nb) {
        sx += arr[j * 3];
        sy += arr[j * 3 + 1];
        sz += arr[j * 3 + 2];
      }
      const inv = 1 / nb.length;
      tmp[i * 3] = arr[i * 3] + factor * (sx * inv - arr[i * 3]);
      tmp[i * 3 + 1] = arr[i * 3 + 1] + factor * (sy * inv - arr[i * 3 + 1]);
      tmp[i * 3 + 2] = arr[i * 3 + 2] + factor * (sz * inv - arr[i * 3 + 2]);
    }
    arr.set(tmp);
  };
  for (let it = 0; it < iterations; it++) {
    step(0.5);
    step(-0.53);
  }
  pos.needsUpdate = true;
}

/** Approximate signed distance to an axis-aligned ellipsoid (negative inside). */
export function ellipsoidSdf(
  cx: number,
  cy: number,
  cz: number,
  rx: number,
  ry: number,
  rz: number,
): (x: number, y: number, z: number) => number {
  const rMin = Math.min(rx, ry, rz);
  return (x, y, z) => {
    const dx = (x - cx) / rx;
    const dy = (y - cy) / ry;
    const dz = (z - cz) / rz;
    return (Math.sqrt(dx * dx + dy * dy + dz * dz) - 1) * rMin;
  };
}

/** Signed distance to a capsule whose radius tapers linearly from a (ra) to b (rb). */
export function taperedCapsuleSdf(
  a: [number, number, number],
  b: [number, number, number],
  ra: number,
  rb: number,
): (x: number, y: number, z: number) => number {
  const abx = b[0] - a[0];
  const aby = b[1] - a[1];
  const abz = b[2] - a[2];
  const len2 = abx * abx + aby * aby + abz * abz;
  return (x, y, z) => {
    const px = x - a[0];
    const py = y - a[1];
    const pz = z - a[2];
    const t = Math.min(1, Math.max(0, (px * abx + py * aby + pz * abz) / len2));
    const dx = px - abx * t;
    const dy = py - aby * t;
    const dz = pz - abz * t;
    return Math.sqrt(dx * dx + dy * dy + dz * dz) - (ra + (rb - ra) * t);
  };
}
