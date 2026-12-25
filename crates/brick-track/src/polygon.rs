pub const REPRESENTATION_LDU: f64 = 1e-6;
pub const MIN_POLYGON_POINTS: usize = 3;

const HALF_TURNS_IN_FULL: f64 = 2.0;
const HEADINGS: f64 = 16.0;
pub const HEADING_RADIANS: f64 = HALF_TURNS_IN_FULL * core::f64::consts::PI / HEADINGS;

pub fn contains(points: &[f64], x: f64, z: f64) -> bool {
    let count = points.len() / 2;
    let mut sign = 0.0;
    for i in 0..count {
        let j = (i + 1) % count;
        let (ax, az) = (points[2 * i], points[2 * i + 1]);
        let cross = (points[2 * j] - ax) * (z - az) - (points[2 * j + 1] - az) * (x - ax);
        if cross == 0.0 {
            continue;
        }
        let side = cross.signum();
        if sign == 0.0 {
            sign = side;
        } else if side != sign {
            return false;
        }
    }
    count >= MIN_POLYGON_POINTS
}

pub fn rotated(points: &[f64], heading: i32, x: f64, z: f64, out: &mut Vec<f64>) {
    let theta = f64::from(heading) * HEADING_RADIANS;
    let (sin, cos) = if heading == 0 {
        (0.0, 1.0)
    } else {
        brick_math::trig::sincos(theta)
    };
    out.clear();
    for &[px, pz] in points.as_chunks::<2>().0 {
        out.push(x + cos * px - sin * pz);
        out.push(z + sin * px + cos * pz);
    }
}

pub fn plane_hypot(dx: f64, dz: f64) -> f64 {
    let x = dx.abs();
    let z = dz.abs();
    if x == f64::INFINITY {
        return x;
    }
    if z == f64::INFINITY {
        return z;
    }
    if x.is_nan() || z.is_nan() {
        return x + z;
    }
    let largest = if x > z { x } else { z };
    if largest == 0.0 {
        return largest;
    }
    let a = x / largest;
    let b = z / largest;
    (a * a + b * b).sqrt() * largest
}

pub fn outline_box(outline: &[f64]) -> [f64; 4] {
    let mut min_x = f64::INFINITY;
    let mut min_z = f64::INFINITY;
    let mut max_x = f64::NEG_INFINITY;
    let mut max_z = f64::NEG_INFINITY;
    for &[px, pz] in outline.as_chunks::<2>().0 {
        let (x, z) = (px, pz);
        if x < min_x {
            min_x = x;
        }
        if x > max_x {
            max_x = x;
        }
        if z < min_z {
            min_z = z;
        }
        if z > max_z {
            max_z = z;
        }
    }
    [min_x, min_z, max_x, max_z]
}

pub fn boxes_overlap(a: &[f64; 4], ax: f64, az: f64, b: &[f64; 4]) -> bool {
    a[0] + ax < b[2] - REPRESENTATION_LDU
        && b[0] < a[2] + ax - REPRESENTATION_LDU
        && a[1] + az < b[3] - REPRESENTATION_LDU
        && b[1] < a[3] + az - REPRESENTATION_LDU
}

pub fn edge_normals(polygon: &[f64], out: &mut Vec<f64>) {
    let count = polygon.len() / 2;
    for i in 0..count {
        let j = (i + 1) % count;
        let ex = polygon[2 * j] - polygon[2 * i];
        let ez = polygon[2 * j + 1] - polygon[2 * i + 1];
        let length = plane_hypot(ex, ez);
        if length == 0.0 {
            out.push(f64::NAN);
            out.push(f64::NAN);
        } else {
            out.push(-ez / length);
            out.push(ex / length);
        }
    }
}

#[derive(Clone, Copy)]
pub struct Polygon<'a> {
    pub points: &'a [f64],
    pub normals: &'a [f64],
}

