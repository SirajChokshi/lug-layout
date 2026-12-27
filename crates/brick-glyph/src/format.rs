use crate::{Glyph, GLYPH_MAGIC, PIXELS_PER_STUD, SAMPLES_PER_PIXEL_SIDE};

const NARROW_PALETTE: usize = 1 << 8;
const VARINT_PAYLOAD_BITS: u32 = 7;
const VARINT_MORE: u8 = 0x80;
const VARINT_PAYLOAD: u8 = 0x7f;

fn put_count(out: &mut Vec<u8>, count: usize) {
    out.extend_from_slice(&(count as u32).to_le_bytes());
}

fn put_varint(out: &mut Vec<u8>, mut value: u32) {
    while value > u32::from(VARINT_PAYLOAD) {
        out.push((value as u8 & VARINT_PAYLOAD) | VARINT_MORE);
        value >>= VARINT_PAYLOAD_BITS;
    }
    out.push(value as u8);
}

fn zigzag(value: i32) -> u32 {
    ((value << 1) ^ (value >> 31)) as u32
}

#[derive(PartialEq)]
struct Shown {
    coverage: u8,
    share: u8,
    index: u16,
    blend: u16,
}

impl Glyph {
    fn put_index(&self, out: &mut Vec<u8>, index: u16) {
        if self.colors.len() <= NARROW_PALETTE {
            out.push(index as u8);
        } else {
            out.extend_from_slice(&index.to_le_bytes());
        }
    }

    fn put_pixels(&self, out: &mut Vec<u8>) {
        let pixels: Vec<Shown> = (0..self.coverage.len())
            .map(|at| Shown {
                coverage: self.coverage[at],
                share: self.blend_share[at],
                index: self.color_index[at],
                blend: self.blend_index[at],
            })
            .collect();
        let runs: Vec<&[Shown]> = pixels.chunk_by(|a, b| a == b).collect();
        put_count(out, runs.len());
        for run in runs {
            let shown = &run[0];
            put_varint(out, run.len() as u32 - 1);
            out.push(shown.coverage);
            out.push(shown.share);
            self.put_index(out, shown.index);
            if shown.share > 0 {
                self.put_index(out, shown.blend);
            }
        }
    }

    fn put_drops(&self, out: &mut Vec<u8>) {
        let runs: Vec<&[u16]> = self.drops.chunk_by(|a, b| a == b).collect();
        put_count(out, runs.len());
        let mut before = 0;
        for run in runs {
            let drop = i32::from(run[0]);
            put_varint(out, run.len() as u32 - 1);
            put_varint(out, zigzag(drop - before));
            before = drop;
        }
    }

    pub fn encode(&self) -> Vec<u8> {
        let mut out = Vec::new();
        out.extend_from_slice(GLYPH_MAGIC);
        out.push(PIXELS_PER_STUD as u8);
        out.push(SAMPLES_PER_PIXEL_SIDE as u8);
        for value in self.origin {
            out.extend_from_slice(&value.to_le_bytes());
        }
        out.extend_from_slice(&self.width.to_le_bytes());
        out.extend_from_slice(&self.depth.to_le_bytes());
        out.extend_from_slice(&self.top.to_le_bytes());
        put_count(&mut out, self.colors.len());
        for color in &self.colors {
            out.extend_from_slice(&color.to_le_bytes());
        }
        self.put_pixels(&mut out);
        self.put_drops(&mut out);
        put_count(&mut out, self.outline.len());
        for vertices in &self.outline {
            for value in vertices[0] {
                out.extend_from_slice(&value.to_le_bytes());
            }
            put_count(&mut out, vertices.len());
            for (k, vertex) in vertices.iter().enumerate() {
                let next = vertices[(k + 1) % vertices.len()];
                let axis = k % 2;
                put_varint(
                    &mut out,
                    zigzag(i32::from(next[axis]) - i32::from(vertex[axis])),
                );
            }
        }
        out
    }
}
