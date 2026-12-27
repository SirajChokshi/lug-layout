#[derive(Clone, Copy, Debug, Default, PartialEq)]
struct Rect {
    min_x: f64,
    min_z: f64,
    max_x: f64,
    max_z: f64,
}

impl Rect {
    fn shared(self, other: Self) -> f64 {
        let width = self.max_x.min(other.max_x) - self.min_x.max(other.min_x);
        let depth = self.max_z.min(other.max_z) - self.min_z.max(other.min_z);
        if width > 0.0 && depth > 0.0 {
            width * depth
        } else {
            0.0
        }
    }

    fn area(self) -> f64 {
        (self.max_x - self.min_x) * (self.max_z - self.min_z)
    }

    fn finite(self) -> bool {
        [self.min_x, self.min_z, self.max_x, self.max_z]
            .iter()
            .all(|v| v.is_finite())
    }

    fn keeps_more(self, best: Self, held: Self) -> bool {
        let kept = self.shared(held) - best.shared(held);
        kept > 0.0 || (kept == 0.0 && self.area() > best.area())
    }
}

struct Surface {
    rect: Rect,
    group: usize,
    fixed: bool,
}

#[derive(Default)]
struct Group {
    blockers: Vec<Rect>,
    floors: Vec<Rect>,
}

struct Reader<'a> {
    values: std::slice::Iter<'a, f64>,
}

impl Reader<'_> {
    fn value(&mut self) -> Option<f64> {
        self.values.next().copied()
    }

    fn count(&mut self) -> Option<usize> {
        let value = self.value()?;
        if value >= 0.0 && value.fract() == 0.0 && value <= self.values.len() as f64 {
            Some(value as usize)
        } else {
            None
        }
    }

    fn rect(&mut self) -> Option<Rect> {
        Some(Rect {
            min_x: self.value()?,
            min_z: self.value()?,
            max_x: self.value()?,
            max_z: self.value()?,
        })
    }

    fn rects(&mut self) -> Option<Vec<Rect>> {
        let count = self.count()?;
        (0..count).map(|_| self.rect()).collect()
    }
}

fn meets(a_min: f64, a_max: f64, b_min: f64, b_max: f64) -> bool {
    a_min < b_max && b_min < a_max
}

fn stopped_at(fitted: Rect, held: Rect, surface: Rect, blocks: &[Rect]) -> Rect {
    let mut sided = fitted;
    let mut corners = Vec::new();
    for &block in blocks {
        if block.shared(fitted) == 0.0 {
            continue;
        }
        let beside_x = meets(block.min_z, block.max_z, surface.min_z, surface.max_z);
        let beside_z = meets(block.min_x, block.max_x, surface.min_x, surface.max_x);
        if beside_x && block.min_x >= surface.max_x {
            sided.max_x = sided.max_x.min(block.min_x);
        } else if beside_x && block.max_x <= surface.min_x {
            sided.min_x = sided.min_x.max(block.max_x);
        } else if beside_z && block.min_z >= surface.max_z {
            sided.max_z = sided.max_z.min(block.min_z);
        } else if beside_z && block.max_z <= surface.min_z {
            sided.min_z = sided.min_z.max(block.max_z);
        } else if !beside_x && !beside_z {
            corners.push(block);
        }
    }
    let mut stopped = sided;
    for corner in corners {
        if corner.shared(stopped) == 0.0 {
            continue;
        }
        let mut along_x = sided;
        if corner.min_x >= surface.max_x {
            along_x.max_x = sided.max_x.min(corner.min_x);
        } else {
            along_x.min_x = sided.min_x.max(corner.max_x);
        }
        let mut along_z = sided;
        if corner.min_z >= surface.max_z {
            along_z.max_z = sided.max_z.min(corner.min_z);
        } else {
            along_z.min_z = sided.min_z.max(corner.max_z);
        }
        let kept_x = along_x.shared(held);
        let kept_z = along_z.shared(held);
        if kept_x > kept_z || (kept_x == kept_z && along_x.area() >= along_z.area()) {
            stopped.min_x = stopped.min_x.max(along_x.min_x);
            stopped.max_x = stopped.max_x.min(along_x.max_x);
        } else {
            stopped.min_z = stopped.min_z.max(along_z.min_z);
            stopped.max_z = stopped.max_z.min(along_z.max_z);
        }
    }
    stopped
}

