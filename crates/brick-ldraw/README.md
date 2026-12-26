# brick-ldraw

Reads LDraw, built on `brick-math` and `brick-geom`: it parses `.ldr`, `.dat` and `.mpd` text, resolves references against a library, flattens a part into triangles, and expands a model into its placed parts. It does no file I/O and knows nothing of any app: a caller supplies the library through one trait, so the same code runs natively and in WASM. The architecture is in the Project doc `docs/rust-engine-architecture.md`, section 6.

- **Parsing.** `ldraw::parse` reads a file into an `LdrawFile` of `Line`s. A subfile line keeps its translation's printed decimals (`PrintedDecimal`), so its position can be identified exactly later, and `parse_exact` keeps every number as an exact decimal too. `header_of` and `title_of` read the header, and `normalize_reference` the form references resolve in.
- **The library.** `Library` has one required method, `source(path)`, returning the text of a library file such as `parts/3001.dat` or `p/stud.dat`. `library::resolve_reference` finds a reference the way LDraw does (`parts/`, then `p/`, with `p/8/` first at a lower `Lod`).
- **Flattening.** `flatten::Flattener` walks a part's file tree from its library path, which `resolve` finds, and returns its `Flattened` geometry: coloured `Triangle`s, hard edges, the stud and round primitives it placed, the files it visited, and optionally exact triangles and per-piece spans (`pieces`). Colour 16 (`INHERIT_COLOR`) takes the parent's colour. At a lower `Lod`, `keeping_closed()` takes a `p/8/` primitive only where the part stays as closed as with the standard one: a swap that would leave an edge on one triangle alone, where the standard primitives share it, is refused and that primitive flattens at standard, and the standard creases are kept beside the lower ones. Geometry LDraw can't place is reported as `malformed::MalformedGeometry`, never guessed.
- **Models.** `model::bake_model` expands a model's lines and `.mpd` sections into `ModelInstance`s, each a part with its colour, matrix and submodel, plus inline parts and loose geometry. Text after a section's `0 NOFILE` isn't part of it, and a brick that a `0 BUFEXCHG … RETRIEVE` takes off isn't in the model when the section draws it again. With `BakeOptions`, it also identifies an Official Model Repository file's authored positions (`authored`).
- **The rest.** `colors::parse_ldconfig` reads `LDConfig.ldr` into colours and materials. `round` recognises the unit circle primitives and places them. `exact_tree` builds a part's placement tree in exact rationals.

```rust
use std::collections::HashMap;

use brick_ldraw::flatten::Flattener;
use brick_ldraw::{Library, Lod};

struct Files(HashMap<&'static str, &'static str>);

impl Library for Files {
    fn source(&self, path: &str) -> Option<&str> {
        self.0.get(path).copied()
    }
}

let files = Files(HashMap::from([
    ("parts/tile.dat", "0 Tile\n1 16 0 0 0 1 0 0 0 1 0 0 0 1 s/face.dat\n"),
    ("parts/s/face.dat", "0 Face\n3 16 0 0 0 20 0 0 0 0 20\n3 4 20 0 0 20 0 20 0 0 20\n"),
]));
let flattened = Flattener::new(&files, Lod::Standard, &[]).flatten("parts/tile.dat").unwrap();

assert_eq!(flattened.triangles.len(), 2);
assert_eq!(flattened.triangles[1].color, 4);
assert_eq!(flattened.files.len(), 2);
```
