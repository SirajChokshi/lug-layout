use std::cell::RefCell;
use std::collections::{HashMap, HashSet};

use brick_layout::ray_seats::{
    ray_seats, seated_offset, RayConnector, RayMating, RayModel, RayPose, RayQuery, RayTarget,
};

use crate::lattice::BAD_STAGING;
use crate::state::State;

const HEADER: usize = 12;
const CONNECTOR: usize = 6;
const TARGET: usize = 5;
const CACHE_CONNECTORS: usize = 500_000;
const MISSING: i32 = -1000;

#[derive(Default)]
struct Cache {
    models: HashMap<u32, RayModel>,
    connectors: usize,
    needed: HashSet<u32>,
}

thread_local! {
    static CACHE: RefCell<Cache> = RefCell::new(Cache::default());
}

struct Mating<'a> {
    shapes: &'a [brick_connect::SnapShape],
    unmodelled: &'a [bool],
    unknown: bool,
}

impl RayMating for Mating<'_> {
    fn offset(&mut self, male: u16, female: u16) -> Option<f64> {
        let (Some(m), Some(f)) = (
            self.shapes.get(usize::from(male)),
            self.shapes.get(usize::from(female)),
        ) else {
            self.unknown = true;
            return None;
        };
        let unmodelled = !self.unmodelled.is_empty()
            && (self.unmodelled[usize::from(male)] || self.unmodelled[usize::from(female)]);
        if unmodelled || m.twin_profile().family != f.twin_profile().family {
            return None;
        }
        seated_offset(brick_connect::Mate::new(m, f).offsets().ranges())
    }
}

impl State {
    pub fn ray_seats(&mut self, load: u32) -> i32 {
        CACHE.with_borrow_mut(|cache| {
            if load != 0 {
                self.load_ray_model(cache)
            } else {
                self.query_ray_seats(cache)
            }
        })
    }

    fn load_ray_model(&mut self, cache: &mut Cache) -> i32 {
        let Some(&[id, count]) = self.floats.get(..2) else {
            return BAD_STAGING;
        };
        let count = count as usize;
        let Some(data) = count
            .checked_mul(CONNECTOR)
            .and_then(|n| self.floats.get(2..2 + n))
        else {
            return BAD_STAGING;
        };
        let connectors = data
            .as_chunks::<CONNECTOR>()
            .0
            .iter()
            .map(|&[x, y, z, shape, gender, axis]| RayConnector {
                origin: [x as i32, y as i32, z as i32],
                shape: shape as u16,
                gender: gender as u8,
                axis: axis as i32,
            })
            .collect();
        if cache.connectors + count > CACHE_CONNECTORS {
            let needed = &cache.needed;
            cache.models.retain(|id, _| needed.contains(id));
            cache.connectors = cache.models.values().map(|m| m.connectors.len()).sum();
        }
        if let Some(old) = cache.models.insert(id as u32, RayModel::new(connectors)) {
            cache.connectors -= old.connectors.len();
        }
        cache.connectors += count;
        0
    }

    fn query_ray_seats(&mut self, cache: &mut Cache) -> i32 {
        let f = &self.floats;
        let Some(h) = f.get(..HEADER) else {
            return BAD_STAGING;
        };
        let held = h[0] as u32;
        let mut at = HEADER;
        let skip = if h[11] < 0.0 {
            None
        } else {
            let n = h[11] as usize;
            let Some(values) = f.get(at..at + n) else {
                return BAD_STAGING;
            };
            at += n;
            Some(values.iter().map(|&v| v as u16).collect())
        };
        let Some(&count) = f.get(at) else {
            return BAD_STAGING;
        };
        at += 1;
        let Some(data) = (count as usize)
            .checked_mul(TARGET)
            .and_then(|n| f.get(at..at + n))
        else {
            return BAD_STAGING;
        };
        let rows = data.as_chunks::<TARGET>().0;
        let mut missing = Vec::new();
        for id in std::iter::once(held).chain(rows.iter().map(|r| r[0] as u32)) {
            if !cache.models.contains_key(&id) && !missing.contains(&f64::from(id)) {
                missing.push(f64::from(id));
            }
        }
        if !missing.is_empty() {
            cache.needed = std::iter::once(held)
                .chain(rows.iter().map(|r| r[0] as u32))
                .collect();
            let count = missing.len() as i32;
            self.floats.clear();
            self.floats.extend(missing);
            return MISSING - count;
        }
        let query = RayQuery {
            rot: h[1] as i32,
            ray: [h[2], h[3], h[4], h[5], h[6], h[7]],
            front_depth: h[8],
            reach: h[9],
            table_y_plates: h[10],
            skip,
        };
        let targets: Vec<RayTarget<'_>> = rows
            .iter()
            .map(|r| RayTarget {
                model: &cache.models[&(r[0] as u32)],
                pose: RayPose {
                    x: r[1],
                    z: r[2],
                    y_plates: r[3],
                    rot: r[4] as i32,
                },
            })
            .collect();
        let (shapes, unmodelled) = self.models.ray_mating();
        let (shapes, unmodelled) = if shapes.is_empty() {
            (self.shapes.all(), &[][..])
        } else {
            (shapes, unmodelled)
        };
        let mut mating = Mating {
            shapes,
            unmodelled,
            unknown: false,
        };
        let seats = ray_seats(&cache.models[&held], &targets, &query, &mut mating);
        if mating.unknown {
            return BAD_STAGING;
        }
        self.floats.clear();
        for seat in &seats {
            self.floats.push(f64::from(seat.pass));
            self.floats.push(seat.target as f64);
            self.floats.extend(seat.at);
            self.floats.extend(seat.offset);
            self.floats.extend(seat.seat);
        }
        seats.len() as i32
    }
}
