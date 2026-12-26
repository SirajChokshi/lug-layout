# lug-engine

The lug-layout profile of the brick engine: the one list of plugins this app ships, and the registries its composition roots build from it. `brick-compile-cli`, `brick-compile-wasm` and the layout module call this crate rather than registering plugins themselves, so native and WASM builds can't ship different plugin sets. The architecture is in the Project doc `docs/rust-engine-architecture.md`, section 5.

- **`profile()`** lists every plugin the app ships, with the format each reads and writes. A plugin joins the profile behind its own default-on cargo feature. Turning the feature off ejects it, and `cargo check -p lug-engine --no-default-features` proves the engine builds without any plugin.
- **`seal(&profile, extensions)`** builds one sealed registry for one extension point. It refuses an extension the profile doesn't list, or one whose descriptor differs from the profile's, so a format bump can't reach one binary and miss another.
- **`layout_plugins()`** seals the layout module's `LayoutPlugin`s (`brick-layout`) from the profile. `brick-layout-wasm` registers nothing itself.
- **`part_facts()`** seals the bake-time `PartFacts` extensions (`brick-solid`) from the profile. The CLI and the compiler module's `trackGeometry` requests reach them here; the compiler module links this crate behind its default-on `plugins` feature with only `track-facts`, so it never links the layout core.
- **Requirements.** `Profile::new` refuses a plugin whose required plugin isn't in the profile. `brick_plugin::Registry::seal` checks the same within each registry.

Pins (`brick-pins`, behind the `pins` feature) is the first plugin. The layout module reaches app crates only through this one: `brick-layout-wasm`'s `roads`, `track` and `rolling` features turn on this crate's, which re-export `brick_roads`, `brick_track` and `brick_rolling` as `roads`, `track` and `rolling`, and `pnpm check:rust` builds the module with none of them. A plugin adds its descriptor to `profile()` and its extensions to the registry functions for the extension points it implements, both under its feature:

```rust
use brick_plugin::{Described, Descriptor, PluginId};
use lug_engine::{seal, Profile};

trait Bridge: Described {}

const PINS: PluginId = PluginId::new("pins");
const DESCRIPTOR: Descriptor = Descriptor::new(PINS, 1);

struct PinBridge;

impl Described for PinBridge {
    fn descriptor(&self) -> Descriptor {
        DESCRIPTOR
    }
}

impl Bridge for PinBridge {}

let profile = Profile::new(vec![DESCRIPTOR])?;
let bridges = seal::<dyn Bridge>(&profile, vec![Box::new(PinBridge)])?;
assert_eq!(bridges.descriptors().collect::<Vec<_>>(), [DESCRIPTOR]);
# Ok::<(), lug_engine::ProfileError>(())
```
