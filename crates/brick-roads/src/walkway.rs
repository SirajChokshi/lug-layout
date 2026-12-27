use crate::meeting::RoadMeeting;
use crate::surface::across_x;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) struct Stretch {
    pub side: u8,
    pub line: i32,
    pub partner: i32,
    pub top: i64,
}

impl Stretch {
    pub fn cell(&self, along: i32) -> (i32, i32) {
        if across_x(self.side) {
            (self.line, along)
        } else {
            (along, self.line)
        }
    }
}

#[derive(Clone, Copy)]
enum Passage {
    Continues,
    Runs,
    Stops(usize),
}

#[derive(Clone, Copy)]
struct Site {
    stretch: Stretch,
    along: i32,
    passage: Passage,
}

struct Contact {
    row: usize,
    rise: i64,
    ended: bool,
}

#[derive(Default)]
pub(crate) struct Walkways {
    sites: Vec<Site>,
    contacts: Vec<Contact>,
}

impl Walkways {
    pub fn reset(&mut self) {
        self.sites.clear();
        self.contacts.clear();
    }

    pub fn contact(&mut self, row: usize, rise: i64) -> usize {
        self.contacts.push(Contact {
            row,
            rise,
            ended: false,
        });
        self.contacts.len() - 1
    }

    pub fn continues(&mut self, stretch: Stretch, along: i32) {
        self.sites.push(Site {
            stretch,
            along,
            passage: Passage::Continues,
        });
    }

    pub fn meets(&mut self, stretch: Stretch, along: i32, contact: usize, stops: bool) {
        let passage = if stops {
            Passage::Stops(contact)
        } else {
            Passage::Runs
        };
        self.sites.push(Site {
            stretch,
            along,
            passage,
        });
    }

    pub fn tally(&mut self, carries: impl Fn(&Stretch, i32) -> bool, into: &mut RoadMeeting) {
        self.sites.sort_unstable_by_key(|site| {
            let Stretch {
                side,
                line,
                partner,
                top,
            } = site.stretch;
            (side, line, partner, top, site.along)
        });
        let Walkways { sites, contacts } = self;
        let connected = |a: &Site, b: &Site| {
            a.stretch == b.stretch && (a.along + 1..b.along).all(|along| carries(&a.stretch, along))
        };
        for run in sites.chunk_by(connected) {
            if run
                .iter()
                .any(|site| matches!(site.passage, Passage::Continues))
            {
                continue;
            }
            for site in run {
                if let Passage::Stops(contact) = site.passage {
                    contacts[contact].ended = true;
                }
            }
        }
        for &Contact { row, rise, ended } in contacts.iter() {
            if ended {
                into.ends[row] += 1;
            } else if rise == 0 {
                into.level[row] += 1;
            } else {
                into.step(row, rise as f64);
            }
        }
    }
}