fn clear_of(fitted: Rect, held: Rect, surface: Rect, blocker: Rect) -> Option<Rect> {
    if fitted.shared(blocker) == 0.0 {
        return Some(fitted);
    }
    let cuts = [
        Rect {
            max_x: blocker.min_x,
            ..fitted
        },
        Rect {
            min_x: blocker.max_x,
            ..fitted
        },
        Rect {
            max_z: blocker.min_z,
            ..fitted
        },
        Rect {
            min_z: blocker.max_z,
            ..fitted
        },
    ];
    let mut best: Option<Rect> = None;
    for cut in cuts {
        if cut.shared(surface) > 0.0 && best.is_none_or(|b| cut.keeps_more(b, held)) {
            best = Some(cut);
        }
    }
    best
}

fn edges_within(min: f64, max: f64, edges: impl Iterator<Item = f64>) -> Vec<f64> {
    let mut out = vec![min, max];
    out.extend(edges.filter(|&edge| edge > min && edge < max));
    out.sort_by(f64::total_cmp);
    out.dedup();
    out
}

fn inside_floors(fitted: Rect, held: Rect, surface: Rect, floors: &[Rect]) -> Option<Rect> {
    if !floors.iter().any(|floor| floor.shared(surface) > 0.0) {
        return Some(fitted);
    }
    let xs = edges_within(
        fitted.min_x,
        fitted.max_x,
        floors.iter().flat_map(|r| [r.min_x, r.max_x]),
    );
    let zs = edges_within(
        fitted.min_z,
        fitted.max_z,
        floors.iter().flat_map(|r| [r.min_z, r.max_z]),
    );
    let nz = zs.len() - 1;
    let mut open = vec![false; (xs.len() - 1) * nz];
    for (i, x) in xs.windows(2).enumerate() {
        let x = (x[0] + x[1]) / 2.0;
        for (j, z) in zs.windows(2).enumerate() {
            let z = (z[0] + z[1]) / 2.0;
            open[i * nz + j] = floors
                .iter()
                .any(|r| r.min_x <= x && x <= r.max_x && r.min_z <= z && z <= r.max_z);
        }
    }
    if open.iter().all(|&cell| cell) {
        return Some(fitted);
    }
    let mut best: Option<Rect> = None;
    for a in 0..xs.len() - 1 {
        let mut strip = vec![true; nz];
        for b in a + 1..xs.len() {
            for (j, cell) in strip.iter_mut().enumerate() {
                *cell &= open[(b - 1) * nz + j];
            }
            let mut c = 0;
            while c < nz {
                if !strip[c] {
                    c += 1;
                    continue;
                }
                let mut d = c;
                while d < nz && strip[d] {
                    d += 1;
                }
                let candidate = Rect {
                    min_x: xs[a],
                    max_x: xs[b],
                    min_z: zs[c],
                    max_z: zs[d],
                };
                c = d;
                if candidate.shared(surface) > 0.0
                    && best.is_none_or(|b| candidate.keeps_more(b, held))
                {
                    best = Some(candidate);
                }
            }
        }
    }
    best
}

fn fit(surface: Rect, held: Rect, grid: f64, blocks: &[Rect], floors: &[Rect]) -> Option<Rect> {
    let rounded = Rect {
        min_x: (held.min_x / grid).floor() * grid + 0.0,
        min_z: (held.min_z / grid).floor() * grid + 0.0,
        max_x: (held.max_x / grid).ceil() * grid + 0.0,
        max_z: (held.max_z / grid).ceil() * grid + 0.0,
    };
    let mut fitted = stopped_at(
        inside_floors(rounded, held, surface, floors)?,
        held,
        surface,
        blocks,
    );
    for &block in blocks {
        fitted = clear_of(fitted, held, surface, block)?;
    }
    (fitted.shared(surface) > 0.0 && fitted != surface).then_some(fitted)
}

