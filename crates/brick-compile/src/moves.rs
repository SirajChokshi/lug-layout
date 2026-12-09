use std::collections::BTreeSet;

use brick_ldraw::exact_tree::normalized_reference;
use brick_ldraw::ldraw;
use brick_ldraw::library::Library;
use brick_ldraw::model::{bake_model, BakedModel};
use brick_math::affine::Affine;

const MOVED_TITLE: &str = "~Moved to";
const INHERIT_COLOR: u32 = 16;
const PART_FOLDER: &str = "parts/";
const PART_EXTENSION: &str = ".dat";

pub fn part_name(reference: &str) -> String {
    let name = normalized_reference(reference);
    match name.strip_suffix(PART_EXTENSION) {
        Some(stem) => stem.to_string(),
        None => name,
    }
}

pub fn renumbers_to(model: &BakedModel) -> Option<String> {
    match model.instances.as_slice() {
        [only]
            if model.loose_geometry.is_empty()
                && model.submodels.is_empty()
                && only.inline.is_none()
                && only.submodel.is_none()
                && only.color == INHERIT_COLOR
                && only.matrix == Affine::IDENTITY =>
        {
            Some(part_name(&only.part))
        }
        _ => None,
    }
}

pub fn moved_to(source: &str) -> Option<String> {
    let title = ldraw::parse(source).header.title;
    let named = part_name(title.strip_prefix(MOVED_TITLE)?);
    let model = bake_model(source).ok()?;
    renumbers_to(&model).filter(|target| *target == named)
}

pub fn moved_target<L: Library>(library: &L, part: &str) -> Option<String> {
    let start = part_name(part);
    let mut seen = BTreeSet::from([start.clone()]);
    let mut current = start.clone();
    while let Some(next) = library
        .source(&format!("{PART_FOLDER}{current}{PART_EXTENSION}"))
        .and_then(moved_to)
    {
        if !seen.insert(next.clone()) {
            return None;
        }
        current = next;
    }
    (current != start).then_some(current)
}
