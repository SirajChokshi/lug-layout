use brick_ldraw::colors::{Material, MaterialKind};
use serde_json::{json, Value};

pub fn hex_rgb([red, green, blue]: [u8; 3]) -> String {
    format!("#{red:02X}{green:02X}{blue:02X}")
}

pub fn material_json(material: &Material) -> Value {
    let mut out = match &material.kind {
        MaterialKind::Glitter => json!({ "kind": "glitter" }),
        MaterialKind::Speckle => json!({ "kind": "speckle" }),
        MaterialKind::Fabric(fabric) => return json!({ "kind": "fabric", "fabric": fabric }),
    };
    if let Some(rgb) = material.rgb {
        out["rgb"] = json!(hex_rgb(rgb));
    }
    let numbers = [
        ("alpha", material.alpha.map(f64::from)),
        ("luminance", material.luminance.map(f64::from)),
        ("fraction", material.fraction),
        ("vfraction", material.vfraction),
        ("size", material.size),
        ("minSize", material.min_size),
        ("maxSize", material.max_size),
    ];
    for (key, value) in numbers {
        if let Some(value) = value {
            out[key] = json!(value);
        }
    }
    out
}