fn separated_by_normals(a: Polygon<'_>, ax: f64, az: f64, b: &[f64], bx: f64, bz: f64) -> bool {
    for &[nx, nz] in a.normals.as_chunks::<2>().0 {
        if nx.is_nan() {
            continue;
        }
        let (min_a, max_a) = projected(a.points, ax, az, nx, nz);
        let (min_b, max_b) = projected(b, bx, bz, nx, nz);
        if max_a <= min_b + REPRESENTATION_LDU || max_b <= min_a + REPRESENTATION_LDU {
            return true;
        }
    }
    false
}

fn separated_by_edges_of(a: &[f64], ax: f64, az: f64, b: &[f64], bx: f64, bz: f64) -> bool {
    let count = a.len() / 2;
    for i in 0..count {
        let j = (i + 1) % count;
        let ex = a[2 * j] - a[2 * i];
        let ez = a[2 * j + 1] - a[2 * i + 1];
        let length = plane_hypot(ex, ez);
        if length == 0.0 {
            continue;
        }
        let nx = -ez / length;
        let nz = ex / length;
        let (min_a, max_a) = projected(a, ax, az, nx, nz);
        let (min_b, max_b) = projected(b, bx, bz, nx, nz);
        if max_a <= min_b + REPRESENTATION_LDU || max_b <= min_a + REPRESENTATION_LDU {
            return true;
        }
    }
    false
}

fn projected(polygon: &[f64], dx: f64, dz: f64, nx: f64, nz: f64) -> (f64, f64) {
    let mut min = f64::INFINITY;
    let mut max = f64::NEG_INFINITY;
    for &[px, pz] in polygon.as_chunks::<2>().0 {
        let d = (px + dx) * nx + (pz + dz) * nz;
        if d < min {
            min = d;
        }
        if d > max {
            max = d;
        }
    }
    (min, max)
}

pub fn polygons_overlap(
    a: Polygon<'_>,
    ax: f64,
    az: f64,
    b: Polygon<'_>,
    bx: f64,
    bz: f64,
) -> bool {
    !separated_by_normals(a, ax, az, b.points, bx, bz)
        && !separated_by_normals(b, bx, bz, a.points, ax, az)
}

fn signed_area(polygon: &[f64]) -> f64 {
    let count = polygon.len() / 2;
    let mut twice = 0.0;
    for i in 0..count {
        let j = (i + 1) % count;
        twice += polygon[2 * i] * polygon[2 * j + 1] - polygon[2 * j] * polygon[2 * i + 1];
    }
    twice / 2.0
}

fn clipped_into(polygon: &[f64], a: f64, b: f64, d: f64, out: &mut Vec<f64>) {
    out.clear();
    let count = polygon.len() / 2;
    for i in 0..count {
        let j = (i + 1) % count;
        let px = polygon[2 * i];
        let pz = polygon[2 * i + 1];
        let qx = polygon[2 * j];
        let qz = polygon[2 * j + 1];
        let p_inside = d - (a * px + b * pz);
        let q_inside = d - (a * qx + b * qz);
        if p_inside >= 0.0 {
            out.push(px);
            out.push(pz);
        }
        if (p_inside >= 0.0) != (q_inside >= 0.0) {
            let t = p_inside / (p_inside - q_inside);
            out.push(px + t * (qx - px));
            out.push(pz + t * (qz - pz));
        }
    }
}

pub fn overlaps_outside(
    piece: &[f64],
    other: Polygon<'_>,
    joined: &[f64],
    beyond: &mut Vec<f64>,
) -> bool {
    let count = joined.len() / 2;
    let outward = if signed_area(joined) < 0.0 { -1.0 } else { 1.0 };
    for i in 0..count {
        let j = (i + 1) % count;
        let ax = joined[2 * i];
        let az = joined[2 * i + 1];
        let ex = joined[2 * j] - ax;
        let ez = joined[2 * j + 1] - az;
        let length = plane_hypot(ex, ez);
        if length == 0.0 {
            continue;
        }
        let nx = (outward * ez) / length;
        let nz = (-outward * ex) / length;
        clipped_into(
            piece,
            -nx,
            -nz,
            -(nx * ax + nz * az + REPRESENTATION_LDU),
            beyond,
        );
        if beyond.len() < 2 * MIN_POLYGON_POINTS {
            continue;
        }
        if !separated_by_edges_of(beyond, 0.0, 0.0, other.points, 0.0, 0.0)
            && !separated_by_normals(other, 0.0, 0.0, beyond, 0.0, 0.0)
        {
            return true;
        }
    }
    false
}

