use std::cell::RefCell;
use std::collections::HashMap;
use std::env;
use std::fs;
use std::path::PathBuf;
use std::process::ExitCode;

use brick_ldraw::flatten::{Flattener, Triangle};
use brick_ldraw::{Library, Lod};
use brick_math::affine::{Affine, Vec3};
use brick_solid::{mesh, occlusion};

struct Directory {
    root: PathBuf,
    loaded: RefCell<HashMap<String, Option<&'static str>>>,
}

impl Library for Directory {
    fn source(&self, path: &str) -> Option<&str> {
        if let Some(found) = self.loaded.borrow().get(path) {
            return *found;
        }
        let found = fs::read_to_string(self.root.join(path))
            .ok()
            .map(|text| &*Box::leak(text.into_boxed_str()));
        self.loaded.borrow_mut().insert(path.to_string(), found);
        found
    }
}

fn y_up(point: Vec3) -> Vec3 {
    Affine::LDRAW_TO_Y_UP.apply(point).map(|v| v + 0.0)
}

fn main() -> ExitCode {
    let args: Vec<String> = env::args().skip(1).collect();
    let [root, parts @ ..] = args.as_slice() else {
        eprintln!("usage: part_solids <LDraw library directory> <part>...");
        return ExitCode::FAILURE;
    };
    let library = Directory {
        root: PathBuf::from(root),
        loaded: RefCell::default(),
    };
    let mut flattener = Flattener::new(&library, Lod::Standard, &[]);
    for part in parts {
        let flattened = match flattener.resolve(part).map(|path| flattener.flatten(&path)) {
            Some(Ok(flattened)) => flattened,
            _ => {
                println!("{part}: unresolved");
                continue;
            }
        };
        let triangles: Vec<Triangle> = flattened
            .triangles
            .iter()
            .map(|triangle| Triangle {
                points: triangle.points.map(y_up),
                ..triangle.clone()
            })
            .collect();
        let edges: Vec<[Vec3; 2]> = flattened
            .hard_edges
            .iter()
            .map(|edge| edge.map(y_up))
            .collect();
        let built = mesh::build(&triangles, &edges);
        let seen = occlusion::visible_from_above(&triangles)
            .iter()
            .filter(|visible| **visible)
            .count();
        println!(
            "{part}: {} triangles, {seen} seen from above, {} colour groups, bounds {:?}",
            triangles.len(),
            built.groups.len(),
            built.bounds()
        );
    }
    ExitCode::SUCCESS
}
