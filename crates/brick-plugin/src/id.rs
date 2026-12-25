use std::fmt;

pub const MAX_ID_BYTES: usize = 32;

#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord, Hash)]
pub struct PluginId(&'static str);

pub const fn is_kebab(text: &str, max_bytes: usize) -> bool {
    let bytes = text.as_bytes();
    if bytes.is_empty() || bytes.len() > max_bytes || !bytes[0].is_ascii_lowercase() {
        return false;
    }
    let mut at = 1;
    while at < bytes.len() {
        let byte = bytes[at];
        if !(byte.is_ascii_lowercase() || byte.is_ascii_digit() || byte == b'-') {
            return false;
        }
        at += 1;
    }
    true
}

impl PluginId {
    pub const fn new(id: &'static str) -> PluginId {
        assert!(
            PluginId::is_valid(id),
            "a plugin id is 1 to 32 bytes: a lowercase letter, then lowercase letters, digits and '-'"
        );
        PluginId(id)
    }

    pub const fn is_valid(id: &str) -> bool {
        is_kebab(id, MAX_ID_BYTES)
    }

    pub const fn as_str(self) -> &'static str {
        self.0
    }
}

impl fmt::Display for PluginId {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(self.0)
    }
}
