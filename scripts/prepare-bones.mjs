/**
 * Builds public/models/bones.glb: the trunk and limb bones of the OrganUI skeleton, moved into
 * the coordinate frame of public/models/muscles.glb and simplified for the web.
 *
 * Source: skeleton.glb from https://github.com/organui/skeleton-3d (BodyParts3D 3.0, CC BY-SA
 * 2.1 Japan; see public/models/ATTRIBUTION.md). Both OrganUI models come from the same
 * BodyParts3D source frame: each recentres it (centre in mm) and scales it (units per mm), with
 * axes (x, z, -y). Mapping skeleton units to muscle units is therefore a scale and a shift.
 *
 * The skull, hands and feet are left out: the figure shows a smooth head, hands and feet. So
 * are the shoulder blades, which the back muscles always cover.
 *
 * Usage (packages are not project dependencies):
 *   npm i --no-save @gltf-transform/core@4 @gltf-transform/functions@4 meshoptimizer
 *   node scripts/prepare-bones.mjs path/to/skeleton.glb public/models/bones.glb
 */
import { NodeIO } from '@gltf-transform/core';
import { prune, simplify, weld } from '@gltf-transform/functions';
import { MeshoptSimplifier } from 'meshoptimizer';

const [input, output] = process.argv.slice(2);
if (!input || !output) {
  console.error('usage: node scripts/prepare-bones.mjs <skeleton.glb> <bones.glb>');
  process.exit(1);
}

// From each repository's public/models/manifest.json ("transform")
const SKELETON = { centerMm: [-0.667999267578125, -109.74665069580078, 817.0244853496552], scale: 0.0025 };
const MUSCLES = { centerMm: [-0.6569976806640625, -97.01134777069092, 816.8721876144409], scale: 0.004 };
const k = MUSCLES.scale / SKELETON.scale;
const d = SKELETON.centerMm.map((c, i) => c - MUSCLES.centerMm[i]);
// Axes (x, z, -y) applied to the centre difference, in muscle units
const shift = [d[0] * MUSCLES.scale, d[2] * MUSCLES.scale, -d[1] * MUSCLES.scale];

const DROP = [
  /bone$/, // skull bones (frontal-bone, ...) but see KEEP below
  /maxilla|vomer|mandible|concha|hyoid|ethmoid|sphenoid/,
  /intervertebral-disc/,
  /scaphoid|lunate|triquetral|pisiform|trapez|capitate|hamate|metacarpal|finger|thumb/,
  /talus|calcaneus|navicular|cuboid|cuneiform|metatarsal|toe|sesamoid/,
  // Always under the back muscles: with the arm overhead it only shows as fragments in the armpit
  /scapula/,
];
const KEEP = [/hip-bone$/];
const keep = (name) => KEEP.some((r) => r.test(name)) || !DROP.some((r) => r.test(name));

const io = new NodeIO();
const doc = await io.read(input);
const root = doc.getRoot();

for (const node of root.listNodes()) {
  if (!keep(node.getName())) {
    node.dispose();
    continue;
  }
  const mesh = node.getMesh();
  for (const prim of mesh.listPrimitives()) {
    prim.setMaterial(null);
    const normal = prim.getAttribute('NORMAL');
    if (normal) {
      prim.setAttribute('NORMAL', null);
      normal.dispose();
    }
    const pos = prim.getAttribute('POSITION');
    const arr = pos.getArray().slice();
    for (let i = 0; i < arr.length; i += 3) {
      arr[i] = arr[i] * k + shift[0];
      arr[i + 1] = arr[i + 1] * k + shift[1];
      arr[i + 2] = arr[i + 2] * k + shift[2];
    }
    pos.setArray(arr);
  }
}
for (const mat of root.listMaterials()) mat.dispose();

await MeshoptSimplifier.ready;
await doc.transform(
  prune(),
  weld(),
  simplify({ simplifier: MeshoptSimplifier, ratio: 0.45, error: 0.0015 }),
  prune(),
);

const kept = root.listNodes().map((n) => n.getName());
await io.write(output, doc);
console.log(`kept ${kept.length} bones, scale ${k}, shift ${shift.map((v) => v.toFixed(5)).join(', ')}`);
