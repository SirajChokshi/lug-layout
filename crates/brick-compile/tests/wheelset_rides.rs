use brick_compile::vehicle::wheelset_rides_json;
use serde_json::{json, Value};

const MOTOR_AXLE_BANDS: &str = include_str!("support/motor-axle-bands.json");

const CURVE_END_DENOMINATOR: &str = "3849315274119504034253125";

fn rational(numerator: &str, denominator: &str) -> Value {
    json!({ "numerator": numerator, "denominator": denominator })
}

fn band(inner: Value, outer: Value) -> Value {
    json!({ "inner": inner, "outer": outer })
}

#[test]
fn a_motor_wheelset_with_rounded_treads_rides_a_head_with_long_exact_edges_and_a_grooved_head() {
    let surfaces: Value =
        serde_json::from_str(MOTOR_AXLE_BANDS).expect("the motor axle's bands read");
    let long_edges = json!({ "bands": [band(
        rational("182362273440230033498750367", CURVE_END_DENOMINATOR),
        rational("202092250080675151239940352", CURVE_END_DENOMINATOR),
    )] });
    let grooved = json!({ "bands": [
        band(rational("50", "1"), rational("531", "10")),
        band(rational("469", "10"), rational("48", "1")),
    ] });

    let reply =
        wheelset_rides_json(json!({ "surfaces": surfaces, "heads": [long_edges, grooved] }))
            .expect("the rides are read");

    let wheelsets = reply["wheelsets"].as_array().expect("a list of wheelsets");
    assert_eq!(wheelsets.len(), 1);
    let contacts = wheelsets[0]["contacts"]
        .as_array()
        .expect("a contact for each head");
    assert_eq!(contacts.len(), 2);
    assert!(
        contacts.iter().all(|contact| !contact.is_null()),
        "{contacts:?}"
    );
}
