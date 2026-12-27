# brick-studio

Reads BrickLink Studio `.io` files into LDraw, built on `brick-ldraw`. It does no file I/O: `read_io` takes the file's bytes. The architecture is in the Project doc `docs/rust-engine-architecture.md`, section 6; this is one of the readers, linked into the compiler module through its `studio` feature.

- **Archives.** An `.io` file is a plain ZIP. `zip::ZipArchive` reads its entries (stored or deflated). An encrypted archive, which older Studio versions wrote, is refused with `StudioError::Encrypted` and a message asking for a re-save in a current Studio; it is never decrypted. One archive unpacks to at most `zip::MAX_UNPACKED_BYTES` (512 MiB), counted by the sizes its directory gives before anything is inflated: past that, `read` refuses the entry with `ZipError::TooLarge`, so a small file packed to unpack into gigabytes costs nothing. `read_text` counts a byte that isn't UTF-8 as the three it is read as.
- **The model.** `read_io` finds the model entry (`MODEL_ENTRIES`) and turns Studio's own part lines into standard LDraw. `standard_line` converts one: a Studio line 11 becomes a line 1, dropping its three Studio-only fields. The `StudioArchive` keeps the LDraw text, the Studio version from `.info`, how many lines converted and the numbers of the lines that didn't, the BrickLink item numbers from the model's metadata, and the custom parts under `CustomParts/`: the names of the parts at its top, and the text of every `.dat` file under it, named as the LDraw reference it answers. The model and the custom parts are unpacked first and must fit the limit; `model2.ldr` is read from what is left and is left out when it doesn't fit, and `.info`, which holds a version and a few counts, is left out when it is over 1 MiB. A model of more than 33,554,432 lines, or with a line over 16 MiB, is refused with `StudioError::TooLong`, because the importer splits it into lines and each line into words. The compiler module refuses the same way an archive that fits the limit but whose text would take more than `MAX_STUDIO_HEADER_BYTES` of its reply header: 0x1fffffe8 bytes, the longest string Chrome and Node hold, because the app reads the header as one string. A line end takes two bytes there and a control character six.

```rust
use brick_studio::{read_io, standard_line, StudioError};

assert_eq!(
    standard_line("11 15 3 False 0 -597.7588 -94.99998 -262.0742 0 0 -1 0 1 0 1 0 0 3001.dat").as_deref(),
    Some("1 15 -597.7588 -94.99998 -262.0742 0 0 -1 0 1 0 1 0 0 3001.dat"),
);
assert_eq!(standard_line("1 15 0 0 0 1 0 0 0 1 0 0 0 1 3001.dat"), None);
assert!(matches!(read_io(b"not a zip"), Err(StudioError::NotZip(_))));
```
