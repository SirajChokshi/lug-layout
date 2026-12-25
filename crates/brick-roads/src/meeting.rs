pub const NAMED_PARTNERS: usize = 8;
pub const UNNAMED_PARTNER: i32 = -1;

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
            self.step_sixteenths[row] = rise_sixteenths as i32;
        } else if f64::from(self.step_sixteenths[row]) != rise_sixteenths {
            self.uneven_steps[row] = true;
        }
    }
}
