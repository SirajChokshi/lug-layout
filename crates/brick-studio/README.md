# brick-studio

Reads BrickLink Studio `.io` files into LDraw, built on `brick-ldraw`. It does no file I/O: `read_io` takes the file's bytes. The architecture is in the Project doc `docs/rust-engine-architecture.md`, section 6; this is one of the readers, linked into the compiler module through its `studio` feature.

- **Archives.** An `.io` file is a plain ZIP. `zip::ZipArchive` reads its entries (stored or deflated). An encrypted archive, which older Studio versions wrote, is refused with `StudioError::Encrypted` and a message asking for a re-save in a current Studio; it is never decrypted.
- **The model.** `read_io` finds the model entry (`MODEL_ENTRIES`) and turns Studio's own part lines into standard LDraw. `standard_line` converts one: a Studio line 11 becomes a line 1, dropping its three Studio-only fields. The `StudioArchive` keeps the LDraw text, the Studio version from `.info`, how many lines converted and the numbers of the lines that didn't, the BrickLink item numbers from the model's metadata, and the custom parts under `CustomParts/`: the names of the parts at its top, and the text of every `.dat` file under it, named as the LDraw reference it answers.

```rust
use brick_studio::{read_io, standard_line, StudioError};

assert_eq!(
    standard_line("11 15 3 False 0 -597.7588 -94.99998 -262.0742 0 0 -1 0 1 0 1 0 0 3001.dat").as_deref(),
    Some("1 15 -597.7588 -94.99998 -262.0742 0 0 -1 0 1 0 1 0 0 3001.dat"),
);
assert_eq!(standard_line("1 15 0 0 0 1 0 0 0 1 0 0 0 1 3001.dat"), None);
assert!(matches!(read_io(b"not a zip"), Err(StudioError::NotZip(_))));
```
