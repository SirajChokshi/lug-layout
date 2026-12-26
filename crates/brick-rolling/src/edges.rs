use std::collections::BTreeMap;

use crate::element::Element;

const LARGEST_BIN_GAP: i64 = 2;

#[derive(Clone, Copy, Debug, PartialEq)]
enum Piece {
    Line {
        x: f64,
        z: f64,
        dx: f64,
        dz: f64,
        length: f64,
    },
    Arc {
        cx: f64,
        cz: f64,
        radius: f64,
        start: f64,
        turn: f64,
        length: f64,
    },
}

impl Piece {
    fn of(element: &Element) -> Piece {
        match *element {
            Element::Line { from, to } => {
                let [x, z] = from.mid();
                let [tx, tz] = to.mid();
                let length = ((tx - x) * (tx - x) + (tz - z) * (tz - z)).sqrt();
                let unit = if length > 0.0 { length } else { 1.0 };
                Piece::Line {
                    x,
                    z,
                    dx: (tx - x) / unit,
                    dz: (tz - z) / unit,
                    length,
                }
            }
            Element::Arc {
                centre,
                start,
                radius,
                turn,
                half_turn_tangent,
            } => {
                let [cx, cz] = centre.mid();
                let [sx, sz] = start.mid();
                let radius = radius.mid();
                Piece::Arc {
                    cx,
                    cz,
                    radius,
                    start: libm::atan2(sz, sx),
                    turn,
                    length: 2.0 * radius * libm::atan(half_turn_tangent.mid()),
                }
            }
        }
    }

    fn length(&self) -> f64 {
        match *self {
            Piece::Line { length, .. } | Piece::Arc { length, .. } => length,
        }
    }

    fn project(&self, px: f64, pz: f64) -> (f64, f64) {
        match *self {
            Piece::Line { x, z, dx, dz, .. } => {
                let ox = px - x;
                let oz = pz - z;
                (ox * dx + oz * dz, oz * dx - ox * dz)
            }
            Piece::Arc {
                cx,
                cz,
                radius,
                start,
                turn,
                ..
            } => {
                let ox = px - cx;
                let oz = pz - cz;
                let mut swept = turn * (libm::atan2(oz, ox) - start);
                while swept > core::f64::consts::PI {
                    swept -= core::f64::consts::TAU;
                }
                while swept <= -core::f64::consts::PI {
                    swept += core::f64::consts::TAU;
                }
                let distance = (ox * ox + oz * oz).sqrt();
                (radius * swept, turn * (radius - distance))
            }
        }
    }

    fn place(&self, along: f64, across: f64) -> [f64; 2] {
        match *self {
            Piece::Line { x, z, dx, dz, .. } => {
                [x + along * dx - across * dz, z + along * dz + across * dx]
            }
            Piece::Arc {
                cx,
                cz,
                radius,
                start,
                turn,
                ..
            } => {
                let angle = start + turn * along / radius;
                let distance = radius - turn * across;
                [
                    cx + distance * libm::cos(angle),
                    cz + distance * libm::sin(angle),
                ]
            }
        }
    }
}

#[derive(Clone, Debug, PartialEq)]
pub struct Centreline {
    pieces: Vec<Piece>,
    starts: Vec<f64>,
}

impl Centreline {
    pub fn of(elements: &[Element]) -> Centreline {
        let pieces: Vec<Piece> = elements.iter().map(Piece::of).collect();
        let mut starts = Vec::with_capacity(pieces.len());
        let mut along = 0.0;
        for piece in &pieces {
            starts.push(along);
            along += piece.length();
        }
        Centreline { pieces, starts }
    }

    pub fn length(&self) -> f64 {
        self.pieces.iter().map(Piece::length).sum()
    }

    pub fn piece_start(&self, index: usize) -> f64 {
        self.starts.get(index).copied().unwrap_or(0.0)
    }

