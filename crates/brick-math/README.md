# brick-math

The exact arithmetic the brick engine is built on. It has no I/O and no LEGO rules, only numbers, and every function gives the same bits natively and in WASM. The architecture is in the Project doc `docs/rust-engine-architecture.md`.

| Module | What it holds |
|---|---|
| `identify` | Identifying a decimal coordinate with the 1/16 LDU grid. The residual limit is 0.0005 LDU per coordinate (`IDENTIFY_LDU`), with a 1e-9 LDU representation guard. `decimal_sixteenths` decides from a coordinate's printed decimals in exact integer arithmetic. |
| `constants` | The table this crate shares with TypeScript. `constants.json` at the crate root holds the sixteenths per LDU, the one-LDU margin a held part's faces are probed within, and the identification limit; `build.rs` types it through `brick-tablegen`, `units` and `identify` read it, and `@brr/schema` and `@brr/math` import the same file. |
| `units` | The canonical units as integers, the only literals `real-parts.mdc` allows: sixteenths per LDU (read from `constants.json`), and stud 20, plate 8, brick 24 and chunk 640 LDU. `identify` here, and `brick-compile`, `brick-compile-cli`, `brick-connect`, `brick-extract`, `brick-layout`, `brick-ldraw` and `brick-solid`, read them from this module. |
| `exact` | Exact decimals and rationals on `num-bigint`, for geometry that must compare without rounding. |
| `zeta16` | The ring ℤ[ζ₁₆]: plan positions as 8 integer coefficients, rotated exactly by sixteenth turns, and identified from decimals within the same 0.0005 LDU limit. |
| `affine` | 3×4 `f64` matrices for LDraw placements, including the one −Y-up to +Y-up conversion. Floats live only at the import boundary; joins compare identified integers. |
| `trig` | Every transcendental the engine calls, from the pure-Rust `libm` crate, because the platform libms differ between native and `wasm32`. Clippy's `disallowed-methods` (in `clippy.toml`) refuses the `std` ones. |
| `sorting` | The sort the engine's WASM modules share: `sort`, `sort_by` and `sort_by_key`, also exported from the crate root. Each orders a slice exactly as the standard stable sort does, but through one routine that sorts row numbers and calls the comparison indirectly, so a module carries one copy of the sorting code where the standard methods compile a copy for each call. Up to 32 items sort without allocating. A sort that runs many times a second keeps the standard method. |

```rust
use brick_math::identify::{decimal_sixteenths, sixteenths};
use brick_math::zeta16::{rotate, unit, HALF_TURN};

assert_eq!(sixteenths(10.0625), Some(161));
assert_eq!(sixteenths(10.0005), Some(160));
assert_eq!(sixteenths(10.0006), None);
assert_eq!(decimal_sixteenths(100_625, 4), Ok(Some(161)));

let east = unit(0);
assert_eq!(rotate(&east, HALF_TURN), east.map(|c| -c));
```
