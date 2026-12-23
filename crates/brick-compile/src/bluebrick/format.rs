pub const NEWEST_FORMAT: u32 = 9;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Format {
    version: u32,
}

impl Format {
    pub fn new(version: u32) -> Format {
        Format { version }
    }

    pub fn version(self) -> u32 {
        self.version
    }
}
