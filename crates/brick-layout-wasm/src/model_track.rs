use brick_math::zeta16::{Pose16, COEFFICIENTS};
use lug_engine::track::model_ends::{
    model_track_ends, pose_words, CatalogPiece, ModelTrackEnds, TrackInstance,
};

use crate::lattice::BAD_STAGING;
use crate::model::{float_words, transforms, Words};
use crate::state::State;

const POSE_WORDS: usize = 2 * COEFFICIENTS + 1;

fn pose_of(words: &[u32]) -> Pose16 {
    let mut position = [0i64; COEFFICIENTS];
    for (k, c) in position.iter_mut().enumerate() {
        *c = (u64::from(words[2 * k]) | u64::from(words[2 * k + 1]) << 32) as i64;
    }
    Pose16::new(position, i64::from(words[2 * COEFFICIENTS] as i32))
}

fn composed(outer: &[f64; 12], inner: &[f64; 12]) -> [f64; 12] {
    let mut out = [0.0; 12];
    for row in 0..3 {
        for column in 0..4 {
            let mut sum = if column == 3 {
                outer[row * 4 + column]
            } else {
                0.0
            };
            for k in 0..3 {
                sum += outer[row * 4 + k] * inner[k * 4 + column];
            }
            out[row * 4 + column] = sum;
        }
    }
    out
}

fn read_catalog(words: &[u32], floats: &[f64]) -> Option<Vec<CatalogPiece>> {
    let mut w = Words::new(words);
    let count = w.count()?;
    let mut pieces = Vec::with_capacity(count);
    for i in 0..count {
        let ends = w.count()?;
        let half_steps = i64::from(w.signed()?);
        let mut connectors = Vec::with_capacity(ends);
        for _ in 0..ends {
            connectors.push(pose_of(w.take(POSE_WORDS)?));
        }
        let frame = floats.get(2 * i..2 * i + 2)?;
        pieces.push(CatalogPiece::new(
            connectors, frame[0], frame[1], half_steps,
        ));
    }
    Some(pieces)
}

fn write_track(out: &mut Vec<u32>, track: &ModelTrackEnds) {
    out.extend_from_slice(&[
        track.pieces.len() as u32,
        track.held.len() as u32,
        track.runs.len() as u32,
        track.open.len() as u32,
        track.uncertified.len() as u32,
    ]);
    for piece in &track.pieces {
        out.extend_from_slice(&[piece.catalog, piece.y_plates as u32, piece.instance as u32]);
        pose_words(&piece.placement, out);
    }
    for held in &track.held {
        out.extend_from_slice(&[
            held.ends.len() as u32,
            held.y_plates as u32,
            held.run as u32,
            held.instance as u32,
        ]);
        for end in &held.ends {
            pose_words(end, out);
        }
    }
    for run in &track.runs {
        for value in [run.origin.x, run.origin.z].into_iter().chain(run.window) {
            float_words(value, out);
        }
        out.push(run.pieces.len() as u32);
        for piece in &run.pieces {
            out.extend_from_slice(&[piece.catalog, piece.y_plates as u32, piece.instance as u32]);
            pose_words(&piece.placement, out);
        }
    }
    for end in &track.open {
        out.extend_from_slice(&[end.y_plates as u32, end.instance as u32, end.connector]);
        pose_words(&end.pose, out);
    }
    for &(source, reason) in &track.uncertified {
        let (origin, subpart) = track.sources[source as usize];
        out.extend_from_slice(&[origin, subpart as u32, reason as u32]);
    }
}

impl State {
    pub(crate) fn model_track_catalog(&mut self) -> i32 {
        match read_catalog(&self.words, &self.floats) {
            Some(catalog) => {
                self.models.track_catalog = catalog;
                0
            }
            None => BAD_STAGING,
        }
    }

    pub(crate) fn model_track(&mut self) -> i32 {
        let mut w = Words::new(&self.words);
        let Some(count) = w.count() else {
            return BAD_STAGING;
        };
        let Some(rows) = count.checked_mul(3).and_then(|n| w.take(n)) else {
            return BAD_STAGING;
        };
        let Some(sub_count) = w.count() else {
            return BAD_STAGING;
        };
        let Some(sub_rows) = sub_count.checked_mul(2).and_then(|n| w.take(n)) else {
            return BAD_STAGING;
        };
        let Some(matrices) = transforms(&self.floats, count) else {
            return BAD_STAGING;
        };
        let Some(bottoms) = self.floats.get(count * 12..count * 13) else {
            return BAD_STAGING;
        };
        let sub_at = count * 13;
        let Some(sub_matrices) = self
            .floats
            .get(sub_at..)
            .and_then(|f| transforms(f, sub_count))
        else {
            return BAD_STAGING;
        };
        let Some(sub_bottoms) = self
            .floats
            .get(sub_at + sub_count * 12..sub_at + sub_count * 13)
        else {
            return BAD_STAGING;
        };
        let subs = sub_rows.as_chunks::<2>().0;
        let mut instances: Vec<TrackInstance> = Vec::with_capacity(count);
        for (i, &[piece, owner, host]) in rows.as_chunks::<3>().0.iter().enumerate() {
            instances.push(TrackInstance {
                piece: piece as i32,
                owner: owner as i32,
                bottom: bottoms[i],
                matrix: matrices[i],
                origin: i as u32,
                subpart: -1,
            });
            for (s, &[sub_host, sub_piece]) in subs.iter().enumerate() {
                if sub_host != host || host == u32::MAX {
                    continue;
                }
                instances.push(TrackInstance {
                    piece: sub_piece as i32,
                    owner: owner as i32,
                    bottom: sub_bottoms[s],
                    matrix: composed(&matrices[i], &sub_matrices[s]),
                    origin: i as u32,
                    subpart: s as i32,
                });
            }
        }
        let track = model_track_ends(&self.models.track_catalog, &instances);
        let mut out = std::mem::take(&mut self.out);
        out.clear();
        write_track(&mut out, &track);
        self.out = out;
        self.models.track_catalog = Vec::new();
        0
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_a_models_track_and_releases_its_catalog() {
        let mut state = State::from_plugins(None);
        state.words = vec![
            1, 2, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 8, 16, 0, 0, 0, 0, 0, 0, 0, 0, 0,
            0, 0, 0, 0, 0, 0, 0, 0, 0,
        ];
        state.floats = vec![0.0, 0.0];
        assert_eq!(state.model_track_catalog(), 0);
        assert_eq!(state.models.track_catalog.len(), 1);
        state.words = vec![1, 0, 0, 0, 0];
        state.floats = vec![
            1.0, 0.0, 0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 0.0, 1.0, 0.0, 0.0,
        ];
        assert_eq!(state.model_track(), 0);
        assert_eq!(state.out[0], 1);
        assert_eq!(state.out[3], 2);
        assert!(state.models.track_catalog.is_empty());
    }
}
