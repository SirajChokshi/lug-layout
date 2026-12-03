use brick_compile::colors::{parse_ldconfig, Colour, Material, MaterialKind};
use serde_json::{json, Value};

fn hex_rgb(rgb: [u8; 3]) -> String {
    format!("#{:02X}{:02X}{:02X}", rgb[0], rgb[1], rgb[2])
}

fn material_json(material: &Material) -> Value {
    let mut out = match &material.kind {
        MaterialKind::Glitter => json!({ "kind": "glitter" }),
        MaterialKind::Speckle => json!({ "kind": "speckle" }),
        MaterialKind::Fabric(fabric) => json!({ "kind": "fabric", "fabric": fabric }),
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

fn color_json(colour: &Colour) -> Result<Value, String> {
    let edge = colour.edge.ok_or_else(|| {
        format!(
            "LDConfig colour {} ({}) has no EDGE that resolves to a colour",
            colour.code, colour.name
        )
    })?;
    let mut out = json!({
        "code": colour.code,
        "name": colour.name,
        "rgb": hex_rgb(colour.rgb),
        "alpha": colour.alpha,
        "edge": hex_rgb(edge),
    });
    if let Some(finish) = colour.finish {
        out["finish"] = json!(finish.name());
    }
    if let Some(luminance) = colour.luminance {
        out["luminance"] = json!(luminance);
    }
    if let Some(material) = &colour.material {
        out["material"] = material_json(material);
    }
    Ok(out)
}

pub fn ldconfig_colors_json(source: &str) -> Result<Vec<Value>, String> {
    parse_ldconfig(source).iter().map(color_json).collect()
}
