use brick_compile::vehicle::RailHeadBand;
use serde_json::Value;

pub fn head_band(rail: &Value) -> RailHeadBand {
    let part = rail["part"].as_str().expect("a rail part");
    let head = rail["railHeads"]
        .as_array()
        .expect("rail heads")
        .iter()
        .find(|head| !head["from"].as_str().unwrap_or("-").starts_with('-'))
        .expect("a rail head on the positive side");
    RailHeadBand::from_decimals(
        &format!("ldraw:{part}"),
        head["from"].as_str().expect("a decimal"),
        head["to"].as_str().expect("a decimal"),
    )
    .expect("the rail head reads")
}
