# brick-outcome

What a command did, as data. Every engine command and every gesture an app builds on the engine (a commit of a placement, an edit, an import, an undo) answers with one `Outcome`: its status, the changes it made and the reasons for anything it refused or skipped. Apps phrase outcomes for people; tests assert them. `brick-layout`'s commit and `brick-engine`'s session return this type, so it sits below both and depends only on `brick-plugin`. The architecture is in the Project doc `docs/rust-engine-architecture.md`.

- **Status.** `Applied` changed something and skipped nothing. `PartlyApplied` changed something and skipped something. `Refused` changed nothing because the command wasn't allowed or was blocked. `NoChange` changed nothing because there was nothing to do. `Outcome::new` refuses a status its changes contradict, and a `Refused` or `NoChange` outcome with no reason, so a command can't do nothing silently. `Outcome::settle` derives the status from the changes, given what an empty delta means.
- **Changes.** `Added`, `Removed`, `Replaced`, `Moved`, `Joined`, `Unjoined` and `Skipped` name their subjects by id. A `Skipped` change counts what it skipped and points at the reason it was skipped for. A plugin adds its own kinds with `Extension`, under a `Code` in its own namespace.
- **Subjects.** A `Subject` is a kind and an id, with an optional name the data gives it (a part title, a file name), never phrased text. The core kinds are `core:placement`, `core:connector` and `core:part`; plugins and apps name their own (`brick-track:end`, `lug:table`).
- **Reasons.** A `Reason` is a `Code`, the subjects it's about (the blocking placement, the missing part), an optional place in the world frame in sixteenths of an LDU (y up), an optional count (the cells or pieces it meets), an optional detail for producers that don't have a code yet, and the remedies the engine checked would work. Apps keep one phrasebook from codes to words. The core reasons are `core:collides`, `core:no-support`, `core:shapes-pending`, `core:shape-missing` and `core:connectors-pending`.
- **Remedies.** A `Remedy` is a `Code`, the subjects it acts on and, for a turn, how far in sixteenths of a turn (1 to 15). The core remedies are `core:turn` (turn the held thing that far and it fits) and `core:clear` (move or delete the subject first). A plugin adds its own, such as `brick-rolling:onto-rails`. A reason with no remedies leaves the list out.
- **Codes.** A `Code` is `namespace:name`. The namespace is a `PluginId` (`core` for the engine itself), and the name is 1 to 64 bytes of lowercase letters, digits and `-`, starting with a letter. `Code::new` is `const`, so a plugin declares its codes as constants and a malformed one fails to compile.
- **Wire.** Serde gives the JSON the app mirrors in `@brr/schema/outcome`. Deserializing checks every rule above and refuses unknown fields. `packages/test-fixtures/outcome-vectors.json` holds valid and invalid outcomes that this crate's tests and the schema's tests both read, so the two languages agree on what an outcome is.

```rust
use brick_outcome::{Change, Code, IfNothing, Outcome, Reason, Status, Subject, CORE, PART};
use brick_plugin::PluginId;

const TRACK: PluginId = PluginId::new("brick-track");
const LOOP_CLOSED: Code = Code::new(TRACK, "loop-closed");
const NOT_IN_LIBRARY: Code = Code::new(CORE, "not-in-library");

let missing = Subject::part("99999999.dat")?;
let outcome = Outcome::settle(
    vec![
        Change::Added { subject: Subject::placement(7) },
        Change::Extension { code: LOOP_CLOSED, subjects: vec![Subject::placement(7)] },
        Change::skipped(Some(missing.clone()), 1, 0),
    ],
    vec![Reason::new(NOT_IN_LIBRARY).about(missing)],
    IfNothing::Refused,
)?;
assert_eq!(outcome.status(), Status::PartlyApplied);
assert_eq!(outcome.reasons()[0].subjects()[0].kind(), &PART);

let json = serde_json::to_string(&outcome)?;
assert_eq!(serde_json::from_str::<Outcome>(&json)?, outcome);
assert!(serde_json::from_str::<Outcome>(r#"{"status":"refused","changes":[],"reasons":[]}"#).is_err());
# Ok::<(), Box<dyn std::error::Error>>(())
```
