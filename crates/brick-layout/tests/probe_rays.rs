use brick_layout::solid_contact::{PROBE_RAYS, PROBE_RAY_FLOATS};

const TYPESCRIPT: &str = include_str!("../../../packages/domain/src/solid-contact.ts");
const DECLARATION: &str = "export const PROBE_RAYS = Float64Array.of(";

fn typescript_rays() -> Vec<f64> {
    let start = TYPESCRIPT
        .find(DECLARATION)
        .expect("solid-contact.ts declares PROBE_RAYS")
        + DECLARATION.len();
    let body = &TYPESCRIPT[start..];
    let end = body.find(')').expect("PROBE_RAYS closes");
    body[..end]
        .split(',')
        .map(str::trim)
        .filter(|value| !value.is_empty())
        .map(|value| value.parse::<f64>().expect("each probe ray is a decimal"))
        .collect()
}

#[test]
fn typescript_and_rust_probe_rays_are_the_same_directions() {
    let typescript = typescript_rays();
    assert_eq!(typescript.len(), PROBE_RAY_FLOATS);
    let rust: Vec<u64> = PROBE_RAYS.iter().map(|value| value.to_bits()).collect();
    let twin: Vec<u64> = typescript.iter().map(|value| value.to_bits()).collect();
    assert_eq!(rust, twin);
}
