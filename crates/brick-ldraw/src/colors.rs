use std::collections::{BTreeMap, HashMap, HashSet};

use crate::model::FileColour;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Finish {
    Chrome,
    Pearlescent,
    Rubber,
    MatteMetallic,
    Metal,
}

impl Finish {
    const KEYWORDS: [(&'static str, Finish); 5] = [
        ("CHROME", Finish::Chrome),
        ("PEARLESCENT", Finish::Pearlescent),
        ("RUBBER", Finish::Rubber),
        ("MATTE_METALLIC", Finish::MatteMetallic),
        ("METAL", Finish::Metal),
    ];

    pub fn name(self) -> &'static str {
        match self {
            Finish::Chrome => "chrome",
            Finish::Pearlescent => "pearlescent",
            Finish::Rubber => "rubber",
            Finish::MatteMetallic => "matteMetallic",
            Finish::Metal => "metal",
        }
    }
}

#[derive(Clone, Debug, PartialEq)]
pub enum MaterialKind {
    Glitter,
    Speckle,
    Fabric(String),
}

#[derive(Clone, Debug, PartialEq)]
pub struct Material {
    pub kind: MaterialKind,
    pub rgb: Option<[u8; 3]>,
    pub alpha: Option<u8>,
    pub luminance: Option<u8>,
    pub fraction: Option<f64>,
    pub vfraction: Option<f64>,
    pub size: Option<f64>,
    pub min_size: Option<f64>,
    pub max_size: Option<f64>,
}

#[derive(Clone, Debug, PartialEq)]
pub struct Colour {
    pub name: String,
    pub code: u32,
    pub rgb: [u8; 3],
    pub alpha: u8,
    pub edge: Option<[u8; 3]>,
    pub finish: Option<Finish>,
    pub luminance: Option<u8>,
    pub material: Option<Material>,
    pub unread_material: Option<String>,
}

const OPAQUE: u8 = 255;
const FIRST_ATTRIBUTE: usize = 3;
const DIRECT_COLOUR_TAG: u32 = 0x0200_0000;
pub const TRANSLUCENT_FILE_COLOURS: std::ops::Range<u32> = 0x0800_0000..0x0900_0000;
pub const FINISHED_FILE_COLOURS: std::ops::Range<u32> = 0x0A00_0000..0x0B00_0000;

pub fn is_translucent_file_colour(code: u32) -> bool {
    TRANSLUCENT_FILE_COLOURS.contains(&code)
}

impl Colour {
    pub fn value(&self) -> ColourValue {
        ColourValue {
            rgb: self.rgb,
            alpha: self.alpha,
        }
    }

    pub fn is_opaque(&self) -> bool {
        self.alpha == OPAQUE
    }

    pub fn is_finished(&self) -> bool {
        self.finish.is_some() || self.luminance.is_some() || self.material.is_some()
    }

    pub fn draws_as_direct_colour(&self) -> bool {
        self.is_opaque() && !self.is_finished()
    }

    pub fn direct_code(&self) -> u32 {
        let [red, green, blue] = self.rgb.map(u32::from);
        DIRECT_COLOUR_TAG | red << 16 | green << 8 | blue
    }
}

pub fn parse_hex_rgb(token: &str) -> Option<[u8; 3]> {
    let hex = token.strip_prefix('#')?;
    if hex.len() != 6 {
        return None;
    }
    let channel = |i: usize| u8::from_str_radix(hex.get(i..i + 2)?, 16).ok();
    Some([channel(0)?, channel(2)?, channel(4)?])
}

fn value_after<'a>(tokens: &[&'a str], key: &str) -> Option<&'a str> {
    let position = tokens.iter().position(|t| *t == key)?;
    tokens.get(position + 1).copied()
}

fn parsed_after<T: std::str::FromStr>(tokens: &[&str], key: &str) -> Option<T> {
    value_after(tokens, key).and_then(|value| value.parse().ok())
}

