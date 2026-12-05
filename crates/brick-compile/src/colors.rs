use std::collections::{BTreeMap, HashMap, HashSet};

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
}

const OPAQUE: u8 = 255;
const FIRST_ATTRIBUTE: usize = 3;

pub fn parse_hex_rgb(token: &str) -> Option<[u8; 3]> {
    let hex = token.strip_prefix('#')?;
    if hex.len() != 6 {
        return None;
    }
    let channel = |i: usize| u8::from_str_radix(&hex[i..i + 2], 16).ok();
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

fn material_of(tokens: &[&str]) -> Option<Material> {
    let kind = match *tokens.first()? {
        "GLITTER" => MaterialKind::Glitter,
        "SPECKLE" => MaterialKind::Speckle,
        "FABRIC" => MaterialKind::Fabric(tokens.get(1).copied().unwrap_or_default().to_string()),
        _ => return None,
    };
    Some(Material {
        kind,
        rgb: value_after(tokens, "VALUE").and_then(parse_hex_rgb),
        alpha: parsed_after(tokens, "ALPHA"),
        luminance: parsed_after(tokens, "LUMINANCE"),
        fraction: parsed_after(tokens, "FRACTION"),
        vfraction: parsed_after(tokens, "VFRACTION"),
        size: parsed_after(tokens, "SIZE"),
        min_size: parsed_after(tokens, "MINSIZE"),
        max_size: parsed_after(tokens, "MAXSIZE"),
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
    let (base, material) = attributes.split_at(material_at);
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
        material: material.get(1..).and_then(material_of),
    };
    Some((colour, edge_of(base)))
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
        ColourTable::new(colours.iter().map(|colour| {
            (
                colour.code,
                ColourValue {
                    rgb: colour.rgb,
                    alpha: colour.alpha,
                },
            )
        }))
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
