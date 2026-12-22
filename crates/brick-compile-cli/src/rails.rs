use brick_compile::vehicle::RailHeadBand;
use serde_json::Value;

use crate::stem;

fn is_positive_decimal(text: &str) -> bool {
    !text.starts_with('-') && text.bytes().any(|digit| (b'1'..=b'9').contains(&digit))
}

pub struct RailHeadText {
    pub rail_part: String,
    pub inner: String,
    pub outer: String,
    pub tightest_curve: Option<f64>,
}

pub fn rail_head_texts(geometry: &Value) -> Result<Vec<RailHeadText>, String> {
    geometry["rails"]
        .as_array()
        .ok_or("geometry.rails must be an array")?
        .iter()
        .map(|rail| {
            let part = rail["part"]
                .as_str()
                .ok_or("rails[].part must be a string")?;
            let heads = rail["railHeads"]
                .as_array()
                .ok_or("rails[].railHeads must be an array")?;
            let text = |head: &Value, end: &str| {
                head[end].as_str().map(str::to_string).ok_or(format!(
                    "rail {part}: railHeads[].{end} must be a decimal string"
                ))
            };
            let outward = heads
                .iter()
                .find(|head| head["from"].as_str().is_some_and(is_positive_decimal))
                .ok_or(format!("rail {part} has no rail head on the +z side"))?;
            let tightest_curve = match &rail["tightestCurveLdu"] {
                Value::Null => None,
                radius => Some(radius.as_f64().ok_or(format!(
                    "rail {part}: tightestCurveLdu must be a number or null"
                ))?),
            };
            Ok(RailHeadText {
                rail_part: format!("ldraw:{}", stem(part)),
                inner: text(outward, "from")?,
                outer: text(outward, "to")?,
                tightest_curve,
            })
        })
        .collect()
}

pub fn rail_heads(texts: &[RailHeadText]) -> Result<Vec<RailHeadBand>, String> {
    texts
        .iter()
        .map(|rail| {
            RailHeadBand::from_decimals(&rail.rail_part, &rail.inner, &rail.outer)?
                .with_tightest_curve(rail.tightest_curve)
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::rail_head_texts;
    use serde_json::json;

    fn rail(heads: serde_json::Value) -> serde_json::Value {
        json!({ "rails": [{ "part": "custom-rail.dat", "railHeads": heads }] })
    }

    #[test]
    fn a_rail_is_read_from_its_head_whose_from_is_a_positive_decimal() {
        let geometry = rail(json!([
            { "from": "-53.1", "to": "-46.9" },
            { "from": "46.9", "to": "53.1" }
        ]));
        let rails = rail_head_texts(&geometry).expect("the rail has a positive head");
        let head = &rails[0];
        assert_eq!(
            (
                head.rail_part.as_str(),
                head.inner.as_str(),
                head.outer.as_str()
            ),
            ("ldraw:custom-rail", "46.9", "53.1")
        );
    }

    #[test]
    fn a_head_above_zero_is_positive_however_small_its_float_would_be() {
        let tiny = format!("0.{}1", "0".repeat(399));
        let geometry = rail(json!([{ "from": tiny, "to": "6.2" }]));
        let rails = rail_head_texts(&geometry).expect("a head above zero is positive");
        assert_eq!(rails[0].inner, tiny);
    }

    #[test]
    fn a_rail_whose_heads_start_at_zero_or_below_is_refused() {
        let geometry = rail(json!([
            { "from": "-53.1", "to": "-46.9" },
            { "from": "0", "to": "6.2" },
            { "from": "0.000", "to": "6.2" }
        ]));
        assert!(rail_head_texts(&geometry).is_err());
    }
}
