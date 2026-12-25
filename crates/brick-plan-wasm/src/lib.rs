use std::cell::RefCell;

use brick_track::run_frame::judge;

pub const PROTOCOL: u32 = 1;
pub const REFUSED: i32 = -1;

thread_local! {
    static FLOATS: RefCell<Vec<f64>> = const { RefCell::new(Vec::new()) };
}

fn reserve(floats: &mut Vec<f64>, length: usize) -> usize {
    if floats.len() < length {
        floats.resize(length, 0.0);
    }
    floats.as_mut_ptr() as usize
}

fn judge_runs(floats: &mut Vec<f64>, length: usize) -> i32 {
    let Some(answer) = floats.get(..length).and_then(judge) else {
        return REFUSED;
    };
    let count = i32::try_from(answer.len()).unwrap_or(REFUSED);
    *floats = answer;
    count
}

#[allow(unsafe_code)]
#[no_mangle]
pub extern "C" fn brr_plan_protocol() -> u32 {
    PROTOCOL
}

#[allow(unsafe_code)]
#[no_mangle]
pub extern "C" fn brr_plan_floats(length: usize) -> usize {
    FLOATS.with_borrow_mut(|floats| reserve(floats, length))
}

#[allow(unsafe_code)]
#[no_mangle]
pub extern "C" fn brr_plan_judge(length: usize) -> i32 {
    FLOATS.with_borrow_mut(|floats| judge_runs(floats, length))
}
