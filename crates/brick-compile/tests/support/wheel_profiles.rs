use brick_compile::rolling::RollingSurface;

fn line(axis: usize, at: [i32; 2], bands: &[(i32, i32, [i32; 2])]) -> Vec<RollingSurface> {
    bands
        .iter()
        .map(|&(from, to, radii)| RollingSurface {
            axis,
            at,
            from,
            to,
            radii,
        })
        .collect()
}

pub fn mirrored(
    axis: usize,
    at: [i32; 2],
    outward: &[(i32, i32, [i32; 2])],
) -> Vec<RollingSurface> {
    let mut bands: Vec<(i32, i32, [i32; 2])> = outward.to_vec();
    bands.extend(
        outward
            .iter()
            .map(|&(from, to, [a, b])| (-to, -from, [b, a])),
    );
    line(axis, at, &bands)
}

pub const TRAIN_WHEELSET: [(i32, i32, [i32; 2]); 9] = [
    (672, 704, [464, 464]),
    (672, 720, [100, 100]),
    (672, 832, [38, 38]),
    (704, 744, [464, 336]),
    (744, 832, [336, 328]),
    (784, 832, [100, 100]),
    (832, 856, [40, 40]),
    (856, 896, [40, 0]),
    (0, 672, [40, 40]),
];
