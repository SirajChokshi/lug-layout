use brick_layout::slanted::{
    fold_moved, folded_shift, model_connector, open_connectors, posed, settled_pose, slanted_seat,
    wrapper_shift, SeatPose, SlantedConnector,
};

use crate::lattice::{BAD_POSE, BAD_STAGING};
use crate::state::State;
use crate::volumes::UNKNOWN_VOLUMES_WORLD;

const CONNECTOR_FLOATS: usize = 11;
const SEAT_HEADER_FLOATS: usize = 13;
const NOT_FOUND: i32 = 0;
const FOUND: i32 = 1;
const MODEL_HEADER_FLOATS: usize = 2;
const MATRIX_FLOATS: usize = 12;
const RAW_CONNECTOR_FLOATS: usize = 9;
const PLACED_POSE_FLOATS: usize = 7;
const SETTLE_FLOATS: usize = 10;
const SLANTED_PART_FLOATS: usize = 13;
const WANTED_SHAPE_FLOATS: usize = 2;

thread_local! {
    static JOINT_SCRATCH: std::cell::RefCell<
        Vec<(brick_layout::check::PluginMate, brick_layout::mate_zones::SlantedJoint)>,
    > = const { std::cell::RefCell::new(Vec::new()) };
    static SEAT_HELD: std::cell::RefCell<Vec<SlantedConnector>> = const { std::cell::RefCell::new(Vec::new()) };
    static SEAT_PLACED: std::cell::RefCell<Vec<SlantedConnector>> = const { std::cell::RefCell::new(Vec::new()) };
}

fn slanted_parts_of(floats: &[f64]) -> Option<Vec<brick_layout::slanted_solids::SlantedPart>> {
    let n = *floats.first()? as usize;
    let staged = floats.get(1..1 + n * SLANTED_PART_FLOATS)?;
    Some(
        staged
            .as_chunks::<SLANTED_PART_FLOATS>()
            .0
            .iter()
            .map(|part| {
                let mut matrix = [0.0; MATRIX_FLOATS];
                matrix.copy_from_slice(&part[1..]);
                brick_layout::slanted_solids::SlantedPart {
                    part: part[0] as u32,
                    matrix,
                }
            })
            .collect(),
    )
}

fn connectors_of(floats: &[f64]) -> Option<Vec<SlantedConnector>> {
    floats
        .as_chunks::<CONNECTOR_FLOATS>()
        .0
        .iter()
        .map(
            |&[x, y, z, ax, ay, az, shape, gender, instance, owner, slanted]| {
                [x, y, z, ax, ay, az]
                    .iter()
                    .all(|v| v.is_finite())
                    .then_some(SlantedConnector {
                        origin: [x, y, z],
                        axis: [ax, ay, az],
                        shape: shape as u32,
                        gender: gender as u8,
                        instance: instance as u32,
                        owner: owner as i32,
                        slanted: slanted != 0.0,
                    })
            },
        )
        .collect()
}

impl State {
    pub fn slanted_model(&mut self) -> i32 {
        let floats = &self.floats;
        let Some(&[instances, connectors]) = floats.get(..MODEL_HEADER_FLOATS) else {
            return BAD_STAGING;
        };
        let matrices_end = MODEL_HEADER_FLOATS + instances as usize * MATRIX_FLOATS;
        let raw_end = matrices_end + connectors as usize * RAW_CONNECTOR_FLOATS;
        let (Some(matrices), Some(raw)) = (
            floats.get(MODEL_HEADER_FLOATS..matrices_end),
            floats.get(matrices_end..raw_end),
        ) else {
            return BAD_STAGING;
        };
        let matrices = matrices.as_chunks::<MATRIX_FLOATS>().0;
        let mut all = Vec::with_capacity(connectors as usize);
        for &[instance, x, y, z, ax, ay, az, shape, gender] in
            raw.as_chunks::<RAW_CONNECTOR_FLOATS>().0
        {
            let Some(matrix) = matrices.get(instance as usize) else {
                return BAD_STAGING;
            };
            all.push(model_connector(
                matrix,
                [x, y, z],
                [ax, ay, az],
                shape as u32,
                gender as u8,
                instance as u32,
            ));
        }
        let open = open_connectors(all, self.shapes.all());
        self.floats.clear();
        for c in &open {
            self.floats.extend(c.origin);
            self.floats.extend(c.axis);
            self.floats.extend([
                f64::from(c.shape),
                f64::from(c.gender),
                f64::from(c.instance),
                f64::from(c.owner),
                f64::from(u8::from(c.slanted)),
            ]);
        }
        open.len() as i32
    }

