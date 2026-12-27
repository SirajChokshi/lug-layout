use std::cell::RefCell;
use std::collections::HashSet;
use std::fs;
use std::hash::{DefaultHasher, Hash, Hasher};
use std::path::PathBuf;

use brick_ldraw::flatten::Triangle;
use brick_solid::occlusion::VisibilityCache;

pub struct FileVisibilityCache {
    directory: PathBuf,
    used: RefCell<HashSet<PathBuf>>,
}

fn checksum(bytes: &[u8]) -> u64 {
    let mut hasher = DefaultHasher::new();
    bytes.hash(&mut hasher);
    hasher.finish()
}

fn geometry(triangles: &[Triangle]) -> Vec<u8> {
    let mut bytes = Vec::with_capacity(triangles.len() * 72);
    for triangle in triangles {
        for point in triangle.points {
            for coordinate in point {
                bytes.extend_from_slice(&coordinate.to_bits().to_le_bytes());
            }
        }
    }
    bytes
}

impl FileVisibilityCache {
    pub fn new(directory: PathBuf) -> Self {
        Self {
            directory,
            used: RefCell::new(HashSet::new()),
        }
    }

    fn path(&self, geometry: &[u8]) -> PathBuf {
        self.directory
            .join(format!("{:016x}.visibility", checksum(geometry)))
    }

    pub fn prune(&self) {
        let used = self.used.borrow();
        if let Ok(entries) = fs::read_dir(&self.directory) {
            for entry in entries.flatten() {
                let path = entry.path();
                if path.extension().is_some_and(|e| e == "visibility") && !used.contains(&path) {
                    let _ = fs::remove_file(path);
                }
            }
        }
    }
}

impl VisibilityCache for FileVisibilityCache {
    fn cached(&self, triangles: &[Triangle]) -> Option<Vec<bool>> {
        let geometry = geometry(triangles);
        let path = self.path(&geometry);
        let bytes = fs::read(&path).ok()?;
        let (sum, body) = bytes.split_at_checked(8)?;
        if sum != checksum(body).to_le_bytes() {
            return None;
        }
        let (stored, visible) = body.split_at_checked(geometry.len())?;
        if stored != geometry || visible.len() != triangles.len() {
            return None;
        }
        let visible = visible
            .iter()
            .map(|&v| match v {
                0 => Some(false),
                1 => Some(true),
                _ => None,
            })
            .collect::<Option<Vec<_>>>()?;
        self.used.borrow_mut().insert(path);
        Some(visible)
    }

    fn store(&self, triangles: &[Triangle], visible: &[bool]) {
        let mut body = geometry(triangles);
        let path = self.path(&body);
        body.extend(visible.iter().map(|&v| u8::from(v)));
        let mut bytes = Vec::with_capacity(body.len() + 8);
        bytes.extend_from_slice(&checksum(&body).to_le_bytes());
        bytes.extend_from_slice(&body);
        if fs::create_dir_all(&self.directory).is_err() {
            return;
        }
        let temporary = path.with_extension(format!("{}.tmp", std::process::id()));
        if fs::write(&temporary, bytes).is_ok() && fs::rename(&temporary, &path).is_ok() {
            self.used.borrow_mut().insert(path);
        } else {
            let _ = fs::remove_file(temporary);
        }
    }
}
