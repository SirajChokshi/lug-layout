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
| `brick-connect` `mating` | Two faces share an axis exactly when they oppose on one line, whichever is asked first | Every position and direction |
| `brick-connect` `mating` | Engaged ranges hold exactly the offsets added to them | Up to three ordered ranges, across twice the world's reach |
| `brick-layout` `units`, `turn`, `pose` | Stud cell and phase rebuild every coordinate; conversion and placement are exact or refused, never wrapped; turns compose and invert | Every `i32`. The bare `turn` laws leave out `i32::MIN`, which `checked_rotate` refuses |
| `brick-layout` `exact_pose` | The exact pose and the lattice pose place a point alike, and convert back and forth without loss | Every pose and point in reach; heights that fit 16 bits convert back, others are refused |
| `brick-layout` `orientation`, `connector` | The 24 orientations compose and invert; mirroring a turn set negates exactly its headings | Vectors up to 2²⁸; every turn set |
| `brick-layout` `stud_lattice` | A connector lies exactly its partner phase from the centre of its cell | Every coordinate in reach |
| `brick-layout` `volume` | Posing a collision cell and reading it back gives the same cell; each cell has one bucket in one chunk; turning two boxes together never changes whether they overlap | Cells up to 2²⁴, positions up to 2²⁶ LDU; every `i32` cell for buckets; boxes within one cell of the origin |
| `brick-layout` `stud_plane` | Counting under a raster counts exactly the studs it covers | One raster word over two tiles, at every offset, for every stud pattern |

No proof mentions a set, part or category, because the engine rules they cover only see geometry.

## What is not proven

- Floating-point section sizes in `Mate::offsets`, `find_representation`, and trigonometry.
- Big-number arithmetic in `brick_math::exact`.
- The search loops: placement search, solving, track closure and stability.
- That a part's connectors were read correctly from its LDraw file.
- Associativity of `compose_pose16` as one statement. The solver runs out of time, though it follows from the turning laws above and integer addition.

Tests cover these.

## Adding a proof

Put it in a `proofs` module beside the code. State the claim against an independent definition, then break the code on purpose and check that the proof fails. A law such as "two turns equal one turn by the sum" also holds for a wrong rotation, which is why the one-step proof exists.
