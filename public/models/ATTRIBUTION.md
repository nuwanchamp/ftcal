# Anatomy model attribution

BodyParts3D, © The Database Center for Life Science licensed under CC Attribution-Share Alike 2.1 Japan.

Both models in this folder are adaptations of BodyParts3D release 3.0 and are shared under the same license, [CC BY-SA 2.1 Japan](https://creativecommons.org/licenses/by-sa/2.1/jp/deed.en). That license applies to the models and to images made from them; it is separate from the license of the application code.

- Original dataset: [BodyParts3D](https://dbarchive.biosciencedbc.jp/en/bodyparts3d/download.html), release 3.0 (20110915).
- Original work: Mitsuhashi et al., "BodyParts3D: 3D structure database for anatomical concepts", Nucleic Acids Research 37 (2009), D782–D785. [DOI](https://doi.org/10.1093/nar/gkn613).

## muscles.glb

Unchanged copy of `public/models/muscles.glb` from [organui/muscles-3d](https://github.com/organui/muscles-3d) (commit `1c746c3`). OrganUI selected the muscle and tendon meshes from the BodyParts3D STL copy in [Kevin-Mattheus-Moerman/BodyParts3D](https://github.com/Kevin-Mattheus-Moerman/BodyParts3D), combined and simplified them, recentred and rescaled them, and converted them to GLB; their `ATTRIBUTION.md` lists the changes.

## bones.glb

Built by `scripts/prepare-bones.mjs` from `public/models/skeleton.glb` in [organui/skeleton-3d](https://github.com/organui/skeleton-3d) (commit `120fc17`), which OrganUI prepared from the same BodyParts3D source.

Changes made here: kept the spine, rib cage, sternum, clavicles, hip bones and long limb bones (86 meshes) and left out the skull, intervertebral discs, shoulder blades and the bones of the hands and feet; moved the bones into the coordinate frame of `muscles.glb` (uniform scale and shift); simplified the geometry with meshoptimizer.

## Changes made at runtime

The app reshapes both models when it loads them. It thickens the muscle bellies, cuts the forearm and lower-leg tendons at the wrist and ankle, trims the ends of some bones, offsets a few bones along their normals, and replaces the head, hands and feet with smooth stand-in shapes. Some hand and foot proportions in `src/three/handFootAnatomy.ts` were measured from the skeleton model. None of this is anatomical data: the figure is an illustration for exercise demonstrations, not an anatomical reference.

DBCLS does not endorse this app. The source data can contain missing or incorrect anatomical representations.