    pub fn slanted_body(&mut self, handle: u32, key: u64, count: usize, staged_len: usize) -> i32 {
        if count == u32::MAX as usize {
            let Some(world) = self.volumes.world_mut(handle) else {
                return UNKNOWN_VOLUMES_WORLD;
            };
            let Some(stored) = world.slanted_connectors(key) else {
                return 0;
            };
            let stored = stored.to_vec();
            self.floats.clear();
            for c in &stored {
                self.floats.extend(c.origin);
                self.floats.extend(c.axis);
                self.floats.extend([
                    f64::from(c.shape),
                    f64::from(c.gender),
                    f64::from(c.instance),
                    f64::from(c.owner),
                    f64::from(u8::from(c.slanted)),
                ]);
            }
            return stored.len() as i32;
        }
        if count == (u32::MAX - 1) as usize {
            let Some(world) = self.volumes.world_mut(handle) else {
                return UNKNOWN_VOLUMES_WORLD;
            };
            let Some(parts) = self.floats.get(..staged_len).and_then(slanted_parts_of) else {
                return BAD_STAGING;
            };
            let _ = world.load_slanted_parts(key, parts);
            return 0;
        }
        let Some(connectors) = count
            .checked_mul(CONNECTOR_FLOATS)
            .and_then(|end| self.floats.get(..end))
            .and_then(connectors_of)
        else {
            return BAD_STAGING;
        };
        let Some(world) = self.volumes.world_mut(handle) else {
            return UNKNOWN_VOLUMES_WORLD;
        };
        let parts_at = count * CONNECTOR_FLOATS;
        let parts = match self.floats.get(parts_at..staged_len) {
            Some(floats) if staged_len > parts_at => {
                let Some(parts) = slanted_parts_of(floats) else {
                    return BAD_STAGING;
                };
                parts
            }
            _ => Vec::new(),
        };
        if world
            .load_slanted(key, connectors, self.shapes.all())
            .is_err()
        {
            return 0;
        }
        let _ = world.load_slanted_parts(key, parts);
        0
    }

    pub fn wanted_shapes(&mut self, handle: u32) -> i32 {
        let Some(world) = self.volumes.world_mut(handle) else {
            return UNKNOWN_VOLUMES_WORLD;
        };
        self.floats.clear();
        for wanted in world.drain_wanted_shapes() {
            self.floats
                .extend([wanted.body as f64, f64::from(wanted.instance)]);
        }
        (self.floats.len() / WANTED_SHAPE_FLOATS) as i32
    }

    pub fn slanted_joints(
        &mut self,
        handle: u32,
        key: u64,
        x: i32,
        z: i32,
        y_plates: i32,
        rot: u32,
    ) -> i32 {
        if rot > 3 {
            return BAD_POSE;
        }
        let shapes = self.shapes.all();
        let Some(world) = self.volumes.world_mut(handle) else {
            return UNKNOWN_VOLUMES_WORLD;
        };
        let mut mates = JOINT_SCRATCH.with_borrow_mut(std::mem::take);
        world.slanted_joints_into(
            brick_layout::bodies::HeldBody {
                body: key,
                pose: brick_layout::volume::VolumePose {
                    x,
                    z,
                    y_plates,
                    rot: rot as u8,
                },
            },
            None,
            shapes,
            &mut mates,
        );
        self.floats.clear();
        for (mate, joint) in &mates {
            self.floats.extend([
                f64::from(mate.held_instance),
                f64::from(mate.owner),
                f64::from(mate.instance),
                f64::from(joint.held_shape),
                f64::from(joint.held_gender),
                f64::from(joint.shape),
                f64::from(joint.gender),
            ]);
        }
        let count = mates.len() as i32;
        JOINT_SCRATCH.with_borrow_mut(|v| *v = mates);
        count
    }

