# brick-geom

The brick engine's plane geometry, built on `brick-math`: bearings and arcs around a circle, exact homogeneous points, the outline of overlapping faces, clipping triangles to boxes, and which triangle shows at each point when they are seen from above. It reads no files and knows no parts. The architecture is in the Project doc `docs/rust-engine-architecture.md`, section 6.

- **Circles.** A `Bearing` is a direction from a circle's centre. It's a `Turn` when the direction identifies to one of 48 equal turns within the 0.0005 LDU identification limit (`brick_math::identify`), and the exact `Direction` otherwise. `span` gives the `ArcSpan` from the first to the last of the bearings an arc passes through, `contains` asks whether an arc holds a bearing, and `covers_circle` whether arcs close the whole circle. `Approximate` and `approximate_span` do the same for float directions with a stated uncertainty.
- **Homogeneous points.** `Homogeneous` keeps an exact point with a weight, so `relative` gives its direction from a centre without dividing. `clip_between`, `touches_origin` and `ray_crosses` answer, in exact arithmetic, what a polygon of such directions does around the origin.
- **Polygon unions.** `polygon_union::union_projection` computes the exact union boundary of polygons projected onto a plane, including holes.
- **Bounded outlines.** `outline::outline` gives the same kind of plan outline for faces a user brings at import: the rings around what they cover together, holes running the other way. It finds every crossing exactly, rounds only the corners it returns, and answers `None` when a corner lies outside its range of 2^40 units or the faces cross each other too often to work through. `without_degenerate_points` drops repeated corners and spikes from a rounded ring.
- **Clipping.** `clip_to_box` clips a triangle to an axis-aligned box, keeping at most `MAX_CLIPPED_VERTICES` vertices, and `polygon_area` measures what's left.
- **Seen from above.** `view_from_above` looks straight down on triangles whose corners are integers and gives, a `Tile` of 256 by 256 samples at a time, the highest opaque and the highest clear triangle over each sample. Samples are the centres of squares `SAMPLE_STEP` units wide, a triangle covers the samples on its edges, and at equal heights the triangle that comes first in the slice shows. Every answer is exact: covered spans step along each row in integers, and two heights compare in 64 bits only where the triangles' sizes prove the products fit, in 128 bits otherwise. Triangles are drawn from the highest corner down, so what a level triangle has already hidden is skipped, and a clear triangle under an opaque one may be left out. Where a sample has both, `Tile::clear_is_above` says whether the clear one is higher. `Tile::highest_along` gives the height a triangle reaches over a run of samples, rounded down. Every triangle must face up, with x and z in 0 to `MAX_SIDE` and y in 0 to `MAX_HEIGHT`.

```rust
use brick_geom::circle::{covers_circle, Bearing};
use brick_geom::clip::{clip_to_box, polygon_area};

let upper = (Bearing::Turn(0), Bearing::Turn(24));
let lower = (Bearing::Turn(24), Bearing::Turn(0));
assert!(covers_circle(&[upper.clone(), lower]));
assert!(!covers_circle(&[upper]));

let triangle = [[0.0, 0.0, 0.0], [20.0, 0.0, 0.0], [0.0, 20.0, 0.0]];
let clipped = clip_to_box(&triangle, [0.0, 0.0, -1.0], [10.0, 10.0, 1.0]);
assert_eq!(polygon_area(&clipped), 100.0);
```
