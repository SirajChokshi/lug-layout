use std::collections::{BTreeMap, HashSet};

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Colour {
    pub name: String,
    pub code: u32,
    pub rgb: [u8; 3],
    pub alpha: u8,
}

const OPAQUE: u8 = 255;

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

pub fn parse_ldconfig(source: &str) -> Vec<Colour> {
    source
        .lines()
        .filter_map(|line| {
            let tokens: Vec<&str> = line.split_whitespace().collect();
            if tokens.get(..2) != Some(&["0", "!COLOUR"]) {
                return None;
            }
            Some(Colour {
                name: tokens.get(2)?.to_string(),
                code: value_after(&tokens, "CODE")?.parse().ok()?,
                rgb: parse_hex_rgb(value_after(&tokens, "VALUE")?)?,
                alpha: value_after(&tokens, "ALPHA")
                    .and_then(|a| a.parse().ok())
                    .unwrap_or(OPAQUE),
            })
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
