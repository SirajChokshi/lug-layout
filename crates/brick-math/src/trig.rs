pub fn planar_length(a: f64, b: f64) -> f64 {
    (a * a + b * b).sqrt()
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

pub use libm::{acos, atan, atan2, cos, sin, sincos};
