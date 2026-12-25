use brick_math::trig::planar_length;

pub fn segment_distance(a: [f64; 2], b: [f64; 2]) -> f64 {
    let along = [b[0] - a[0], b[1] - a[1]];
    let length = along[0] * along[0] + along[1] * along[1];
    let t = if length == 0.0 {
        0.0
    } else {
        (-(a[0] * along[0] + a[1] * along[1]) / length).clamp(0.0, 1.0)
    };
    planar_length(a[0] + along[0] * t, a[1] + along[1] * t)
}
