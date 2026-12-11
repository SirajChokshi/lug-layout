use brick_compile::colour_json::{hex_rgb, material_json};
use brick_ldraw::colors::{parse_ldconfig, Colour};
use serde_json::{json, Value};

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
