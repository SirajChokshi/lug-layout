use brick_plugin::{Described, Descriptor, PluginId, RegistryError};
use lug_engine::{profile, seal, Profile, ProfileError};

trait Extension: Described {}

struct Plugin(Descriptor);

impl Described for Plugin {
    fn descriptor(&self) -> Descriptor {
        self.0
    }
}

impl Extension for Plugin {}

const PINS: PluginId = PluginId::new("pins");
const STUDS: PluginId = PluginId::new("studs");
const TRACK: PluginId = PluginId::new("track");

fn extension(descriptor: Descriptor) -> Box<dyn Extension> {
    Box::new(Plugin(descriptor))
}

fn shipped() -> Profile {
    Profile::new(vec![
        Descriptor::new(TRACK, 3),
        Descriptor::new(PINS, 1).requiring(&[STUDS]),
        Descriptor::new(STUDS, 2),
    ])
    .expect("complete profile")
}

#[test]
fn the_apps_own_profile_is_complete_under_the_features_it_was_built_with() {
    profile().expect("lug-layout's profile validates");
}

#[test]
fn lists_plugins_by_id_and_refuses_a_duplicate_or_a_missing_requirement() {
    let ids: Vec<&str> = shipped().plugins().iter().map(|d| d.id.as_str()).collect();
    assert_eq!(ids, ["pins", "studs", "track"]);
    assert_eq!(
        Profile::new(vec![Descriptor::new(PINS, 1), Descriptor::new(PINS, 2)]),
        Err(ProfileError::Registry(RegistryError::Duplicate(PINS)))
    );
    assert_eq!(
        Profile::new(vec![Descriptor::new(PINS, 1).requiring(&[STUDS])]),
        Err(ProfileError::Registry(RegistryError::Missing {
            plugin: PINS,
            requires: STUDS,
        }))
    );
}

#[test]
fn seals_any_subset_of_the_profile_for_one_extension_point() {
    let profile = shipped();
    let sealed = seal::<dyn Extension>(
        &profile,
        vec![
            extension(Descriptor::new(TRACK, 3)),
            extension(Descriptor::new(STUDS, 2)),
        ],
    )
    .expect("listed at the listed formats");
    let ids: Vec<&str> = sealed.descriptors().map(|d| d.id.as_str()).collect();
    assert_eq!(ids, ["studs", "track"]);
    assert!(seal::<dyn Extension>(&profile, Vec::new())
        .expect("an extension point no plugin uses")
        .is_empty());
}

#[test]
fn refuses_an_extension_the_profile_does_not_list_exactly() {
    let profile = shipped();
    let magnets = PluginId::new("magnets");
    assert_eq!(
        seal::<dyn Extension>(&profile, vec![extension(Descriptor::new(magnets, 1))]).err(),
        Some(ProfileError::Unlisted(magnets))
    );
    assert_eq!(
        seal::<dyn Extension>(&profile, vec![extension(Descriptor::new(TRACK, 4))]).err(),
        Some(ProfileError::Mismatch {
            listed: Descriptor::new(TRACK, 3),
            registered: Descriptor::new(TRACK, 4),
        })
    );
    assert_eq!(
        seal::<dyn Extension>(&profile, vec![extension(Descriptor::new(PINS, 1))]).err(),
        Some(ProfileError::Mismatch {
            listed: Descriptor::new(PINS, 1).requiring(&[STUDS]),
            registered: Descriptor::new(PINS, 1),
        })
    );
    assert_eq!(
        seal::<dyn Extension>(
            &profile,
            vec![
                extension(Descriptor::new(STUDS, 2)),
                extension(Descriptor::new(STUDS, 2)),
            ],
        )
        .err(),
        Some(ProfileError::Registry(RegistryError::Duplicate(STUDS)))
    );
    assert_eq!(
        seal::<dyn Extension>(
            &profile,
            vec![extension(Descriptor::new(PINS, 1).requiring(&[STUDS]))],
        )
        .err(),
        Some(ProfileError::Registry(RegistryError::Missing {
            plugin: PINS,
            requires: STUDS,
        }))
    );
}
