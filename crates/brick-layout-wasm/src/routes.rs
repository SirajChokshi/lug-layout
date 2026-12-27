use lug_engine::rolling::{Follow, Motion, RouteKind, Router, TrackGraph};

use crate::state::State;
use crate::STATE;

pub const UNKNOWN_ROUTES: i32 = -86;
pub const BAD_ROUTES_STAGING: i32 = -87;
pub const UNKNOWN_TRAIN: i32 = -88;
pub const FOLLOW_OFF: i32 = -89;
pub const FOLLOW_TURN: i32 = -94;
pub const MOTION_MANUAL: i32 = 0;
pub const MOTION_RUN: i32 = 1;
pub const MOTION_HOLD: i32 = 2;
pub const MOTION_TURN: i32 = 3;
pub const MOTION_LOST: i32 = 4;
const KIND_LOOP: u32 = 0;
const KIND_SHUTTLE: u32 = 1;
const STOPPED: u32 = 1;

#[derive(Default)]
pub struct Routes {
    routers: Vec<Option<Router>>,
}

impl Routes {
    fn get(&mut self, handle: u32) -> Option<&mut Router> {
        self.routers.get_mut(handle as usize)?.as_mut()
    }
}

fn route_words(router: &Router, train: usize, out: &mut Vec<u32>) {
    out.clear();
    for route in router.routes(train) {
        let bits = route.length.to_bits();
        out.push(match route.kind {
            RouteKind::Loop => KIND_LOOP,
            RouteKind::Shuttle => KIND_SHUTTLE,
        });
        out.push(u32::from(route.behind));
        out.push(bits as u32);
        out.push((bits >> 32) as u32);
        out.push(route.edges.len() as u32);
        out.extend_from_slice(&route.edges);
    }
}

impl State {
    pub fn routes_new(&mut self, edges: usize, successors: usize, trains: usize) -> i32 {
        let Some(words_needed) = edges
            .checked_mul(2)
            .and_then(|n| n.checked_add(1))
            .and_then(|n| n.checked_add(successors))
        else {
            return BAD_ROUTES_STAGING;
        };
        if self.words.len() < words_needed || self.floats.len() < edges {
            return BAD_ROUTES_STAGING;
        }
        let words = &self.words;
        let start = words[..edges + 1].to_vec();
        let list = words[edges + 1..edges + 1 + successors].to_vec();
        let placement = words[edges + 1 + successors..words_needed].to_vec();
        let length = self.floats[..edges].to_vec();
        let Some(graph) = TrackGraph::new(start, list, placement, length) else {
            return BAD_ROUTES_STAGING;
        };
        let router = Some(Router::new(graph, trains));
        let slots = &mut self.routes.routers;
        match slots.iter().position(Option::is_none) {
            Some(free) => {
                slots[free] = router;
                free as i32
            }
            None => {
                slots.push(router);
                (slots.len() - 1) as i32
            }
        }
    }

    pub fn routes_drop(&mut self, handle: u32) {
        if let Some(slot) = self.routes.routers.get_mut(handle as usize) {
            *slot = None;
        }
    }

    pub fn routes_find(&mut self, handle: u32, train: usize, edge: u32) -> i32 {
        let Some(router) = self.routes.get(handle) else {
            return UNKNOWN_ROUTES;
        };
        let Some(found) = router.find(train, edge) else {
            return UNKNOWN_TRAIN;
        };
        let count = found.len() as i32;
        route_words(router, train, &mut self.out);
        count
    }

    pub fn routes_assign(&mut self, handle: u32, train: usize, route: i32, front: u32) -> i32 {
        let Some(router) = self.routes.get(handle) else {
            return UNKNOWN_ROUTES;
        };
        if train >= router.trains() {
            return UNKNOWN_TRAIN;
        }
        let chosen = usize::try_from(route).ok();
        i32::from(router.assign(train, chosen, front))
    }

