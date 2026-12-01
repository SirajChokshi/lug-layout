use brick_plugin::{
    Described, Descriptor, PluginId, Refusal, Registry, RegistryError, MAX_ID_BYTES,
};

trait Extension: Described {
    fn tag(&self) -> u32;
}

struct Plugin {
    descriptor: Descriptor,
    tag: u32,
}

impl Described for Plugin {
    fn descriptor(&self) -> Descriptor {
        self.descriptor
    }
}

impl Extension for Plugin {
    fn tag(&self) -> u32 {
        self.tag
    }
}

const BASE: PluginId = PluginId::new("base");
const PINS: PluginId = PluginId::new("pins");
const ROADS: PluginId = PluginId::new("roads");
const STUDS: PluginId = PluginId::new("studs");
const TRACK: PluginId = PluginId::new("track");

fn plugin(descriptor: Descriptor, tag: u32) -> Box<dyn Extension> {
    Box::new(Plugin { descriptor, tag })
}

fn descriptors() -> [Descriptor; 5] {
    [
        Descriptor::new(TRACK, 3).requiring(&[BASE]),
        Descriptor::new(BASE, 1),
        Descriptor::new(STUDS, 7),
        Descriptor::new(PINS, 2).requiring(&[BASE, STUDS]),
        Descriptor::new(ROADS, 1).requiring(&[TRACK]),
    ]
}

fn permutations(count: usize) -> Vec<Vec<usize>> {
    fn heap(k: usize, order: &mut Vec<usize>, out: &mut Vec<Vec<usize>>) {
        if k <= 1 {
            out.push(order.clone());
            return;
        }
        for i in 0..k {
            heap(k - 1, order, out);
            let swap = if k.is_multiple_of(2) { i } else { 0 };
            order.swap(swap, k - 1);
        }
    }
    let mut out = Vec::new();
    heap(count, &mut (0..count).collect(), &mut out);
    out
}

#[test]
fn seals_into_the_same_id_order_whatever_order_the_plugins_were_added_in() {
    let all = descriptors();
    let orders = permutations(all.len());
    assert_eq!(orders.len(), 120);
    for order in orders {
        let mut registry: Registry<dyn Extension> = Registry::new();
        for &index in &order {
            registry
                .add(plugin(all[index], index as u32))
                .expect("distinct ids");
        }
        let sealed = registry.seal().expect("every requirement is registered");
        let ids: Vec<&str> = sealed.descriptors().map(|d| d.id.as_str()).collect();
        assert_eq!(ids, ["base", "pins", "roads", "studs", "track"]);
        let tags: Vec<u32> = sealed.iter().map(Extension::tag).collect();
        assert_eq!(tags, [1, 3, 4, 2, 0]);
        for (index, descriptor) in all.iter().enumerate() {
            let found = sealed.get(descriptor.id).expect("registered");
            assert_eq!(found.tag(), index as u32);
            assert_eq!(found.descriptor(), *descriptor);
        }
    }
}

#[test]
fn refuses_a_second_plugin_with_an_id_already_registered_and_keeps_the_first() {
    let mut registry: Registry<dyn Extension> = Registry::new();
    registry
        .add(plugin(Descriptor::new(STUDS, 1), 10))
        .expect("first studs");
    assert_eq!(
        registry.add(plugin(Descriptor::new(STUDS, 2), 20)),
        Err(RegistryError::Duplicate(STUDS))
    );
    let sealed = registry.seal().expect("no requirements");
    assert_eq!(sealed.len(), 1);
    assert_eq!(sealed.get(STUDS).map(Extension::tag), Some(10));
    assert_eq!(
        sealed.descriptors().next().map(|d| d.format),
        Some(1),
        "the refused plugin's format never replaces the first one's"
    );
}

#[test]
fn refuses_to_seal_while_a_required_plugin_is_missing() {
    let all = descriptors();
    for missing in 0..all.len() {
        let mut registry: Registry<dyn Extension> = Registry::new();
        for (index, descriptor) in all.iter().enumerate() {
            if index != missing {
                registry.add(plugin(*descriptor, 0)).expect("distinct ids");
            }
        }
        let missing_id = all[missing].id;
        let first_dependant = all
            .iter()
            .filter(|descriptor| descriptor.requires.contains(&missing_id))
            .map(|descriptor| descriptor.id)
            .min();
        assert_eq!(
            registry.seal().err(),
            first_dependant.map(|plugin| RegistryError::Missing {
                plugin,
                requires: missing_id,
            }),
            "without {missing_id}"
        );
    }
}

#[test]
fn admits_data_only_from_a_registered_plugin_in_the_format_it_reads() {
    let mut registry: Registry<dyn Extension> = Registry::new();
    for descriptor in descriptors() {
        registry
            .add(plugin(descriptor, descriptor.format))
            .expect("distinct ids");
    }
    let mut sealed = registry.seal().expect("complete");
    for descriptor in descriptors() {
        let id = descriptor.id.as_str();
        assert_eq!(
            sealed.admit(id, descriptor.format).map(Extension::tag),
            Ok(descriptor.format)
        );
        assert_eq!(
            sealed.admit(id, descriptor.format + 1).map(Extension::tag),
            Err(Refusal::Format {
                id: descriptor.id,
                expected: descriptor.format,
                found: descriptor.format + 1,
            })
        );
        assert!(sealed.get_mut(descriptor.id).is_some());
    }
    for unknown in ["magnets", "", "Pins", "pins "] {
        assert_eq!(
            sealed.admit(unknown, 1).map(Extension::tag),
            Err(Refusal::Unknown {
                id: unknown.to_string()
            })
        );
        assert!(sealed.named(unknown).is_none());
    }
    assert_eq!(sealed.iter_mut().count(), 5);
}

#[test]
fn takes_only_short_lowercase_ids_that_start_with_a_letter() {
    let longest = "a".repeat(MAX_ID_BYTES);
    for valid in ["a", "pins", "track-9v", "z0-", longest.as_str()] {
        assert!(PluginId::is_valid(valid), "{valid:?} should be valid");
    }
    let too_long = "a".repeat(MAX_ID_BYTES + 1);
    for invalid in [
        "",
        "Pins",
        "9v-track",
        "-pins",
        "pins_9v",
        "pins 9v",
        "pïns",
        too_long.as_str(),
    ] {
        assert!(
            !PluginId::is_valid(invalid),
            "{invalid:?} should be invalid"
        );
        let leaked: &'static str = Box::leak(invalid.to_string().into_boxed_str());
        assert!(std::panic::catch_unwind(|| PluginId::new(leaked)).is_err());
    }
    assert_eq!(PluginId::new("track-9v").to_string(), "track-9v");
}
