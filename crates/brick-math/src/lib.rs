#![doc = include_str!("../README.md")]

pub mod affine;
pub mod constants {
    include!(concat!(env!("OUT_DIR"), "/constants.rs"));
}
pub mod exact;
pub mod identify;
pub mod trig;
pub mod units;
pub mod zeta16;
