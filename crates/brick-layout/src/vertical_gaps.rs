use brick_math::units::{CHUNK_LDU, SIXTEENTHS_PER_LDU, STUD_LDU};
use rustc_hash::FxHashMap;

const HEADER: usize = 6;
const REPRESENTATION_LDU: f64 = 1e-6;
const MAX_CELLS: f64 = 4096.0;

struct Shape<'a> {
    id: f64,
    bottom: f64,
    limit: f64,
    surface: f64,
    strict: bool,
    points: &'a [[f64; 2]],
    bounds: [f64; 4],
}

fn count(value: f64) -> Option<usize> {
    if value.is_finite() && value >= 0.0 && value.fract() == 0.0 && value <= u32::MAX as f64 {
        Some(value as usize)
    } else {
        None
    }
}

fn take<'a>(input: &'a [f64], at: &mut usize, length: usize) -> Option<&'a [f64]> {
    let end = at.checked_add(length)?;
    let part = input.get(*at..end)?;
    *at = end;
    Some(part)
}

fn shapes<'a>(input: &'a [f64], at: &mut usize, count: usize) -> Option<Vec<Shape<'a>>> {
    let mut out = Vec::with_capacity(count.min(input.len() / HEADER));
    for _ in 0..count {
        let head = take(input, at, HEADER)?;
        let points = take(input, at, self::count(head[5])?.checked_mul(2)?)?
            .as_chunks::<2>()
            .0;
        let mut bounds = [
            f64::INFINITY,
            f64::INFINITY,
            f64::NEG_INFINITY,
            f64::NEG_INFINITY,
        ];
        for &[x, z] in points {
            bounds[0] = bounds[0].min(x);
            bounds[1] = bounds[1].min(z);
            bounds[2] = bounds[2].max(x);
            bounds[3] = bounds[3].max(z);
        }
        out.push(Shape {
            id: head[0],
            bottom: head[1],
            limit: head[2],
            surface: head[3],
            strict: head[4] != 0.0,
            points,
            bounds,
        });
    }
    Some(out)
}

fn separated(a: &[[f64; 2]], b: &[[f64; 2]]) -> bool {
    for (i, &[ax, az]) in a.iter().enumerate() {
        let [bx, bz] = a[(i + 1) % a.len()];
        let (ex, ez) = (bx - ax, bz - az);
        let length = (ex * ex + ez * ez).sqrt();
        if length == 0.0 {
            continue;
        }
        let (nx, nz) = (-ez / length, ex / length);
        let project = |points: &[[f64; 2]]| {
            points.iter().fold(
                (f64::INFINITY, f64::NEG_INFINITY),
                |(low, high), &[x, z]| {
                    let p = x * nx + z * nz;
                    (low.min(p), high.max(p))
                },
            )
        };
        let (a_low, a_high) = project(a);
        let (b_low, b_high) = project(b);
        if a_high <= b_low + REPRESENTATION_LDU || b_high <= a_low + REPRESENTATION_LDU {
            return true;
        }
    }
    false
}

fn overlap(a: &Shape<'_>, b: &Shape<'_>) -> bool {
    a.points.len() >= 3
        && b.points.len() >= 3
        && a.bounds[0] < b.bounds[2] - REPRESENTATION_LDU
        && b.bounds[0] < a.bounds[2] - REPRESENTATION_LDU
        && a.bounds[1] < b.bounds[3] - REPRESENTATION_LDU
        && b.bounds[1] < a.bounds[3] - REPRESENTATION_LDU
        && !separated(a.points, b.points)
        && !separated(b.points, a.points)
}

fn cells(bounds: [f64; 4]) -> Option<impl Iterator<Item = (i64, i64)>> {
    let size = f64::from(CHUNK_LDU);
    let x0 = (bounds[0] / size).floor();
    let z0 = (bounds[1] / size).floor();
    let x1 = (bounds[2] / size).floor();
    let z1 = (bounds[3] / size).floor();
    let area = (x1 - x0 + 1.0) * (z1 - z0 + 1.0);
    if !area.is_finite() || area > MAX_CELLS {
        return None;
    }
    Some((x0 as i64..=x1 as i64).flat_map(move |x| (z0 as i64..=z1 as i64).map(move |z| (x, z))))
}