    pub fn project(&self, x: f64, z: f64) -> Option<(usize, f64, f64)> {
        let last = self.pieces.len().checked_sub(1)?;
        let mut best: Option<(usize, f64, f64, f64)> = None;
        for (index, piece) in self.pieces.iter().enumerate() {
            let (along, across) = piece.project(x, z);
            let before = if index == 0 { f64::NEG_INFINITY } else { 0.0 };
            let after = if index == last {
                f64::INFINITY
            } else {
                piece.length()
            };
            if along < before || along > after {
                continue;
            }
            if best.is_none_or(|(_, _, _, known)| across.abs() < known) {
                best = Some((index, self.starts[index] + along, across, across.abs()));
            }
        }
        best.map(|(index, along, across, _)| (index, along, across))
    }

    pub fn near(
        &self,
        x: f64,
        z: f64,
        margin: f64,
        buffered: bool,
        window: (f64, f64),
        out: &mut Vec<(usize, f64, f64)>,
    ) {
        out.clear();
        let last = self.pieces.len().saturating_sub(1);
        for (index, piece) in self.pieces.iter().enumerate() {
            let after = if index == last && buffered {
                f64::INFINITY
            } else {
                piece.length() + margin
            };
            let before = -margin;
            let start = self.starts[index];
            if start + after < window.0 || start + before > window.1 {
                continue;
            }
            let (along, across) = piece.project(x, z);
            if along >= before && along <= after {
                out.push((index, self.starts[index] + along, across));
            }
        }
    }

    pub fn place(&self, along: f64, across: f64) -> Option<[f64; 2]> {
        let index = self
            .starts
            .iter()
            .rposition(|&start| start <= along)
            .unwrap_or(0);
        let piece = self.pieces.get(index)?;
        Some(piece.place(along - self.starts[index], across))
    }
}

#[derive(Default)]
pub struct Sides {
    bins: BTreeMap<i64, (f64, f64)>,
    width: f64,
}

impl Sides {
    pub fn new(width: f64) -> Sides {
        Sides {
            bins: BTreeMap::new(),
            width,
        }
    }

    pub fn add(&mut self, along: f64, across: f64) {
        let bin = (along / self.width).floor() as i64;
        let entry = self.bins.entry(bin).or_insert((across, across));
        entry.0 = entry.0.min(across);
        entry.1 = entry.1.max(across);
    }

    pub fn segments(&self, centreline: &Centreline, out: &mut Vec<f64>) {
        for pick in [0usize, 1] {
            let mut previous: Option<(i64, [f64; 2])> = None;
            for (&bin, &(right, left)) in &self.bins {
                let across = if pick == 0 { right } else { left };
                if (pick == 0 && across >= 0.0) || (pick == 1 && across <= 0.0) {
                    previous = None;
                    continue;
                }
                let along = (bin as f64 + 0.5) * self.width;
                let Some(point) = centreline.place(along, across) else {
                    continue;
                };
                if let Some((before, from)) = previous {
                    if bin - before <= LARGEST_BIN_GAP {
                        out.extend_from_slice(&[from[0], from[1], point[0], point[1]]);
                    }
                }
                previous = Some((bin, point));
            }
        }
    }
}

pub fn quad_points(quad: &[f64; 8], spacing: f64) -> impl Iterator<Item = [f64; 2]> + '_ {
    (0..4).flat_map(move |corner| {
        let next = (corner + 1) % 4;
        let dx = quad[2 * next] - quad[2 * corner];
        let dz = quad[2 * next + 1] - quad[2 * corner + 1];
        let samples = (((dx * dx + dz * dz).sqrt() / spacing).ceil() as u32).max(1);
        (0..samples).map(move |k| {
            let t = f64::from(k) / f64::from(samples);
            [
                quad[2 * corner] + t * (quad[2 * next] - quad[2 * corner]),
                quad[2 * corner + 1] + t * (quad[2 * next + 1] - quad[2 * corner + 1]),
            ]
        })
    })
}