    pub fn routes_dispatch(&mut self, handle: u32) -> i32 {
        let Some(router) = self.routes.get(handle) else {
            return UNKNOWN_ROUTES;
        };
        let trains = router.trains();
        if self.words.len() < trains {
            return BAD_ROUTES_STAGING;
        }
        let fronts = self.words[..trains].to_vec();
        let Some(router) = self.routes.get(handle) else {
            return UNKNOWN_ROUTES;
        };
        let assigned = router.dispatch(&fronts) as i32;
        self.out.clear();
        for train in 0..trains {
            self.out
                .push(router.chosen(train).map_or(u32::MAX, |c| c as u32));
        }
        assigned
    }

    pub fn routes_follow(&mut self, handle: u32, train: usize, edge: u32) -> i32 {
        let Some(router) = self.routes.get(handle) else {
            return UNKNOWN_ROUTES;
        };
        if train >= router.trains() {
            return UNKNOWN_TRAIN;
        }
        match router.follow(train, edge) {
            Follow::Next(next) => next as i32,
            Follow::Turn => FOLLOW_TURN,
            Follow::Off => FOLLOW_OFF,
        }
    }

    pub fn routes_motion(
        &mut self,
        handle: u32,
        train: usize,
        front: u32,
        offset: f64,
        flags: u32,
    ) -> i32 {
        let Some(router) = self.routes.get(handle) else {
            return UNKNOWN_ROUTES;
        };
        if train >= router.trains() {
            return UNKNOWN_TRAIN;
        }
        match router.motion(train, front, offset, flags & STOPPED != 0) {
            Motion::Manual => MOTION_MANUAL,
            Motion::Run => MOTION_RUN,
            Motion::Hold => MOTION_HOLD,
            Motion::Turn => MOTION_TURN,
            Motion::Lost => MOTION_LOST,
        }
    }

    pub fn routes_turned(&mut self, handle: u32, train: usize, front: u32) -> i32 {
        let Some(router) = self.routes.get(handle) else {
            return UNKNOWN_ROUTES;
        };
        if train >= router.trains() {
            return UNKNOWN_TRAIN;
        }
        router.turned(train, front);
        0
    }
}

#[allow(unsafe_code)]
#[no_mangle]
pub extern "C" fn brr_layout_routes_new(edges: usize, successors: usize, trains: usize) -> i32 {
    STATE.with_borrow_mut(|state| state.routes_new(edges, successors, trains))
}

#[allow(unsafe_code)]
#[no_mangle]
pub extern "C" fn brr_layout_routes_drop(handle: u32) {
    STATE.with_borrow_mut(|state| state.routes_drop(handle));
}

#[allow(unsafe_code)]
#[no_mangle]
pub extern "C" fn brr_layout_routes_find(handle: u32, train: usize, edge: u32) -> i32 {
    STATE.with_borrow_mut(|state| state.routes_find(handle, train, edge))
}

#[allow(unsafe_code)]
#[no_mangle]
pub extern "C" fn brr_layout_routes_assign(
    handle: u32,
    train: usize,
    route: i32,
    front: u32,
) -> i32 {
    STATE.with_borrow_mut(|state| state.routes_assign(handle, train, route, front))
}

#[allow(unsafe_code)]
#[no_mangle]
pub extern "C" fn brr_layout_routes_dispatch(handle: u32) -> i32 {
    STATE.with_borrow_mut(|state| state.routes_dispatch(handle))
}

#[allow(unsafe_code)]
#[no_mangle]
pub extern "C" fn brr_layout_routes_follow(handle: u32, train: usize, edge: u32) -> i32 {
    STATE.with_borrow_mut(|state| state.routes_follow(handle, train, edge))
}

#[allow(unsafe_code)]
#[no_mangle]
pub extern "C" fn brr_layout_routes_motion(
    handle: u32,
    train: usize,
    front: u32,
    offset: f64,
    flags: u32,
) -> i32 {
    STATE.with_borrow_mut(|state| state.routes_motion(handle, train, front, offset, flags))
}

#[allow(unsafe_code)]
#[no_mangle]
pub extern "C" fn brr_layout_routes_turned(handle: u32, train: usize, front: u32) -> i32 {
    STATE.with_borrow_mut(|state| state.routes_turned(handle, train, front))
}