const GRID_HEADER: usize = 9;

fn expanded(input: &[f64], missing: f64) -> Option<Vec<f64>> {
    if input.iter().any(|v| !v.is_finite()) {
        return None;
    }
    let mut at = 0;
    let head = take(input, &mut at, 3)?;
    let upper_count = count(head[0])?;
    let lower_count = count(head[1])?;
    let grid_count = count(head[2])?;
    shapes(input, &mut at, upper_count.checked_add(lower_count)?)?;
    let mut out = vec![head[0], head[1]];
    out.extend_from_slice(&input[3..at]);
    let mut added = 0usize;
    let stud = f64::from(STUD_LDU);
    for _ in 0..grid_count {
        let g = take(input, &mut at, GRID_HEADER)?;
        let columns = count(g[6])?;
        let rows = count(g[7])?;
        let rotation = count(g[3])?;
        let (cos, sin) = match rotation {
            0 => (1.0, 0.0),
            1 => (0.0, 1.0),
            2 => (-1.0, 0.0),
            3 => (0.0, -1.0),
            _ => return None,
        };
        let cells = take(input, &mut at, columns.checked_mul(rows)?.checked_mul(2)?)?;
        let point = |x: f64, z: f64| [g[1] + cos * x + sin * z, g[2] - sin * x + cos * z];
        for row in 0..rows {
            let mut column = 0;
            while column < columns {
                let i = (row * columns + column) * 2;
                if cells[i + 1] != 1.0 || cells[i] == missing {
                    column += 1;
                    continue;
                }
                let top = cells[i];
                let start = column;
                column += 1;
                while column < columns {
                    let j = (row * columns + column) * 2;
                    if cells[j + 1] == 0.0 || cells[j] != top {
                        break;
                    }
                    column += 1;
                }
                let x0 = g[4] + start as f64 * stud;
                let x1 = g[4] + column as f64 * stud;
                let z0 = g[5] + row as f64 * stud;
                let z1 = z0 + stud;
                let height = g[8] + top / f64::from(SIXTEENTHS_PER_LDU);
                out.extend([g[0], height, height, height, 1.0, 4.0]);
                for (x, z) in [(x0, z0), (x1, z0), (x1, z1), (x0, z1)] {
                    out.extend(point(x, z));
                }
                added += 1;
            }
        }
    }
    if at != input.len() {
        return None;
    }
    out[1] = (lower_count + added) as f64;
    Some(out)
}

