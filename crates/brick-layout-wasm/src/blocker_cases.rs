use super::*;

const TOUCHING: f64 = 1e-9;
const CLEARLY: f64 = 1e-2;

fn past(edge: [Point; 2], p: Point) -> f64 {
    let [a, b] = edge;
    (b[0] - a[0]) * (p[1] - a[1]) - (b[1] - a[1]) * (p[0] - a[0])
}

fn doubled_area(outline: &[Point]) -> f64 {
    let Some(&from) = outline.first() else {
        return 0.0;
    };
    (1..outline.len())
        .map(|i| past([from, outline[i - 1]], outline[i]))
        .sum()
}

fn common(a: &[Point], b: &[Point]) -> Outline {
    let mut left = a.to_vec();
    let around = doubled_area(b).signum();
    for i in 0..b.len() {
        let edge = [b[i], b[(i + 1) % b.len()]];
        let mut kept = Vec::new();
        for j in 0..left.len() {
            let [p, q] = [left[j], left[(j + 1) % left.len()]];
            let [from, to] = [p, q].map(|end| past(edge, end) * around);
            if from >= 0.0 {
                kept.push(p);
            }
            if (from >= 0.0) != (to >= 0.0) {
                let t = from / (from - to);
                kept.push([p[0] + t * (q[0] - p[0]), p[1] + t * (q[1] - p[1])]);
            }
        }
        left = kept;
    }
    left
}

fn sure(area: f64) -> Option<bool> {
    match area.abs() {
        small if small < TOUCHING => Some(false),
        large if large > CLEARLY => Some(true),
        _ => None,
    }
}

struct Exempt<'a> {
    joined_in: &'a [Outline],
    joined: &'a [i32],
    passed: Vec<i32>,
}

fn first_blocker(standing: &[Outline], piece: &[Point], exempt: &Exempt<'_>) -> Option<i32> {
    for (id, other) in standing.iter().enumerate() {
        if exempt.passed.contains(&(id as i32)) {
            continue;
        }
        let shared = common(piece, other);
        if !sure(doubled_area(&shared))? {
            continue;
        }
        let mut inside = false;
        for &joined in exempt.joined {
            if let Some(joined) = usize::try_from(joined)
                .ok()
                .and_then(|id| exempt.joined_in.get(id))
            {
                let within = common(&shared, joined);
                let outside = doubled_area(&shared).abs() - doubled_area(&within).abs();
                inside |= !sure(outside)?;
            }
        }
        if !inside {
            return Some(id as i32);
        }
    }
    Some(NONE)
}

pub(super) fn any_blocker(
    random: &mut Random,
    scene: &Scene,
    pieces: &[Piece],
) -> (Ask, Option<i32>) {
    let [clearance, tops] = scene.any_two(random);
    let standing = scene.standing(clearance);
    let beside = odds(random, 4);
    let joined_in = if beside {
        scene.standing(tops)
    } else {
        standing
    };
    let id = |random: &mut Random, of: usize| random.below(of + 2) as i32 - 1;
    let joined: Vec<i32> = (0..2).map(|_| id(random, joined_in.len())).collect();
    let skipped: Vec<i32> = (0..random.below(4))
        .map(|_| id(random, standing.len()))
        .collect();
    let pose = any_pose(random);
    let at = ldu(&pose.at);
    let outline = &pieces[random.below(3)].outline;
    let boxed = odds(random, 2);
    let mut floats = at.to_vec();
    if boxed {
        let ahead = spun(outline, pose.heading, [0.0; 2]);
        floats.extend(outline_box(&flat(&ahead)));
        floats.extend(flat(&ahead));
    } else {
        floats.extend(flat(outline));
    }
    let flags = if boxed { FLAG_BOX } else { 0 } | if beside { FLAG_BESIDE } else { 0 };
    let mut words = vec![flags, 2, skipped.len() as u32];
    words.extend(joined.iter().chain(&skipped).map(|&id| id as u32));
    let passed = if beside {
        Vec::new()
    } else {
        [&joined[..], &skipped[..]].concat()
    };
    let exempt = Exempt {
        joined_in,
        joined: &joined,
        passed,
    };
    let wanted = first_blocker(standing, &spun(outline, pose.heading, at), &exempt);
    let headings = [if boxed { 0 } else { pose.heading }, 0];
    (
        Ask {
            op: OP_BLOCKER,
            clearance,
            tops,
            headings,
            words,
            floats,
            ..Ask::default()
        },
        wanted,
    )
}

pub(super) fn any_covering(random: &mut Random, scene: &Scene) -> (Ask, Option<Vec<u32>>) {
    let [clearance, tops] = scene.any_two(random);
    let standing = scene.standing(clearance);
    let point = match standing.len() {
        count if count > 0 && odds(random, 2) => standing[random.below(count)][random.below(4)],
        _ => [(); 2].map(|()| within(random, 700) + 0.375),
    };
    let mut wanted = Some(Vec::new());
    for (id, outline) in standing.iter().enumerate() {
        let around = doubled_area(outline).signum();
        let edges = (0..outline.len()).map(|i| [outline[i], outline[(i + 1) % outline.len()]]);
        let sides: Vec<f64> = edges.map(|edge| past(edge, point) * around).collect();
        if sides
            .iter()
            .any(|&side| side != 0.0 && side.abs() < CLEARLY)
        {
            wanted = None;
        } else if sides.iter().all(|&side| side >= 0.0) {
            wanted = wanted.map(|ids: Vec<u32>| [ids, vec![id as u32]].concat());
        }
    }
    (
        Ask {
            op: OP_COVERING,
            clearance,
            tops,
            floats: point.to_vec(),
            ..Ask::default()
        },
        wanted,
    )
}