pub fn fit_surfaces(input: &[f64]) -> Option<Vec<f64>> {
    let mut reader = Reader {
        values: input.iter(),
    };
    let grid = reader.value()?;
    if !grid.is_finite() || grid <= 0.0 {
        return None;
    }
    let contents = reader.rects()?;
    let group_count = reader.count()?;
    let mut surfaces = Vec::new();
    let mut groups = Vec::new();
    for group in 0..group_count {
        let count = reader.count()?;
        for _ in 0..count {
            surfaces.push(Surface {
                rect: reader.rect()?,
                group,
                fixed: reader.value()? != 0.0,
            });
        }
        groups.push(Group {
            blockers: reader.rects()?,
            floors: reader.rects()?,
        });
    }
    if reader.value().is_some() {
        return None;
    }
    let mut held: Vec<Option<Rect>> = vec![None; surfaces.len()];
    for content in contents {
        let mut home = None;
        let mut most = 0.0;
        for (index, surface) in surfaces.iter().enumerate() {
            if !surface.rect.finite() {
                continue;
            }
            let shared = content.shared(surface.rect);
            if shared > most {
                home = Some(index);
                most = shared;
            }
        }
        if let Some(index) = home {
            held[index] = Some(match held[index] {
                None => content,
                Some(so) => Rect {
                    min_x: so.min_x.min(content.min_x),
                    min_z: so.min_z.min(content.min_z),
                    max_x: so.max_x.max(content.max_x),
                    max_z: so.max_z.max(content.max_z),
                },
            });
        }
    }
    let mut out = Vec::with_capacity(surfaces.len() * 5);
    let mut blocks = Vec::new();
    for (index, surface) in surfaces.iter().enumerate() {
        let fitted = match held[index] {
            Some(held) if !surface.fixed => {
                blocks.clear();
                blocks.extend(
                    surfaces
                        .iter()
                        .enumerate()
                        .filter(|(other, _)| *other != index)
                        .map(|(_, other)| other.rect),
                );
                blocks.extend_from_slice(&groups[surface.group].blockers);
                fit(
                    surface.rect,
                    held,
                    grid,
                    &blocks,
                    &groups[surface.group].floors,
                )
            }
            _ => None,
        };
        match fitted {
            Some(r) => out.extend_from_slice(&[1.0, r.min_x, r.min_z, r.max_x, r.max_z]),
            None => out.extend_from_slice(&[0.0; 5]),
        }
    }
    Some(out)
}

#[cfg(test)]
mod tests {
    use super::*;

    type R = [f64; 4];

    struct Case {
        name: &'static str,
        surfaces: Vec<R>,
        fixed: bool,
        contents: Vec<R>,
        blockers: Vec<R>,
        floors: Vec<R>,
        other_floors: Vec<R>,
        fitted: Option<R>,
    }

    fn case(name: &'static str, surfaces: Vec<R>, contents: Vec<R>, fitted: Option<R>) -> Case {
        Case {
            name,
            surfaces,
            fixed: false,
            contents,
            blockers: vec![],
            floors: vec![],
            other_floors: vec![],
            fitted,
        }
    }

    fn push(out: &mut Vec<f64>, rects: &[R]) {
        out.push(rects.len() as f64);
        for r in rects {
            out.extend_from_slice(r);
        }
    }

    fn first_fit(c: &Case, reverse: bool) -> Option<R> {
        let mut surfaces = c.surfaces.clone();
        if reverse {
            surfaces.reverse();
        }
        let mut input = vec![160.0];
        push(&mut input, &c.contents);
        let other = !c.other_floors.is_empty();
        input.push(if other { 2.0 } else { 1.0 });
        input.push(surfaces.len() as f64);
        for (i, s) in surfaces.iter().enumerate() {
            let original = if reverse { surfaces.len() - 1 - i } else { i };
            input.extend_from_slice(s);
            input.push(if c.fixed && original == 0 { 1.0 } else { 0.0 });
        }
        push(&mut input, &c.blockers);
        push(&mut input, &c.floors);
        if other {
            input.push(1.0);
            input.extend_from_slice(&[2000.0, 2000.0, 2480.0, 2320.0, 0.0]);
            push(&mut input, &[]);
            push(&mut input, &c.other_floors);
        }
        let out = fit_surfaces(&input).expect("valid input");
        let at = if reverse { (surfaces.len() - 1) * 5 } else { 0 };
        (out[at] == 1.0).then(|| [out[at + 1], out[at + 2], out[at + 3], out[at + 4]])
    }

