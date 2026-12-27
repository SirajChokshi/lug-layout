use brick_geom::top_view::{view_from_above, Triangle, MAX_HEIGHT, MAX_SIDE, SAMPLE_STEP};

struct Placed(Triangle);

impl AsRef<Triangle> for Placed {
    fn as_ref(&self) -> &Triangle {
        &self.0
    }
}

#[test]
fn a_triangle_as_large_as_the_view_allows_stands_at_its_exact_height_along_a_row() {
    let side = MAX_SIDE;
    let fall = side / 4 * 5;
    let far = MAX_HEIGHT - fall;
    let corners = [[0, MAX_HEIGHT, 0], [0, MAX_HEIGHT, side], [side, far, 0]];
    let placed = [Placed(Triangle {
        corners,
        clear: false,
    })];
    let mut looked = 0;
    view_from_above(&placed, [64, 64], |tile| {
        for column in 0..61 {
            let x = column as i64 * SAMPLE_STEP + SAMPLE_STEP / 2;
            let expected = (MAX_HEIGHT * 4 - x * 5).div_euclid(4);
            assert_eq!(tile.highest_along(0, 7, column..column + 4), expected);
            looked += 1;
        }
    });
    assert_eq!(looked, 61);
}
