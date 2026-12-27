#![doc = include_str!("../README.md")]

pub mod affine;
pub mod constants {
    include!(concat!(env!("OUT_DIR"), "/constants.rs"));
}
pub mod exact;
pub mod identify;
pub mod sorting;
pub mod trig;
pub mod units;
pub mod vec3;
pub mod zeta16;

pub use sorting::{sort, sort_by, sort_by_key};