pub fn translucent_codes(colours: &[Colour]) -> HashSet<u32> {
    colours
        .iter()
        .filter(|colour| colour.alpha < OPAQUE)
        .map(|colour| colour.code)
        .collect()
}

enum Edge {
    Rgb([u8; 3]),
    Code(u32),
}

fn edge_of(tokens: &[&str]) -> Option<Edge> {
    let token = value_after(tokens, "EDGE")?;
    parse_hex_rgb(token)
        .map(Edge::Rgb)
        .or_else(|| token.parse().ok().map(Edge::Code))
}

fn given<T>(tokens: &[&str], key: &str, read: impl Fn(&str) -> Option<T>) -> Option<Option<T>> {
    match tokens.iter().position(|t| *t == key) {
        None => Some(None),
        Some(at) => tokens.get(at + 1).copied().and_then(read).map(Some),
    }
}

fn unit_fraction(value: &str) -> Option<f64> {
    value.parse().ok().filter(|f| (0.0..=1.0).contains(f))
}

fn grain_size(value: &str) -> Option<f64> {
    value
        .parse()
        .ok()
        .filter(|s: &f64| s.is_finite() && *s >= 0.0)
}

fn material_of(tokens: &[&str]) -> Option<Material> {
    let rgb = given(tokens, "VALUE", parse_hex_rgb)?;
    let fraction = given(tokens, "FRACTION", unit_fraction)?;
    let vfraction = given(tokens, "VFRACTION", unit_fraction)?;
    let kind = match *tokens.first()? {
        "GLITTER" if rgb.is_some() && fraction.is_some() && vfraction.is_some() => {
            MaterialKind::Glitter
        }
        "SPECKLE" if rgb.is_some() && fraction.is_some() => MaterialKind::Speckle,
        "FABRIC" => MaterialKind::Fabric(tokens.get(1).copied().unwrap_or_default().to_string()),
        _ => return None,
    };
    Some(Material {
        kind,
        rgb,
        alpha: given(tokens, "ALPHA", |v| v.parse().ok())?,
        luminance: given(tokens, "LUMINANCE", |v| v.parse().ok())?,
        fraction,
        vfraction,
        size: given(tokens, "SIZE", grain_size)?,
        min_size: given(tokens, "MINSIZE", grain_size)?,
        max_size: given(tokens, "MAXSIZE", grain_size)?,
    })
}

fn colour_line(line: &str) -> Option<(Colour, Option<Edge>)> {
    let tokens: Vec<&str> = line.split_whitespace().collect();
    if tokens.get(..2) != Some(&["0", "!COLOUR"]) {
        return None;
    }
    let attributes = tokens.get(FIRST_ATTRIBUTE..).unwrap_or_default();
    let material_at = attributes
        .iter()
        .position(|t| *t == "MATERIAL")
        .unwrap_or(attributes.len());
    let (base, material_tokens) = attributes.split_at(material_at);
    let given_material = material_tokens.get(1..);
    let material = given_material.and_then(material_of);
    let unread_material = match (given_material, &material) {
        (Some(tokens), None) => Some(tokens.join(" ")),
        _ => None,
    };
    let colour = Colour {
        name: tokens.get(2)?.to_string(),
        code: parsed_after(base, "CODE")?,
        rgb: parse_hex_rgb(value_after(base, "VALUE")?)?,
        alpha: parsed_after(base, "ALPHA").unwrap_or(OPAQUE),
        edge: None,
        finish: Finish::KEYWORDS
            .iter()
            .find(|(keyword, _)| base.contains(keyword))
            .map(|&(_, finish)| finish),
        luminance: parsed_after(base, "LUMINANCE"),
        material,
        unread_material,
    };
    Some((colour, edge_of(base)))
}

