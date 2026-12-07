use std::cell::RefCell;
use std::collections::{BTreeMap, HashMap};
use std::env;
use std::fs;
use std::path::PathBuf;
use std::process::ExitCode;

use brick_ldraw::flatten::Flattener;
use brick_ldraw::model::bake_model;
use brick_ldraw::{Library, Lod};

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

fn main() -> ExitCode {
    let mut args = env::args().skip(1);
    let (Some(root), Some(model)) = (args.next(), args.next()) else {
        eprintln!("usage: model_parts <LDraw library directory> <model .ldr or .mpd>");
        return ExitCode::FAILURE;
    };
    let source = match fs::read_to_string(&model) {
        Ok(source) => source,
        Err(e) => {
            eprintln!("{model}: {e}");
            return ExitCode::FAILURE;
        }
    };
    let baked = match bake_model(&source) {
        Ok(baked) => baked,
        Err(e) => {
            eprintln!("{model}: {e}");
            return ExitCode::FAILURE;
        }
    };
    let library = Directory {
        root: PathBuf::from(root),
        loaded: RefCell::default(),
    };
    let mut uses: BTreeMap<&str, usize> = BTreeMap::new();
    for instance in &baked.instances {
        *uses.entry(instance.part.as_str()).or_default() += 1;
    }
    let mut flattener = Flattener::new(&library, Lod::Standard, &[]);
    let (mut triangles, mut unresolved) = (0, 0);
    for (part, count) in &uses {
        match flattener.resolve(part).map(|path| flattener.flatten(&path)) {
            Some(Ok(flattened)) => triangles += flattened.triangles.len() * count,
            _ => unresolved += 1,
        }
    }
    println!(
        "{} placed parts, {} distinct, {triangles} triangles, {unresolved} unresolved",
        baked.instances.len(),
        uses.len()
    );
    ExitCode::SUCCESS
}
