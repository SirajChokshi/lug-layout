mod clock;
#[cfg(feature = "plugins")]
mod facts;
#[cfg(not(feature = "plugins"))]
mod facts {
    #[derive(Default)]
    pub struct Remembered;

    pub fn handles(_: &serde_json::Value) -> bool {
        false
    }

    pub fn measure(
        _: &serde_json::Value,
        _: &crate::tracking::TrackingLibrary,
        _: &brick_compile::bake::RecordShelf,
        _: &mut Remembered,
    ) -> Result<serde_json::Value, String> {
        Err("this compiler ships no part facts".to_string())
    }
}
mod connectors;
mod faces;
mod frame;
mod reply;
mod request;
mod session;
#[cfg(test)]
mod session_tests;
mod tracking;
pub mod wire {
    include!(concat!(env!("OUT_DIR"), "/wire.rs"));
}

use std::cell::RefCell;

use session::Session;

const PROTOCOL: u32 = wire::protocol::VERSION;

thread_local! {
    static REQUEST: RefCell<Vec<u8>> = const { RefCell::new(Vec::new()) };
    static RESPONSE: RefCell<Vec<u8>> = const { RefCell::new(Vec::new()) };
    static PANIC: RefCell<String> = const { RefCell::new(String::new()) };
    static SESSION: RefCell<Session> = RefCell::new(Session::default());
}

#[cfg(all(target_arch = "wasm32", target_os = "unknown"))]
mod host {
    #[link(wasm_import_module = "brr")]
    extern "C" {
        fn now() -> f64;
    }

    #[allow(unsafe_code)]
    pub fn now_ms() -> f64 {
        unsafe { now() }
    }

    pub fn keep_panic_messages() {
        static KEPT: std::sync::Once = std::sync::Once::new();
        KEPT.call_once(|| {
            std::panic::set_hook(Box::new(|info| {
                super::PANIC.with_borrow_mut(|message| *message = info.to_string());
            }));
        });
    }
}

#[allow(unsafe_code)]
#[no_mangle]
pub extern "C" fn brr_protocol() -> u32 {
    PROTOCOL
}

#[allow(unsafe_code)]
#[no_mangle]
pub extern "C" fn brr_request(length: usize) -> usize {
    REQUEST.with_borrow_mut(|request| {
        request.clear();
        request.resize(length, 0);
        request.as_mut_ptr() as usize
    })
}

#[allow(unsafe_code)]
#[no_mangle]
pub extern "C" fn brr_call() -> usize {
    #[cfg(all(target_arch = "wasm32", target_os = "unknown"))]
    host::keep_panic_messages();
    PANIC.with_borrow_mut(String::clear);
    let response =
        REQUEST.with_borrow(|request| SESSION.with_borrow_mut(|session| session.handle(request)));
    RESPONSE.with_borrow_mut(|stored| {
        *stored = response;
        stored.len()
    })
}

#[allow(unsafe_code)]
#[no_mangle]
pub extern "C" fn brr_response() -> usize {
    RESPONSE.with_borrow(|response| response.as_ptr() as usize)
}

#[allow(unsafe_code)]
#[no_mangle]
pub extern "C" fn brr_panic_length() -> usize {
    PANIC.with_borrow(String::len)
}

#[allow(unsafe_code)]
#[no_mangle]
pub extern "C" fn brr_panic_message() -> usize {
    PANIC.with_borrow(|message| message.as_ptr() as usize)
}
