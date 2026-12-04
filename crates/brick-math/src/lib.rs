#![doc = include_str!("../README.md")]

pub mod affine;
pub mod exact;
pub mod identify;
pub mod trig;
pub mod wire {
    include!(concat!(env!("OUT_DIR"), "/wire.rs"));
}
pub mod zeta16;
