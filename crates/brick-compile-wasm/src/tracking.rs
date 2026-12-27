#![forbid(unsafe_code)]

use std::cell::RefCell;
use std::collections::{BTreeSet, HashMap, HashSet};
use std::rc::Rc;

use brick_ldraw::ldraw::{parse, parse_exact, LdrawFile};
use brick_ldraw::Library;

#[derive(Default)]
pub struct TrackingLibrary {
    key: String,
    files: HashMap<String, String>,
    absent: HashSet<String>,
    requested: RefCell<BTreeSet<String>>,
    parsed: RefCell<HashMap<String, Rc<LdrawFile>>>,
    parsed_exact: RefCell<HashMap<String, Rc<LdrawFile>>>,
    temporary: Vec<String>,
}

impl TrackingLibrary {
    pub fn extend(
        &mut self,
        key: &str,
        files: impl IntoIterator<Item = (String, String)>,
        absent: impl IntoIterator<Item = String>,
    ) {
        if self.key != key {
            *self = TrackingLibrary {
                key: key.to_string(),
                ..TrackingLibrary::default()
            };
        }
        for (path, text) in files {
            if path.starts_with("parts/brr-model-track-") && path.ends_with(".dat") {
                self.temporary.push(path.clone());
            }
            self.files.insert(path, text);
        }
        self.absent.extend(absent);
    }

    fn parsed_once(
        &self,
        files: &RefCell<HashMap<String, Rc<LdrawFile>>>,
        path: &str,
        read: fn(&str) -> LdrawFile,
    ) -> Option<Rc<LdrawFile>> {
        if let Some(file) = files.borrow().get(path) {
            return Some(Rc::clone(file));
        }
        let file = Rc::new(read(self.source(path)?));
        files
            .borrow_mut()
            .insert(path.to_string(), Rc::clone(&file));
        Some(file)
    }

    pub fn release_temporary(&mut self) {
        for path in self.temporary.drain(..) {
            self.files.remove(&path);
            self.parsed.get_mut().remove(&path);
            self.parsed_exact.get_mut().remove(&path);
        }
    }

    pub fn key(&self) -> &str {
        &self.key
    }

    pub fn loaded_paths(&self) -> Vec<String> {
        let mut paths: Vec<String> = self.files.keys().cloned().collect();
        paths.sort();
        paths
    }

    pub fn rebuild_paths(&mut self, donors: &brick_ldraw::ldcad_path::FlexibleDonors) {
        let mut model = String::new();
        let mut names: Vec<(String, String)> = Vec::new();
        let mut by_name: HashMap<String, &String> = HashMap::new();
        for (path, text) in &self.files {
            let name = stored_name(path);
            if let Some((_, base)) = name.rsplit_once('/') {
                by_name.entry(base.to_string()).or_insert(path);
            }
            by_name.insert(name, path);
            for line in text.lines() {
                if let Some(inner) = line.trim_start().strip_prefix("0 FILE ") {
                    by_name
                        .entry(brick_ldraw::ldraw::normalize_reference(inner.trim()))
                        .or_insert(path);
                }
            }
        }
        let mut pending: Vec<&String> = self
            .files
            .iter()
            .filter(|(_, text)| holds_path(text))
            .map(|(path, _)| path)
            .collect();
        let mut chosen: BTreeSet<&String> = BTreeSet::new();
        while let Some(path) = pending.pop() {
            if !chosen.insert(path) {
                continue;
            }
            for reference in references(&self.files[path]) {
                if let Some(&found) = by_name.get(&reference) {
                    pending.push(found);
                }
            }
        }
        for path in chosen {
            let text = &self.files[path];
            let name = path
                .strip_prefix("parts/")
                .or_else(|| path.strip_prefix("p/"))
                .unwrap_or(path);
            model.push_str(&format!("0 FILE {name}\n{text}\n0 NOFILE\n"));
            names.push((path.clone(), name.to_string()));
        }
        if names.is_empty() {
            return;
        }
        let rebuilt = brick_ldraw::model::path_sources(&model, donors);
        for (path, name) in names {
            if let Some(text) = rebuilt.get(&brick_ldraw::ldraw::normalize_reference(&name)) {
                self.files.insert(path.clone(), text.clone());
                self.parsed.borrow_mut().remove(&path);
                self.parsed_exact.borrow_mut().remove(&path);
            }
        }
    }

    #[cfg(feature = "plugins")]
    pub fn holds(&self, path: &str) -> bool {
        self.files.contains_key(path)
    }

