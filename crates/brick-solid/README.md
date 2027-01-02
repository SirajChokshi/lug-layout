# brick-solid

What a part's geometry does in space, built on `brick-math`, `brick-geom`, `brick-ldraw`, `brick-connect` and `brick-extract`: its mesh and solid, which of its studs are covered, the cells of its top surface, how it stands on the table, and how a model's parts sit on the stud lattice. It does no file I/O; parts come in as `brick_ldraw` flattened geometry and `brick_extract` connectors. The architecture is in the Project doc `docs/rust-engine-architecture.md`, section 6.

- **Meshes.** `mesh::build` welds a part's flattened triangles and hard edges into a `Mesh` of `ColorGroup`s, with its `bounds`. `occlusion::visible_from_above` marks the triangles seen from above, and `drop_hidden_from_above` keeps only those, testing solid triangles against solid ones alone.
- **Cover.** `cover` decides which studs other parts cover: `PartSolid` is a part's solid built from its mesh, `CoverInstance` places one, `Opacity` says which colours let light through, and each verdict is a `CoverKind`, certified by casting rays below each stud (`cover/*`).
- **Top surface.** `top_surface::TopSurface` is a part's top as a grid of `TopCell`s: open, flat, a pocket, or undecided.
- **Footing.** `table::table_footing` reads how a part stands on the table (`TableFooting`), or says why it can't be read exactly (`InexactFooting`). `table_depth` derives the table's one depth from the parts that stand only on it, and names them when they disagree (`TableDepthError`).
- **Lattice and seating.** `lattice::model_lattice` finds the stud-lattice phase of a model's parts (`LatticeInstance`, `LatticeReceptor`, `ModelLattice`). `stud_fit` gives a stud's shape and the receptors it fits, and `seat::seat` seats a model's studs in its receptors and reports the ones it refuses.
- **Surfaces and voxels.** `surface::surface_match` compares two sets of faces within a reach. `voxel::voxelize` fills a model's lattice cells into a `VoxelGrid`, each in the colour seen most on its open sides (`cell_sides`), and `greedy_mesh` meshes it.

```rust
use brick_ldraw::flatten::Triangle;
use brick_solid::mesh;

let triangle = |points| Triangle { color: 4, points, double_sided: false, unclipped: false };
let built = mesh::build(
    &[
        triangle([[0.0, 0.0, 0.0], [20.0, 0.0, 0.0], [0.0, 0.0, 20.0]]),
        triangle([[0.0, 8.0, 0.0], [20.0, 8.0, 0.0], [0.0, 8.0, 20.0]]),
    ],
    &[],
);
assert_eq!(built.bounds(), Some([[0.0, 0.0, 0.0], [20.0, 8.0, 20.0]]));
```
