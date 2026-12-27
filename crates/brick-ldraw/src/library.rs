use std::rc::Rc;

use crate::ldraw::{self, LdrawFile};

pub trait Library {
    fn source(&self, path: &str) -> Option<&str>;

    fn parsed(&self, path: &str) -> Option<Rc<LdrawFile>> {
        self.source(path).map(|text| Rc::new(ldraw::parse(text)))
    }

    fn parsed_exact(&self, path: &str) -> Option<Rc<LdrawFile>> {
        self.source(path)
            .map(|text| Rc::new(ldraw::parse_exact(text)))
    }
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub enum Lod {
    #[default]
    Standard,
    Low,
    Far,
}

pub fn resolve_reference<L: Library + ?Sized>(
    library: &L,
    lod: Lod,
    reference: &str,
) -> Option<String> {
    let reference = ldraw::normalize_reference(reference);
    let low = format!("p/8/{reference}");
    let candidates = [
        (lod != Lod::Standard).then_some(low),
        Some(format!("parts/{reference}")),
        Some(format!("p/{reference}")),
        Some(reference.clone()),
    ];
    candidates
        .into_iter()
        .flatten()
        .find(|path| library.source(path).is_some())
}