    pub fn slanted_seat(&mut self) -> i32 {
        let floats = &self.floats;
        let Some(&[_, groups, held_rot, reach, rx, ry, rz, dx, dy, dz, handle, key_low, key_high]) =
            floats.get(..SEAT_HEADER_FLOATS)
        else {
            return BAD_STAGING;
        };
        let held_end = SEAT_HEADER_FLOATS;
        let mut held = SEAT_HELD.with_borrow_mut(std::mem::take);
        let mut placed = SEAT_PLACED.with_borrow_mut(std::mem::take);
        held.clear();
        placed.clear();
        let Some(world) = self.volumes.world_mut(handle as u32) else {
            SEAT_HELD.with_borrow_mut(|v| *v = held);
            SEAT_PLACED.with_borrow_mut(|v| *v = placed);
            return UNKNOWN_VOLUMES_WORLD;
        };
        let held_key = crate::state::part_key(key_low as u32, key_high as u32).0;
        let Some(stored_held) = world.slanted_connectors(held_key) else {
            SEAT_HELD.with_borrow_mut(|v| *v = held);
            SEAT_PLACED.with_borrow_mut(|v| *v = placed);
            return NOT_FOUND;
        };
        held.extend_from_slice(stored_held);
        let Some(poses_end) = (groups as usize)
            .checked_mul(PLACED_POSE_FLOATS)
            .and_then(|n| n.checked_add(held_end))
        else {
            return BAD_STAGING;
        };
        let Some(poses) = floats.get(held_end..poses_end) else {
            return BAD_STAGING;
        };
        let Some(&[sx, sy, sz]) = floats.get(poses_end..poses_end + 3) else {
            return BAD_STAGING;
        };
        let source_shift = [sx, sy, sz];
        let ray = [rx, ry, rz, dx, dy, dz];
        let length = ray[3] * ray[3] + ray[4] * ray[4] + ray[5] * ray[5];
        let mut near = false;
        for &[owner, low, high, x, y, z, rot] in poses.as_chunks::<PLACED_POSE_FLOATS>().0 {
            let pose = SeatPose {
                x: x as i32,
                z: z as i32,
                y_plates: (y / f64::from(brick_math::units::PLATE_LDU)).round() as i32,
                rot: rot as u8,
            };
            let key = crate::state::part_key(low as u32, high as u32).0;
            let Some(stored) = world.slanted_connectors(key) else {
                continue;
            };
            for connector in stored {
                let mut at = posed(connector, pose);
                at.owner = owner as i32;
                if at.slanted && !near {
                    let g = [
                        at.origin[0] - ray[0],
                        at.origin[1] - ray[1],
                        at.origin[2] - ray[2],
                    ];
                    let side = [
                        g[1] * ray[5] - g[2] * ray[4],
                        g[2] * ray[3] - g[0] * ray[5],
                        g[0] * ray[4] - g[1] * ray[3],
                    ];
                    let across = side[0] * side[0] + side[1] * side[1] + side[2] * side[2];
                    near = across <= reach * reach * length;
                }
                placed.push(at);
            }
        }
        if !near {
            SEAT_HELD.with_borrow_mut(|v| *v = held);
            SEAT_PLACED.with_borrow_mut(|v| *v = placed);
            return NOT_FOUND;
        }
        if !(0.0..4.0).contains(&held_rot) {
            return BAD_POSE;
        }
        let seat = slanted_seat(
            &held,
            held_rot as u8,
            &placed,
            &ray,
            reach,
            self.shapes.all(),
        );
        SEAT_HELD.with_borrow_mut(|v| *v = held);
        SEAT_PLACED.with_borrow_mut(|v| *v = placed);
        self.floats.clear();
        let Some(seat) = seat else {
            return NOT_FOUND;
        };
        for row in seat.frame.turn {
            self.floats.extend(row);
        }
        self.floats.extend(seat.frame.shift);
        self.floats.extend([
            f64::from(seat.pose.x),
            f64::from(seat.pose.z),
            f64::from(seat.pose.y_plates),
            f64::from(seat.pose.rot),
            f64::from(seat.held_instance),
            f64::from(seat.owner),
            f64::from(seat.placed_instance),
            f64::from(u8::from(seat.wrapped)),
        ]);
        self.floats.extend(wrapper_shift(&seat, source_shift));
        FOUND
    }

    pub fn slanted_settle(&mut self) -> i32 {
        let Some(&[x, z, y_plates, rot, vx, vy, vz, fx, fy, fz]) = self.floats.get(..SETTLE_FLOATS)
        else {
            return BAD_STAGING;
        };
        let variant = [vx, vy, vz];
        let folded = [fx, fy, fz];
        let pose = settled_pose(
            SeatPose {
                x: x as i32,
                z: z as i32,
                y_plates: y_plates as i32,
                rot: rot as u8,
            },
            variant,
            folded,
        );
        let next = folded_shift(variant);
        self.floats.clear();
        self.floats.extend(next);
        self.floats.extend([
            f64::from(pose.x),
            f64::from(pose.z),
            f64::from(pose.y_plates),
            f64::from(pose.rot),
            f64::from(u8::from(fold_moved(next, folded))),
        ]);
        FOUND
    }
}
