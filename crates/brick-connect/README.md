# brick-connect

The brick engine's connector model and its one mating rule, built on `brick-math`. It reads no files and knows no parts: a connector is data, and whether two connectors engage is decided by their shapes alone. The architecture is in the Project doc `docs/rust-engine-architecture.md`, section 5.

- **The model is LDCad's SNAP vocabulary.** A `Connector` is a `Shape` placed by an `Affine`, optionally repeated over a `Grid`. A shape is one of:
  - a cylinder made of `Section`s that are round, axle, square or flexible, with caps, centring, slide and scaling;
  - a clip;
  - interleaved fingers;
  - a generic bounded shape matched by size or by group token.

  `Source` records which tier a connector came from, and `Status` whether it's verified.
- **Faces.** `mating_faces` turns a connector into the oriented, open `MatingFace`s that can engage, each with its origin identified to sixteenths, an axis code (`direction_code`: 0 to 5 for +X, −X, +Y, −Y, +Z, −Z), its sections as `FaceSection` codes (`ROUND`, `AXLE`, `SQUARE`, flares and fingers), its caps and its piece (`NO_PIECE` when it isn't inside a numbered piece).
- **Codes.** `constants` holds the connector codes the compiler wire and the connector records carry, and that `@brr/schema` reads: gender, source, status, the axis codes with the free-axis sentinel, the section codes and sizes, and the caps. Their source of truth is `constants.json` at the crate root, which `build.rs` types through `brick-tablegen`, checking that each axis code is 2 × its dimension, plus 1 when negative.
- **Mating.** `SnapShape::of_face` reads a face's sections. `Mate::new(male, female).offsets()` gives the `EngagedOffsets`, every offset in sixteenths along the shared axis at which the two engage: containment section by section, flares, fingers, caps and slide. There's no tolerance; sizes compare exactly. For two placed faces, `axial_offset` gives the offset between two `FacePose`s (an origin in sixteenths and an axis code) when they share a line and face each other, and `engaged_offset` keeps it only when the male and female `PosedFace`s engage there under `Mate`.

```rust
use brick_connect::{EngagedOffsets, FaceSection, Mate, SnapShape, CAP_ROOT, ROUND};

let stud = SnapShape::new(CAP_ROOT, false, None, &[FaceSection { code: ROUND, size: 6.0, length: 4.0 }])?;
let hole = SnapShape::new(0, false, None, &[FaceSection { code: ROUND, size: 6.0, length: 4.0 }])?;
let tight = SnapShape::new(0, false, None, &[FaceSection { code: ROUND, size: 5.0, length: 4.0 }])?;

assert!(Mate::new(&stud, &hole).offsets().contains(0));
assert_eq!(Mate::new(&stud, &tight).offsets(), EngagedOffsets::default());
# Ok::<(), brick_connect::ShapeError>(())
```
