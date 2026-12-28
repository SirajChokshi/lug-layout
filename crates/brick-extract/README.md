# brick-extract

Reads a part's connectors from its own LDraw geometry, built on `brick-math`, `brick-geom`, `brick-ldraw` and `brick-connect`. It does no file I/O: the part library and the LDCad shadow library come in through `brick_ldraw::Library`. The architecture is in the Project doc `docs/rust-engine-architecture.md`, section 6. The rules it follows are `.cursor/rules/real-parts.mdc`.

- **Three tiers.** `ConnectorExtractor::extract` runs them in order and returns an `Extraction`:
  1. `ShadowSnaps` reads LDCad `!LDCAD SNAP_*` metadata from the shadow library and from project patches (`ShadowPatches`). `parse_metas` is its parser.
  2. `PrimitiveConnectors` reads the LDraw primitives a part references (`stud*`, `peghole`, `axlehole`, `connect*` and the like) through a `PrimitiveTable`.
  3. `InferredFeatures` measures the part's own geometry and identifies each opening to the `SectionVocabulary`, or reports it. A pin hole's counterbore is a section of its own. Holes in line in two walls are separate holes when the open space between the walls is wider than the hole, also when the far wall is closed behind its hole, except where a higher tier's hole already runs through them. An opening set back from the part's outermost surface is read where its own walls start, unless another hole already leads into it. At a bevelled rim, where no wall grips yet, it is not read.

  A lower tier fills only slots no higher tier holds, and only `SNAP_CLEAR` removes a connector. Two receptors at one face slot are one hole unless one is a bore inside a socket at least twice as wide (`brick_connect::separate_receptors`), such as the stud tube inside the square socket under a 2 × 2 plate; then the lower tier's bore stays as a second receptor. The `Extraction` keeps the connectors, the ones suppressed or off the lattice, the faces it withheld and why, and every `Issue`. Nothing is guessed: a connector no tier can read is reported.
- **Stretched studs.** A stud primitive stretched along its own axis is rooted at the body's face it stands on, not at the primitive's origin, which often lies in a recess (`stretched`).
- **Faces and records.** `published_faces` gives the faces that can mate, each with its slot. `PartRecords`, `TierRecord` and `record_json` write the connector records, CC BY-SA 4.0 like the LDCad data they come from (`CONNECTIVITY_LICENSE`).
- **Measuring.** `bands` finds round bands and their end faces among a part's triangles, `bore` the sections of a bore along its axis, `ends` what closes each end of a cylinder connector, and `seats` whether two parts are drawn alike around a connector. They measure the project shadow patches. `technic` describes the Technic primitives (`TechnicPrimitives`): their holes, pins and axle profiles.

```rust
use std::collections::HashMap;

use brick_connect::Source;
use brick_extract::{PrimitiveConnectors, PrimitiveTable, ShadowSnaps};
use brick_ldraw::Library;

struct Files(HashMap<&'static str, &'static str>);

impl Library for Files {
    fn source(&self, path: &str) -> Option<&str> {
        self.0.get(path).copied()
    }
}

let library = Files(HashMap::from([
    ("parts/plate.dat", "0 Plate\n1 16 0 0 0 1 0 0 0 1 0 0 0 1 stud.dat\n"),
    ("p/stud.dat", "0 Stud\n"),
]));
let shadow = Files(HashMap::from([(
    "parts/plate.dat",
    "0 !LDCAD SNAP_CYL [gender=F] [caps=one] [secs=R 6 4] [pos=0 8 0]\n",
)]));

let snapped = ShadowSnaps::new(&library, &shadow).snaps("parts/plate.dat");
assert_eq!(snapped.connectors.len(), 1);
assert_eq!(snapped.connectors[0].source, Source::Shadow);

let table = PrimitiveTable::from_json(&serde_json::json!({
    "primitives": [{ "file": "p/stud.dat", "snaps": ["SNAP_CYL [gender=M] [caps=one] [secs=R 6 4]"] }]
}))?;
let (studs, issues) = PrimitiveConnectors::new(&library, table).connectors("parts/plate.dat");
assert!(issues.is_empty());
assert_eq!(studs.len(), 1);
assert_eq!(studs[0].source, Source::Primitive);
# Ok::<(), String>(())
```
