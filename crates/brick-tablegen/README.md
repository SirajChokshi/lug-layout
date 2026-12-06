# brick-tablegen

The build helper that turns a crate's shared constants table into typed Rust. A table is a JSON file at the root of the crate that owns it, so the Rust crate is its source of truth and `@brr/schema` reads the same file. The crate's `build.rs` names the groups it types, and the helper refuses a table that has an untyped group, misses a typed one, gives a value the wrong type, or repeats a value where values must differ.

- **Groups.** `Group::new(name, kind)` types every entry of one table group as a `Kind`: a protocol `Version` (`u32`), a `Code` (`u8`), a `Count` (`usize`), `Sixteenths` (`i32`), a `Sentinel` (`i64`), an `Ldu` length (`f64`, finite) or a `Name` (`&str`). Codes must differ within their group; `.distinct()` asks the same of any other group, and `distinct_together` of several groups at once.
- **Output.** Each group becomes a module named after it in snake case, with one constant per entry in upper snake case and `ALL`, every value in the order of their keys. `generate` reads the table at the path the build script names, relative to its crate's directory, where cargo runs build scripts, reports it to cargo for `rerun-if-changed`, and writes the modules into `OUT_DIR` for the crate to `include!`; `render` does the same from a parsed table, without files.

```rust
use brick_tablegen::{render, Group, Kind, Table};

let table: Table = serde_json::from_str(r#"{ "cap": { "root": 1, "far": 2 } }"#).unwrap();
let rust = render(&table, &[Group::new("cap", Kind::Code)], &[]);
assert!(rust.contains("pub const ROOT: u8 = 1;"));
assert!(rust.contains("pub const ALL: [u8; 2] = [2, 1];"));
```
