use std::hash::Hash;

use rustc_hash::FxHashMap;

pub(crate) fn entry_reusing_dead<K: Copy + Eq + Hash, V: PartialEq>(
    entries: &mut FxHashMap<K, V>,
    key: K,
    dead: V,
) -> &mut V {
    if entries.len() == entries.capacity() && !entries.contains_key(&key) {
        entries.retain(|_, value| *value != dead);
    }
    entries.entry(key).or_insert(dead)
}