    #[test]
    fn surfaces_fit_their_contents_and_stop_at_neighbours_and_floors() {
        let wide = [0.0, 0.0, 1280.0, 960.0];
        let left = [0.0, 0.0, 480.0, 320.0];
        let right = [480.0, 0.0, 960.0, 320.0];
        let small = [0.0, 0.0, 320.0, 320.0];
        let overhang = [0.0, 0.0, 400.0, 320.0];
        let cases = vec![
            case(
                "content mostly on the neighbour is not counted",
                vec![wide, [960.0, 0.0, 1920.0, 960.0]],
                vec![[100.0, 100.0, 300.0, 300.0], [1100.0, 100.0, 1500.0, 300.0]],
                Some(small),
            ),
            case(
                "content beside the surface is not counted",
                vec![wide],
                vec![[100.0, 100.0, 300.0, 300.0], [1300.0, 100.0, 1500.0, 300.0]],
                Some(small),
            ),
            case(
                "rounds out to the grid",
                vec![wide],
                vec![[170.0, 30.0, 330.0, 200.0], [200.0, 150.0, 500.0, 470.0]],
                Some([160.0, 0.0, 640.0, 480.0]),
            ),
            case(
                "stops flush at the neighbour",
                vec![[0.0, 0.0, 400.0, 320.0], right],
                vec![[100.0, 40.0, 500.0, 300.0]],
                Some(left),
            ),
            case(
                "stays on its own side of a neighbour under content across both",
                vec![[-640.0, -160.0, -160.0, 160.0], [-160.0, -80.0, 0.0, 80.0]],
                vec![[-320.0, -320.0, 320.0, 320.0]],
                Some([-320.0, -320.0, -160.0, 320.0]),
            ),
            case(
                "neighbours on the same side",
                vec![
                    [0.0, 0.0, 480.0, 480.0],
                    [480.0, -160.0, 640.0, 160.0],
                    [480.0, 320.0, 640.0, 640.0],
                ],
                vec![[60.0, 20.0, 660.0, 500.0]],
                Some([0.0, 0.0, 480.0, 640.0]),
            ),
            case(
                "an overlapping neighbour cuts on its own surface",
                vec![[0.0, 0.0, 400.0, 320.0], [300.0, 0.0, 500.0, 320.0]],
                vec![[100.0, 40.0, 900.0, 280.0]],
                Some([0.0, 0.0, 300.0, 320.0]),
            ),
            Case {
                floors: vec![[480.0, 0.0, 1000.0, 320.0]],
                ..case(
                    "a floor apart from the surface",
                    vec![[0.0, 0.0, 640.0, 320.0]],
                    vec![[0.0, 40.0, 100.0, 280.0]],
                    None,
                )
            },
            Case {
                blockers: vec![[400.0, -160.0, 480.0, 480.0]],
                ..case(
                    "stops at a blocker",
                    vec![small],
                    vec![overhang],
                    Some(overhang),
                )
            },
            Case {
                floors: vec![[-160.0, -160.0, 400.0, 480.0]],
                ..case(
                    "stops at the floor edge",
                    vec![small],
                    vec![overhang],
                    Some(overhang),
                )
            },
            Case {
                floors: vec![[-640.0, -320.0, 0.0, 320.0], [0.0, -320.0, 640.0, 200.0]],
                ..case(
                    "reaches into an adjoining floor",
                    vec![[-320.0, -320.0, 0.0, 320.0]],
                    vec![[-320.0, -320.0, 320.0, 320.0]],
                    Some([-320.0, -320.0, 320.0, 200.0]),
                )
            },
            case(
                "a corner neighbour stops only one edge",
                vec![[-640.0, -640.0, 160.0, 160.0], [160.0, 160.0, 640.0, 640.0]],
                vec![[-320.0, -320.0, 320.0, 320.0]],
                Some([-320.0, -320.0, 160.0, 320.0]),
            ),
            Case {
                other_floors: vec![small],
                ..case(
                    "another group's floor does not hold this surface",
                    vec![small],
                    vec![overhang],
                    Some(left),
                )
            },
            Case {
                fixed: true,
                ..case(
                    "a fixed surface gives none",
                    vec![wide],
                    vec![[100.0, 100.0, 300.0, 300.0]],
                    None,
                )
            },
            case("an empty surface gives none", vec![wide], vec![], None),
            case(
                "a surface that already fits gives none",
                vec![left, right],
                vec![left],
                None,
            ),
            case(
                "a fit inside an overlapping neighbour gives none",
                vec![[0.0, 0.0, 400.0, 400.0], [100.0, 100.0, 500.0, 500.0]],
                vec![[200.0, 200.0, 260.0, 260.0]],
                None,
            ),
        ];
        for c in &cases {
            assert_eq!(first_fit(c, false), c.fitted, "{}", c.name);
            assert_eq!(first_fit(c, true), c.fitted, "{} reversed", c.name);
        }
    }

    #[test]
    fn malformed_input_is_refused() {
        assert_eq!(fit_surfaces(&[]), None);
        assert_eq!(fit_surfaces(&[160.0, 1.0, 0.0]), None);
        assert_eq!(fit_surfaces(&[0.0, 0.0, 0.0]), None);
        assert_eq!(fit_surfaces(&[160.0, 0.0, 0.0, 5.0]), None);
    }
}
