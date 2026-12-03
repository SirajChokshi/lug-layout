# brick-plugin

Registration primitives for the brick engine's extension points. Every layer that takes plugins (part facts at bake time, finders and bridges at query time) keeps its extensions in a `Registry<dyn Trait>` from this crate. The architecture is in the Project doc `docs/rust-engine-architecture.md`, section 5.

- **Ids.** A `PluginId` is 1 to 32 bytes: a lowercase letter, then lowercase letters, digits and `-`. `PluginId::new` is `const`, so an invalid id in a `const` fails to compile.
- **Descriptors.** Each extension describes itself with a `Descriptor`: its id, the version of the data format it reads and writes, and the ids it requires.
- **Registering.** `Registry::add` refuses a second extension with an id already registered. `Registry::seal` refuses an extension whose required id is missing, then orders the extensions by id. A sealed registry iterates in the same order however its extensions were added, so a composition root's registration order never changes an output.
- **Loading data.** `Sealed::admit(id, format)` returns the extension for data written by plugin `id` in `format`, and refuses an id nobody registered or a format the registered extension doesn't read. Loaders fail closed.
- **No dynamic loading.** Extensions are linked in and registered by a composition root, the same way in native and WASM builds.

```rust
use brick_plugin::{Described, Descriptor, PluginId, Registry};

trait Finder: Described {
    fn count(&self) -> u32;
}

const STUDS: PluginId = PluginId::new("studs");
const PINS: PluginId = PluginId::new("pins");

struct Studs;
struct Pins;

impl Described for Studs {
    fn descriptor(&self) -> Descriptor {
        Descriptor::new(STUDS, 1)
    }
}

impl Finder for Studs {
    fn count(&self) -> u32 {
        4
    }
}

impl Described for Pins {
    fn descriptor(&self) -> Descriptor {
        Descriptor::new(PINS, 2).requiring(&[STUDS])
    }
}

impl Finder for Pins {
    fn count(&self) -> u32 {
        1
    }
}

let mut registry: Registry<dyn Finder> = Registry::new();
registry.add(Box::new(Studs))?;
registry.add(Box::new(Pins))?;
let finders = registry.seal()?;

let ids: Vec<&str> = finders.descriptors().map(|d| d.id.as_str()).collect();
assert_eq!(ids, ["pins", "studs"]);
assert_eq!(finders.admit("pins", 2)?.count(), 1);
# Ok::<(), Box<dyn std::error::Error>>(())
```
