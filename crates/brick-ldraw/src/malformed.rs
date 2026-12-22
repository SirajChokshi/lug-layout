use brick_math::identify::IDENTIFY_LDU;

pub const RESOLVABLE_LDU: f64 = IDENTIFY_LDU / f64::EPSILON;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Malformation {
    NonFinite,
    Unparsed,
    Unresolvable,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct MalformedGeometry {
    pub file: String,
    pub malformation: Malformation,
}

pub fn describe_malformed(findings: &[MalformedGeometry]) -> String {
    let described: Vec<String> = findings
        .iter()
        .map(|finding| {
            let what = match finding.malformation {
                Malformation::NonFinite => "a non-finite number",
                Malformation::Unparsed => "a line that does not parse",
                Malformation::Unresolvable => "a position beyond the resolvable range",
            };
            format!("{what} in {}", finding.file)
        })
        .collect();
    format!("malformed geometry: {}", described.join("; "))
}

pub fn non_finite(values: &[f64]) -> bool {
    values.iter().any(|value| !value.is_finite())
}

pub fn unplaceable(values: &[f64]) -> Option<Malformation> {
    if non_finite(values) {
        Some(Malformation::NonFinite)
    } else if values.iter().any(|value| value.abs() > RESOLVABLE_LDU) {
        Some(Malformation::Unresolvable)
    } else {
        None
    }
}

pub fn record(found: &mut Vec<MalformedGeometry>, file: &str, malformation: Malformation) {
    let finding = MalformedGeometry {
        file: file.to_string(),
        malformation,
    };
    if !found.contains(&finding) {
        found.push(finding);
    }
}
