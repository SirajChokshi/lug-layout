# Engine proofs

`pnpm prove` checks these with [Kani](https://github.com/model-checking/kani), a model checker for Rust. A test tries sample inputs. A proof here covers every input inside the stated bounds, and also rules out panics and integer overflow on those inputs.

## Setup

`cargo install --locked kani-verifier --version 0.69.0 && cargo kani setup`

The first command downloads crates from crates.io. The second downloads Kani's release bundle from GitHub releases and a Rust toolchain from static.rust-lang.org. The version is pinned in `tools/prove.sh`.

## What is proven

| Where | Claim | Inputs covered |
|---|---|---|
| `brick-math` `zeta16` | A step multiplies by the sixteenth root of unity whose eighth power is −1; two turns equal one turn by the sum; turning keeps sums | Every heading. The value arithmetic is checked at 8 bits: `rotate` and `add` are generic over the number type, so they can't treat `i64` differently |
| `brick-math` `zeta16` | An attached end meets its target exactly, and only the attached placement does; every pose has an exact inverse; mirroring reverses turns | Every heading, coefficients up to 2⁴⁰ |
| `brick-math` `exact` | Decimals add, subtract, order, negate and multiply as integers at a common scale | Units up to 2²⁴ at one and three places for sums, every 16-bit pair for products, restating up to 2³⁰ at up to three places. Only the 128-bit route: reaching the big-number route fails the proof |
| `brick-math` `identify` | A length identifies a sixteenth only within the identification limit, and every sixteenth identifies as itself | Every finite float; every `i32` sixteenth |
| `brick-connect` `model` | A direction reads as an axis exactly when it is within the identification limit of it | Every finite vector |
| `brick-connect` `mating` | Two faces share an axis exactly when they oppose on one line, whichever is asked first | Every position and direction |
| `brick-connect` `mating` | Engaged ranges hold exactly the offsets added to them | Up to three ordered ranges, across twice the world's reach |
| `brick-layout` `units`, `turn`, `pose` | Stud cell and phase rebuild every coordinate; conversion and placement are exact or refused, never wrapped; turns compose and invert | Every `i32`. The bare `turn` laws leave out `i32::MIN`, which `checked_rotate` refuses |
| `brick-layout` `exact_pose` | The exact pose and the lattice pose place a point alike, and convert back and forth without loss | Every pose and point in reach; heights that fit 16 bits convert back, others are refused |
| `brick-layout` `exact_pose`, `snap` | A held connector lands exactly on its target, turned as asked; the turn between two headings is the fewest steps either way | Every heading and turn, positions at 8 bits |
| `brick-layout` `orientation`, `connector` | The 24 orientations compose and invert; mirroring a turn set negates exactly its headings | Vectors up to 2²⁸; every turn set |
| `brick-layout` `stud_lattice` | A connector lies exactly its partner phase from the centre of its cell | Every coordinate in reach |
| `brick-layout` `stud_lattice` | A pair of connector classes engages at exactly the offsets in its ranges | Every `i32` offset, three ranges |
| `brick-layout` `sparse`, `solver` | The pin and axle search turns axes as the rest of the engine does, leaves a connector to the stud search exactly when its phase says so, and keys two connectors alike exactly when whole studs and plates part them; poses pass to it and back unchanged | Every axis and turn; connectors within 2¹⁴ sixteenths of a part placed within 2¹² LDU for the stud search, positions up to 2²⁴ sixteenths for the keys; every pose |
| `brick-layout` `volume` | Posing a collision cell and reading it back gives the same cell; each cell has one bucket in one chunk; turning two boxes together never changes whether they overlap | Cells up to 2²⁴, positions up to 2²⁶ LDU; every `i32` cell for buckets; boxes within one cell of the origin |
| `brick-layout` `stud_plane` | Counting under a raster counts exactly the studs it covers | One raster word over two tiles, at every offset, for every stud pattern |

No proof mentions a set, part or category, because the engine rules they cover only see geometry.

## What is checked against a plain second answer

The solver can't unroll these, so native tests compare them with a slow, direct definition of the answer. That covers the cases listed, not every input.

| Where | Compared with | Cases |
|---|---|---|
| Big-number arithmetic, `brick-math/tests/exact.rs` | Integers at a common scale | Every pair of numbers around the points where 53, 64 and 128 bits run out |
| Decimal parsing | Reading the digits by hand | Every string of up to six of `- + . e 0 7` and space |
| Floats to decimals and back | The same float | Four fractions at every finite exponent |
| `decimal_sixteenths`, `brick-math/tests/identify.rs` | The sixteenth within the limit, found by trying each | Every decimal of up to five places |
| `Mate::offsets`, in `mating.rs` | Asking each offset on its own | 80 by 80 section stacks |
| Stud mates, their count and the levels proposed, `brick-layout/tests/stud_search.rs` | Comparing every pair of studs | 3,000 random worlds. Proposed levels are checked to miss no pose that mates, not to hold only such levels |
| Pin and axle mates, seams and proposals, `brick-layout/tests/sparse.rs` | Comparing every pair of connectors, at every pose in the window | 1,000 random worlds for mates and seams, 120 for proposals |
| Snap ranking, in `snap.rs` | Sorting every offer | 4,000 random streams |
| Where a held part snaps, `brick-layout/tests/walk.rs` | Asking about every pose in reach, one at a time | 60,000 searches in 6,000 random worlds. The world, the part held, the pieces lifted, the cursor and the reach change between searches. Joints that track and pins through holes offer are left out |
| What stands in a held part's way, `brick-layout/tests/walk.rs` | Lifting one placement and checking again, until the part fits | 60,000 poses in 6,000 random worlds. Placed track isn't in these worlds |
| `tile_exactly`, in `tiling.rs` | Trying every tile | Every region up to 4 by 4, with four sets of tiles |
| What a part rests on, whether it tips and the levels proposed, `brick-layout/tests/rest.rs` | Its centre of mass inside a triangle of touching corners, over every pair of cells | 12,000 random placements. Levels are checked as for studs |
| The way up a tipped part takes, `brick-layout/tests/tip.rs` | Counting joins at every origin of all 24 orientations | 400 random placements. Which of several equally good ways up is taken isn't checked |
| Which outline blocks a track piece, `brick-track/tests/closure.rs` | The area it shares with every outline | 6,000 random pieces |
| Runs that close a gap, `brick-track/tests/closure.rs` | Trying every run of up to seven pieces | 500 random scenes with obstacles, and 40 with longer runs compared by piece count |
| Runs that close a gap past models that are asked about, `brick-track/tests/closing.rs` | Trying every run up to five pieces longer than the shortest, of up to 17 pieces | 252 random gaps, asked about again as up to two things are put in the way |
| Connectors read from part files, `brick-extract/tests/shadow_snaps.rs` | Placing each line's connectors one by one, in integers | 1,000 random libraries of five files: nested parts, includes, clears, grids, mirrored and stretched placements |

## What is not proven

- `find_representation` and trigonometry.
- The order the solver ranks poses in, and stability.
- That a closing run is always found when it would have to dodge itself. The search keeps the cheapest way to each spot, so it can miss a run that only fits by reaching a spot the dearer way.
- Connectors a part gets from its drawn shape rather than from a line in a file: primitives, inferred holes and geometry copies.
- Associativity of `compose_pose16` as one statement. The solver runs out of time, though it follows from the turning laws above and integer addition.

Tests cover these.

## Adding a proof

Put it in a `proofs` module beside the code. State the claim against an independent definition, then break the code on purpose and check that the proof fails. A law such as "two turns equal one turn by the sum" also holds for a wrong rotation, which is why the one-step proof exists.