#[cfg(test)]
mod tests {
    use super::*;

    const SIDE: f64 = 20.0;
    const SQUARE: [f64; 8] = [0.0, 0.0, SIDE, 0.0, SIDE, SIDE, 0.0, SIDE];

    fn normals_of(points: &[f64]) -> Vec<f64> {
        let mut normals = Vec::new();
        edge_normals(points, &mut normals);
        normals
    }

    fn overlap_at(a: &[f64], b: &[f64], bx: f64) -> bool {
        let (na, nb) = (normals_of(a), normals_of(b));
        let first = Polygon {
            points: a,
            normals: &na,
        };
        let second = Polygon {
            points: b,
            normals: &nb,
        };
        polygons_overlap(first, 0.0, 0.0, second, bx, 0.0)
            && polygons_overlap(second, bx, 0.0, first, 0.0, 0.0)
    }

    #[test]
    fn outlines_that_touch_or_meet_within_representation_error_do_not_overlap() {
        assert!(!overlap_at(&SQUARE, &SQUARE, SIDE));
        assert!(!overlap_at(
            &SQUARE,
            &SQUARE,
            SIDE - REPRESENTATION_LDU / 2.0
        ));
        assert!(overlap_at(
            &SQUARE,
            &SQUARE,
            SIDE - 2.0 * REPRESENTATION_LDU
        ));
        assert!(overlap_at(&SQUARE, &SQUARE, SIDE / 2.0));
        assert!(!overlap_at(&SQUARE, &SQUARE, -SIDE));
    }

    #[test]
    fn a_repeated_point_separates_nothing() {
        let repeated = [0.0, 0.0, SIDE, 0.0, SIDE, 0.0, SIDE, SIDE, 0.0, SIDE];
        let normals = normals_of(&repeated);
        assert!(normals[2].is_nan() && normals[3].is_nan());
        assert!(overlap_at(&repeated, &SQUARE, SIDE / 2.0));
        assert!(!overlap_at(&repeated, &SQUARE, SIDE));
    }

    #[test]
    fn a_diamond_beside_a_square_overlaps_only_past_its_tip() {
        let half = SIDE / 2.0;
        let diamond = [half, 0.0, SIDE, half, half, SIDE, 0.0, half];
        assert!(!overlap_at(&SQUARE, &diamond, SIDE));
        assert!(overlap_at(&SQUARE, &diamond, SIDE - 1.0));
        assert!(!overlap_at(&diamond, &SQUARE, SIDE));
    }

    #[test]
    fn a_piece_overlaps_outside_a_joined_outline_only_where_it_leaves_it() {
        let wide = [
            -SIDE,
            -SIDE,
            2.0 * SIDE,
            -SIDE,
            2.0 * SIDE,
            2.0 * SIDE,
            -SIDE,
            2.0 * SIDE,
        ];
        let other_normals = normals_of(&SQUARE);
        let other = Polygon {
            points: &SQUARE,
            normals: &other_normals,
        };
        let mut beyond = Vec::new();
        let inside = [1.0, 1.0, 19.0, 1.0, 19.0, 19.0, 1.0, 19.0];
        assert!(!overlaps_outside(&inside, other, &wide, &mut beyond));
        assert!(!overlaps_outside(&inside, other, &SQUARE, &mut beyond));
        let leaving = [10.0, 5.0, 30.0, 5.0, 30.0, 15.0, 10.0, 15.0];
        assert!(!overlaps_outside(&leaving, other, &SQUARE, &mut beyond));
        let narrow = [0.0, 0.0, 12.0, 0.0, 12.0, SIDE, 0.0, SIDE];
        assert!(overlaps_outside(&leaving, other, &narrow, &mut beyond));
        let reversed = [0.0, SIDE, 12.0, SIDE, 12.0, 0.0, 0.0, 0.0];
        assert!(overlaps_outside(&leaving, other, &reversed, &mut beyond));
    }
}
