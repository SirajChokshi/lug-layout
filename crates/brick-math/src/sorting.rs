use core::cmp::Ordering;

const ON_THE_STACK: usize = 32;

trait Rows {
    fn compare(&mut self, left: usize, right: usize) -> Ordering;
    fn swap(&mut self, left: usize, right: usize);
}

struct By<'a, T, F> {
    items: &'a mut [T],
    compare: F,
}

impl<T, F: FnMut(&T, &T) -> Ordering> Rows for By<'_, T, F> {
    fn compare(&mut self, left: usize, right: usize) -> Ordering {
        (self.compare)(&self.items[left], &self.items[right])
    }

    fn swap(&mut self, left: usize, right: usize) {
        self.items.swap(left, right);
    }
}

fn arrange(order: &mut [usize], rows: &mut dyn Rows) {
    for (place, row) in order.iter_mut().enumerate() {
        *row = place;
    }
    order.sort_by(|&left, &right| rows.compare(left, right));
    for start in 0..order.len() {
        let mut place = start;
        loop {
            let from = order[place];
            order[place] = place;
            if from == start {
                break;
            }
            rows.swap(place, from);
            place = from;
        }
    }
}

fn sort_rows(count: usize, rows: &mut dyn Rows) {
    if count < 2 {
        return;
    }
    if count <= ON_THE_STACK {
        arrange(&mut [0; ON_THE_STACK][..count], rows);
    } else {
        arrange(&mut vec![0; count], rows);
    }
}

pub fn sort_by<T>(items: &mut [T], compare: impl FnMut(&T, &T) -> Ordering) {
    sort_rows(items.len(), &mut By { items, compare });
}

pub fn sort_by_key<T, K: Ord>(items: &mut [T], mut key: impl FnMut(&T) -> K) {
    sort_by(items, |left, right| key(left).cmp(&key(right)));
}

pub fn sort<T: Ord>(items: &mut [T]) {
    sort_by(items, T::cmp);
}

#[cfg(test)]
mod tests {
    use super::{sort, sort_by, sort_by_key};

    fn rows(seed: u64, count: usize, keys: u64) -> Vec<(u64, usize)> {
        let mut state = seed;
        (0..count)
            .map(|row| {
                state = state
                    .wrapping_mul(6_364_136_223_846_793_005)
                    .wrapping_add(1_442_695_040_888_963_407);
                ((state >> 33) % keys, row)
            })
            .collect()
    }

    #[test]
    fn sorts_like_the_standard_stable_sort_at_every_length() {
        for count in 0..200 {
            for keys in [1, 2, 7, 1_000_000] {
                let unsorted = rows(count as u64 * 31 + keys, count, keys);
                let mut expected = unsorted.clone();
                expected.sort_by_key(|row| row.0);
                let mut by_key = unsorted.clone();
                sort_by_key(&mut by_key, |row| row.0);
                assert_eq!(by_key, expected, "{count} rows over {keys} keys by key");
                let mut by = unsorted.clone();
                sort_by(&mut by, |left, right| left.0.cmp(&right.0));
                assert_eq!(by, expected, "{count} rows over {keys} keys by comparison");
            }
        }
    }

    #[test]
    fn sorts_whole_values_like_the_standard_sort() {
        let unsorted = rows(5, 500, 40);
        let mut expected = unsorted.clone();
        expected.sort();
        let mut sorted = unsorted;
        sort(&mut sorted);
        assert_eq!(sorted, expected);
    }

    #[test]
    fn moves_values_that_cannot_be_copied() {
        let mut names: Vec<String> = ["slope", "arch", "tile", "axle", "arch"]
            .iter()
            .map(|name| name.to_string())
            .collect();
        sort(&mut names);
        assert_eq!(names, ["arch", "arch", "axle", "slope", "tile"]);
    }
}