    pub fn take_requested(&self) -> Vec<String> {
        std::mem::take(&mut *self.requested.borrow_mut())
            .into_iter()
            .collect()
    }
}

fn stored_name(path: &str) -> String {
    let name = path
        .strip_prefix("parts/")
        .or_else(|| path.strip_prefix("p/"))
        .unwrap_or(path);
    brick_ldraw::ldraw::normalize_reference(name)
}

fn holds_path(text: &str) -> bool {
    text.lines().any(|line| {
        let line = line.trim_start();
        line.contains("!LDCAD CONTENT") && line.contains("[type=path]")
    })
}

fn references(text: &str) -> Vec<String> {
    let mut found = Vec::new();
    for line in text.lines() {
        let line = line.trim();
        if let Some(rest) = line.strip_prefix("1 ") {
            let words: Vec<&str> = rest.split_whitespace().collect();
            if words.len() > 13 {
                found.push(brick_ldraw::ldraw::normalize_reference(
                    &words[13..].join(" "),
                ));
            }
            continue;
        }
        for key in ["[donPart=", "[part="] {
            if let Some(at) = line.find(key) {
                let value = &line[at + key.len()..];
                if let Some(end) = value.find(']') {
                    found.push(brick_ldraw::ldraw::normalize_reference(value[..end].trim()));
                }
            }
        }
    }
    found
}

impl Library for TrackingLibrary {
    fn source(&self, path: &str) -> Option<&str> {
        if let Some(text) = self.files.get(path) {
            return Some(text.as_str());
        }
        if !self.absent.contains(path) {
            self.requested.borrow_mut().insert(path.to_string());
        }
        None
    }

    fn parsed(&self, path: &str) -> Option<Rc<LdrawFile>> {
        self.parsed_once(&self.parsed, path, parse)
    }

    fn parsed_exact(&self, path: &str) -> Option<Rc<LdrawFile>> {
        self.parsed_once(&self.parsed_exact, path, parse_exact)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_stored_path_rebuilds_from_its_embedded_donor_beside_unrelated_files() {
        let mut library = TrackingLibrary::default();
        let path = "0 Ribbon path\n0 !LDCAD CONTENT [type=path] [looped=false]\n0 !LDCAD PATH_POINT [type=bezier] [posOri=-100 0 0 0 -1 0 1 0 0 0 0 1] [prevCPDist=20] [nextCPDist=20]\n0 !LDCAD PATH_POINT [type=bezier] [posOri=100 0 0 0 -1 0 1 0 0 0 0 1] [prevCPDist=20] [nextCPDist=20]\n0 !LDCAD PATH_SKIN [donCol=4] [donPart=brr-custom/382536394968/my-ribbon.dat] [donPlace=deform]\n";
        let donor = "0 Flat ribbon section\n4 16 -8 0 -1 8 0 -1 8 0 1 -8 0 1\n4 16 -8 6 -1 -8 6 1 8 6 1 8 6 -1\n";
        let unrelated = "0 Unrelated plate\n4 16 -10 0 -10 10 0 -10 10 0 10 -10 0 10\n";
        let path_key = "brr-custom/119ec03314a7/my-ribbon-path.ldr";
        let unrelated_key = "parts/my-plate.dat";
        library.extend(
            "k",
            [
                (path_key.to_string(), path.to_string()),
                (
                    "brr-custom/382536394968/my-ribbon.dat".to_string(),
                    donor.to_string(),
                ),
                (unrelated_key.to_string(), unrelated.to_string()),
            ],
            [],
        );
        let as_stored = [library.parsed(path_key), library.parsed_exact(path_key)];
        assert!(as_stored
            .iter()
            .all(|file| file.as_ref().unwrap().lines.is_empty()));
        library.rebuild_paths(&brick_ldraw::ldcad_path::FlexibleDonors::default());
        let rebuilt = library.source(path_key).unwrap();
        let pieces: Vec<&str> = rebuilt
            .lines()
            .filter(|line| line.starts_with("1 "))
            .collect();
        assert!(!pieces.is_empty());
        assert!(pieces
            .iter()
            .all(|line| line.ends_with(r"brr-custom\382536394968\my-ribbon.dat")));
        assert_eq!(
            library.parsed(path_key).unwrap().lines,
            parse(rebuilt).lines
        );
        assert_eq!(
            library.parsed_exact(path_key).unwrap().lines,
            parse_exact(rebuilt).lines
        );
        assert_eq!(library.source(unrelated_key), Some(unrelated));
    }
}
