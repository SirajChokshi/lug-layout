pub const NAMED_PARTNERS: usize = 8;
pub const UNNAMED_PARTNER: i32 = -1;

pub trait Surroundings {
    fn beside_at(&self, cell_x: i32, cell_z: i32, from_x: i32, from_z: i32) -> Option<(i32, f64)>;
    fn tallest_top(&self, placement: i32) -> f64;
}

#[derive(Clone, Debug, Default, PartialEq)]
pub struct RoadMeeting {
    pub rows: usize,
    pub partner: [i32; NAMED_PARTNERS],
    pub continues: [u32; NAMED_PARTNERS],
    pub level: [u32; NAMED_PARTNERS],
    pub mismatched: [u32; NAMED_PARTNERS],
    pub ends: [u32; NAMED_PARTNERS],
    pub stepped: [u32; NAMED_PARTNERS],
    pub step_sixteenths: [i32; NAMED_PARTNERS],
    pub uneven_steps: [bool; NAMED_PARTNERS],
}

fn int32_of(value: f64) -> i32 {
    if !value.is_finite() {
        return 0;
    }
    let truncated = value.trunc();
    let wrapped = truncated.rem_euclid(4_294_967_296.0);
    if wrapped >= 2_147_483_648.0 {
        (wrapped - 4_294_967_296.0) as i32
    } else {
        wrapped as i32
    }
}

impl RoadMeeting {
    pub fn reset(&mut self) {
        self.rows = 0;
        self.continues = [0; NAMED_PARTNERS];
        self.level = [0; NAMED_PARTNERS];
        self.mismatched = [0; NAMED_PARTNERS];
        self.ends = [0; NAMED_PARTNERS];
        self.stepped = [0; NAMED_PARTNERS];
        self.step_sixteenths = [0; NAMED_PARTNERS];
        self.uneven_steps = [false; NAMED_PARTNERS];
    }

    pub fn row_of(&mut self, partner: i32) -> usize {
        if let Some(row) = self.partner[..self.rows].iter().position(|&p| p == partner) {
            return row;
        }
        if self.rows < NAMED_PARTNERS {
            let row = self.rows;
            self.rows += 1;
            self.partner[row] = partner;
            return row;
        }
        let last = NAMED_PARTNERS - 1;
        self.partner[last] = UNNAMED_PARTNER;
        last
    }

    pub fn step(&mut self, row: usize, rise_sixteenths: f64) {
        let before = self.stepped[row];
        self.stepped[row] = before + 1;
        if before == 0 {
            self.step_sixteenths[row] = int32_of(rise_sixteenths);
        } else if f64::from(self.step_sixteenths[row]) != rise_sixteenths {
            self.uneven_steps[row] = true;
        }
    }

    pub fn mismatched_cells(&self) -> u32 {
        self.mismatched[..self.rows].iter().sum()
    }

    pub fn ended_cells(&self) -> u32 {
        self.ends[..self.rows].iter().sum()
    }
}
