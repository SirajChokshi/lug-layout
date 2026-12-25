use std::collections::HashMap;

use brick_ldraw::Library;

pub struct MemoryLibrary(pub HashMap<String, String>);

impl Library for MemoryLibrary {
    fn source(&self, path: &str) -> Option<&str> {
        self.0.get(path).map(String::as_str)
    }
}
