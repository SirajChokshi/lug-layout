use crate::affine::{Affine, Vec3};

pub fn ldraw_point_to_y_up(p: Vec3) -> Vec3 {
    Affine::LDRAW_TO_Y_UP.apply(p)
}

pub fn origin(matrix: &Affine) -> Vec3 {
    [matrix.m[3], matrix.m[7], matrix.m[11]]
}

pub fn sub(a: Vec3, b: Vec3) -> Vec3 {
    [a[0] - b[0], a[1] - b[1], a[2] - b[2]]
}

pub fn dot(a: Vec3, b: Vec3) -> f64 {
    a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
}

pub fn cross(a: Vec3, b: Vec3) -> Vec3 {
    [
        a[1] * b[2] - a[2] * b[1],
        a[2] * b[0] - a[0] * b[2],
        a[0] * b[1] - a[1] * b[0],
    ]
}

pub fn norm(v: Vec3) -> f64 {
    dot(v, v).sqrt()
}

pub fn normalized(v: Vec3) -> Vec3 {
    let length = norm(v);
    v.map(|c| c / length)
}

pub fn scale(v: Vec3, s: f64) -> Vec3 {
    [v[0] * s, v[1] * s, v[2] * s]
}

pub fn lerp(a: Vec3, b: Vec3, t: f64) -> Vec3 {
    [
        a[0] + (b[0] - a[0]) * t,
        a[1] + (b[1] - a[1]) * t,
        a[2] + (b[2] - a[2]) * t,
    ]
}

pub fn midpoint(a: Vec3, b: Vec3) -> Vec3 {
    lerp(a, b, 0.5)
}

pub fn axis_unit(axis: usize) -> Vec3 {
    let mut unit = [0.0; 3];
    unit[axis] = 1.0;
    unit
}

pub fn direction_sign(direction: u8) -> i32 {
    if direction.is_multiple_of(2) {
        1
    } else {
        -1
    }
}

pub fn direction_unit(direction: u8) -> Option<Vec3> {
    let axis = usize::from(direction / 2);
    (axis < 3).then(|| scale(axis_unit(axis), f64::from(direction_sign(direction))))
}

pub fn lattice_direction(v: Vec3) -> Option<u8> {
    (0..3).find_map(|axis| {
        let alone = (0..3).all(|other| other == axis || v[other] == 0.0);
        let code = u8::try_from(2 * axis).ok()?;
        if !alone {
            None
        } else if v[axis] == 1.0 {
            Some(code)
        } else if v[axis] == -1.0 {
            Some(code + 1)
        } else {
            None
        }
    })
}

pub fn unit(v: Vec3) -> Option<Vec3> {
    let l = norm(v);
    (l > 0.0).then(|| v.map(|c| c / l))
}

pub fn centroid(points: &[Vec3; 3]) -> Vec3 {
    [0, 1, 2].map(|k| (points[0][k] + points[1][k] + points[2][k]) / 3.0)
}

pub fn planar_distance(a: [f64; 2], b: [f64; 2]) -> f64 {
    let (dx, dy) = (a[0] - b[0], a[1] - b[1]);
    (dx * dx + dy * dy).sqrt()
}