pub fn parse_colour_definition(line: &str) -> Option<Colour> {
    let (colour, edge) = colour_line(line)?;
    let edge = match edge {
        Some(Edge::Rgb(rgb)) => Some(rgb),
        Some(Edge::Code(_)) | None => None,
    };
    Some(Colour { edge, ..colour })
}

pub fn parse_ldconfig(source: &str) -> Vec<Colour> {
    let parsed: Vec<(Colour, Option<Edge>)> = source.lines().filter_map(colour_line).collect();
    let values: HashMap<u32, [u8; 3]> = parsed
        .iter()
        .map(|(colour, _)| (colour.code, colour.rgb))
        .collect();
    parsed
        .into_iter()
        .map(|(colour, edge)| Colour {
            edge: match edge {
                Some(Edge::Rgb(rgb)) => Some(rgb),
                Some(Edge::Code(code)) => values.get(&code).copied(),
                None => None,
            },
            ..colour
        })
        .collect()
}

const DIRECT_COLOUR: u32 = 0x0200_0000;
const DIRECT_COLOUR_MASK: u32 = 0xff00_0000;
const RGB_MASK: u32 = 0x00ff_ffff;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct ColourValue {
    pub rgb: [u8; 3],
    pub alpha: u8,
}

impl ColourValue {
    pub fn hex(self) -> String {
        format!("#{:02X}{:02X}{:02X}", self.rgb[0], self.rgb[1], self.rgb[2])
    }

    pub fn translucent(self) -> bool {
        self.alpha < OPAQUE
    }

    pub fn over(self, below: ColourValue) -> u32 {
        let alpha = u32::from(self.alpha);
        let channel = |i: usize| {
            (u32::from(self.rgb[i]) * alpha
                + u32::from(below.rgb[i]) * (u32::from(OPAQUE) - alpha)
                + u32::from(OPAQUE) / 2)
                / u32::from(OPAQUE)
        };
        DIRECT_COLOUR | (channel(0) << 16) | (channel(1) << 8) | channel(2)
    }
}

#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct ColourTable {
    values: BTreeMap<u32, ColourValue>,
}

impl ColourTable {
    pub fn new(values: impl IntoIterator<Item = (u32, ColourValue)>) -> Self {
        ColourTable {
            values: values.into_iter().collect(),
        }
    }

    pub fn from_ldconfig(colours: &[Colour]) -> Self {
        ColourTable::new(colours.iter().map(|colour| (colour.code, colour.value())))
    }

    pub fn with_file_colours(&self, file_colours: &[FileColour]) -> Self {
        let mut values = self.values.clone();
        values.extend(
            file_colours
                .iter()
                .map(|used| (used.drawn_as, used.colour.value())),
        );
        ColourTable { values }
    }

    pub fn value(&self, code: u32) -> Option<ColourValue> {
        if code & DIRECT_COLOUR_MASK == DIRECT_COLOUR {
            let rgb = code & RGB_MASK;
            return Some(ColourValue {
                rgb: [(rgb >> 16) as u8, (rgb >> 8) as u8, rgb as u8],
                alpha: OPAQUE,
            });
        }
        self.values.get(&code).copied()
    }

    pub fn translucent(&self, code: u32) -> bool {
        self.value(code).is_some_and(ColourValue::translucent)
    }

    pub fn entries(&self) -> impl Iterator<Item = (u32, ColourValue)> + '_ {
        self.values.iter().map(|(&code, &value)| (code, value))
    }

    pub fn translucent_codes(&self) -> HashSet<u32> {
        self.values
            .iter()
            .filter(|(_, value)| value.translucent())
            .map(|(&code, _)| code)
            .collect()
    }
}

#[cfg(test)]
mod tests {
    use super::parse_hex_rgb;

    #[test]
    fn a_colour_value_that_is_not_ascii_is_no_colour() {
        assert_eq!(parse_hex_rgb("#€€"), None);
        assert_eq!(parse_hex_rgb("#C91A09"), Some([0xC9, 0x1A, 0x09]));
    }
}