pub fn vertical_gaps(input: &[f64], missing: f64) -> Option<Vec<f64>> {
    let expanded = expanded(input, missing)?;
    let input = expanded.as_slice();
    if input.iter().any(|v| !v.is_finite()) {
        return None;
    }
    let mut at = 0;
    let head = take(input, &mut at, 2)?;
    let upper_count = count(head[0])?;
    let lower_count = count(head[1])?;
    let upper = shapes(input, &mut at, upper_count)?;
    let lower = shapes(input, &mut at, lower_count)?;
    if at != input.len() {
        return None;
    }
    let mut grid: FxHashMap<(i64, i64), Vec<usize>> = FxHashMap::default();
    let mut large = Vec::new();
    for (i, shape) in lower.iter().enumerate() {
        if shape.points.len() < 3 {
            continue;
        }
        match cells(shape.bounds) {
            Some(range) => {
                for cell in range {
                    grid.entry(cell).or_default().push(i);
                }
            }
            None => large.push(i),
        }
    }
    let mut out = Vec::new();
    let mut candidates = Vec::new();
    for top in &upper {
        candidates.clear();
        match cells(top.bounds) {
            Some(range) => {
                candidates.extend_from_slice(&large);
                for cell in range {
                    if let Some(found) = grid.get(&cell) {
                        candidates.extend_from_slice(found);
                    }
                }
                candidates.sort_unstable();
                candidates.dedup();
            }
            None => candidates.extend(0..lower.len()),
        }
        let mut groups: Vec<(f64, f64, bool)> = Vec::new();
        for &i in &candidates {
            let under = &lower[i];
            if top.id == under.id {
                continue;
            }
            let above = if under.strict {
                top.bottom > under.limit
            } else {
                top.bottom >= under.limit
            };
            let uncertain = !above
                && top.limit > under.bottom
                && (top.bottom > under.bottom
                    || (top.strict
                        && top.limit > under.surface
                        && (under.strict || under.bottom <= top.bottom))
                    || (under.strict && top.bottom == under.limit));
            if (!above && !uncertain) || !overlap(top, under) {
                continue;
            }
            let gap = top.bottom - under.surface;
            match groups.iter_mut().find(|(id, _, _)| *id == under.id) {
                Some((_, known, known_uncertain)) => {
                    if *known_uncertain && !uncertain {
                        *known = gap;
                    } else if *known_uncertain == uncertain {
                        *known = known.min(gap);
                    }
                    *known_uncertain |= uncertain;
                }
                None => groups.push((under.id, gap, uncertain)),
            }
        }
        for (id, gap, uncertain) in groups {
            out.extend([top.id, id, gap, if uncertain { 1.0 } else { 0.0 }]);
        }
    }
    Some(out)
}

#[cfg(test)]
mod tests {
    use super::vertical_gaps;

    fn rect(id: f64, bottom: f64, limit: f64, surface: f64, strict: f64, x: f64) -> Vec<f64> {
        vec![
            id,
            bottom,
            limit,
            surface,
            strict,
            4.0,
            x,
            0.0,
            x + 100.0,
            0.0,
            x + 100.0,
            100.0,
            x,
            100.0,
        ]
    }

    #[test]
    fn measures_each_lower_group_below_an_overlapping_upper_shape() {
        let mut input = vec![1.0, 5.0, 0.0];
        input.extend(rect(7.0, 320.0, 344.0, 344.0, 0.0, 0.0));
        input.extend(rect(0.0, 0.0, 24.0, 24.0, 0.0, 0.0));
        input.extend(rect(1.0, 0.0, 8.0, 8.0, 1.0, 0.0));
        input.extend(rect(1.0, 0.0, 16.0, 16.0, 1.0, 50.0));
        input.extend(rect(2.0, 0.0, 8.0, 8.0, 1.0, 100.0));
        input.extend(rect(3.0, 0.0, 320.0, 320.0, 1.0, 0.0));
        assert_eq!(
            vertical_gaps(&input, f64::NAN),
            Some(vec![
                7.0, 0.0, 296.0, 0.0, 7.0, 1.0, 304.0, 0.0, 7.0, 3.0, 0.0, 1.0
            ])
        );
        assert_eq!(vertical_gaps(&[1.0, 0.0, 0.0], f64::NAN), None);
    }

    #[test]
    fn marks_ramps_and_intersecting_crossings_as_uncertain() {
        let mut input = vec![2.0, 4.0, 0.0];
        input.extend(rect(0.0, 0.0, 80.0, 0.0, 1.0, 0.0));
        input.extend(rect(1.0, 16.0, 40.0, 0.0, 0.0, 200.0));
        input.extend(rect(0.0, 0.0, 80.0, 80.0, 0.0, 0.0));
        input.extend(rect(2.0, 0.0, 24.0, 24.0, 0.0, 0.0));
        input.extend(rect(3.0, 0.0, 24.0, 24.0, 0.0, 200.0));
        input.extend(rect(4.0, 120.0, 144.0, 144.0, 0.0, 0.0));
        assert_eq!(
            vertical_gaps(&input, f64::NAN),
            Some(vec![0.0, 2.0, -24.0, 1.0, 1.0, 3.0, -8.0, 1.0])
        );
    }
}
