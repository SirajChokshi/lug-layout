use brick_math::affine::Vec3;

pub const WELD_EPSILON_LDU: f64 = 0.05;

pub type WeldKey = (i64, i64, i64);

pub fn weld_key(p: Vec3) -> WeldKey {
    (
        (p[0] / WELD_EPSILON_LDU).round() as i64,
        (p[1] / WELD_EPSILON_LDU).round() as i64,
        (p[2] / WELD_EPSILON_LDU).round() as i64,
    )
}
