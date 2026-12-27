use lug_engine::track::ramp_rest::RampScene;

use super::*;

fn studs_under() -> Vec<f64> {
    let [near, far] = [0.5, STRAIGHT - 0.5].map(|along| along * 16.0 * STUD);
    let side = 1.5 * 16.0 * STUD;
    vec![near, -side, near, side, far, -side, far, side]
}

pub(super) fn ramp_kit(pieces: &[Piece]) -> Ask {
    let mut words = vec![pieces.len() as u32, pieces.len() as u32];
    let mut floats = Vec::new();
    for (index, piece) in pieces.iter().enumerate() {
        words.extend([index as u32, u32::from(index != 2)]);
        floats.extend([0.0, 0.0, 0.0, 2.0, 4.0]);
        floats.extend([0.0; COEFFICIENTS]);
        floats.push(8.0);
        floats.extend(piece.step);
        floats.push(f64::from(piece.turn));
        floats.extend(studs_under());
    }
    Ask {
        op: OP_RAMP_KIT,
        words,
        floats,
        ..Ask::default()
    }
}

pub(super) fn any_band(random: &mut Random, scene: &Scene) -> Ask {
    let [clearance, tops] = scene.two_near_armed(random);
    let low = random.below(3) as u32;
    let mut words = vec![low, low + random.below(3) as u32];
    for handle in [clearance, tops] {
        let count = scene.standing(handle).len();
        words.push(count as u32);
        words.extend((0..count).map(|_| random.below(4) as u32));
    }
    words.push(0);
    Ask {
        op: OP_RAMP_BAND,
        clearance,
        tops,
        words,
        floats: vec![0.0],
        ..Ask::default()
    }
}

pub(super) fn any_arming(random: &mut Random, scene: &Scene) -> Ask {
    let bands = scene.ramps.iter().filter(|(_, ask)| ask.op == OP_RAMP_BAND);
    let known: Vec<usize> = bands.map(|(_, ask)| ask.clearance).collect();
    let clearance = match known.len() {
        0 => scene.any_two(random)[0],
        count => known[random.below(count)],
    };
    let words = vec![
        u32::from(!odds(random, 5)),
        random.below(2) as u32,
        2 + random.below(4) as u32,
        1 + random.below(2) as u32,
    ];
    Ask {
        op: OP_RAMP_DRAG,
        clearance,
        tops: clearance,
        words,
        ..Ask::default()
    }
}

pub(super) fn any_ramp_question(random: &mut Random, scene: &Scene) -> Ask {
    let mut pose = any_pose(random);
    let rests = odds(random, 2);
    let mut ask = any_arming(random, scene);
    ask.op = if rests { OP_RAMP_REST } else { OP_RAMP_END };
    ask.headings[0] = pose.heading;
    ask.owners[0] = random.below(6) as i32 - 1;
    ask.words = [3, if rests { 3 } else { 2 }, 3]
        .map(|limit| random.below(limit) as u32)
        .to_vec();
    let bands = scene.ramps.iter().map(|(_, ask)| ask);
    let level: Vec<&Ask> = bands
        .filter(|ask| ask.op == OP_RAMP_BAND && ask.words[0] == ask.words[1])
        .collect();
    if let Some(band) = level.get(random.below(level.len() + 1)) {
        let tops = scene.standing(band.tops);
        if let Some(top) = tops.get(random.below(tops.len() + 1)) {
            let [x, z] = top[random.below(4)];
            pose.at = [0.0; COEFFICIENTS];
            [pose.at[0], pose.at[4]] = [x, z].map(|along| (along / STUD).round());
            ask.clearance = band.clearance;
            ask.words[if rests { 1 } else { 2 }] = band.words[0];
        }
    }
    ask.floats = pose.at.to_vec();
    ask
}

pub(super) fn ramp_scene(ramps: &[(u32, Ask)], pieces: &[Piece]) -> RampScene {
    let mut scene = RampScene::default();
    for (kit, ask) in ramps {
        let word = |at: usize| ask.words[at] as i32;
        let clearance = ask.clearance as u32;
        match ask.op {
            OP_RAMP_KIT => {
                scene.kit = *kit;
                scene.pieces = pieces.iter().map(ramp_piece).collect();
                scene.frame_pieces = (0..pieces.len()).collect();
                scene.frame_enters_low = pieces.iter().map(|piece| piece.turn >= 0).collect();
            }
            OP_RAMP_BAND => {
                let flat_at = 3 + ask.words[2] as usize;
                let listed = |words: &[u32]| words.iter().map(|&word| word as i32).collect();
                scene.bands.push(RampBand {
                    low: word(0),
                    high: word(1),
                    clearance,
                    flat_tops: ask.tops as u32,
                    owners: listed(&ask.words[3..flat_at]),
                    flat_owners: listed(&ask.words[flat_at + 1..ask.words.len() - 1]),
                    seats: Default::default(),
                });
            }
            _ => {
                scene.drag = (word(0) == 1).then_some(RampDrag {
                    kit: *kit,
                    clearance,
                    from: word(1),
                    toward: word(2),
                    rise_per_piece: word(3),
                });
            }
        }
    }
    scene
}

fn ramp_piece(piece: &Piece) -> RampPiece {
    let ends = [([0.0; COEFFICIENTS], 8), (piece.step, piece.turn)];
    RampPiece {
        frame_x: 0.0,
        frame_z: 0.0,
        frame_half_steps: 0,
        ends: ends
            .map(|(position, heading)| RampEnd { position, heading })
            .to_vec(),
        origins: studs_under(),
    }
}

pub(super) fn ramp_answer(state: &State, kit: u32, ask: &Ask) -> i32 {
    let Tracks {
        clearances,
        kits,
        ramps,
        ..
    } = &state.tracks;
    let here_handle = ask.clearance as u32;
    let bands = RampBands {
        scene: ramps,
        kit: get(kits, kit).unwrap(),
        clearances,
        here_handle,
        here: get(clearances, here_handle).unwrap(),
    };
    let pose = RampPose {
        position: ask.floats[..].try_into().unwrap(),
        heading: ask.headings[0] as i32,
    };
    let [piece, second, third] = ask.words[..] else {
        return NONE;
    };
    let covering = &mut Vec::new();
    i32::from(if ask.op == OP_RAMP_REST {
        let owner = bands.owner_of(here_handle, ask.owners[0]);
        bands.rests_on(
            piece as usize,
            pose,
            second as i32,
            third as i32,
            owner,
            covering,
        )
    } else {
        bands.end_seated(
            piece as usize,
            pose,
            second as usize,
            third as i32,
            covering,
        )
    })
}
