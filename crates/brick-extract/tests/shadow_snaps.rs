#[path = "../../brick-layout/tests/random/mod.rs"]
mod random;

use std::collections::{BTreeSet, HashMap};

use brick_connect::{
    same_connector, Bounding, Caps, Connector, Gender, GenericMatch, Mirror, Scaling, Section,
    SectionShape, Shape, Source, Status,
};
use brick_extract::{Issue, ShadowSnaps};
use brick_ldraw::library::Library;
use random::Random;

const SCENES: u64 = 1_000;
const FILES: [(&str, &str); 5] = [
    ("p/stud.dat", "STUD.dat"),
    ("p/pin.dat", "pin.dat"),
    ("parts/s/half.dat", "s\\half.DAT"),
    ("parts/inner.dat", "inner.dat"),
    ("parts/whole.dat", "whole.dat"),
];
const IDS: [&str; 2] = ["top", "side"];
const UP: [i64; 3] = [1, -1, -1];

type Vector = [i64; 3];

#[derive(Clone, Copy)]
struct Placement {
    at: Vector,
    rows: [Vector; 3],
}

#[derive(Clone, Copy)]
struct Grid {
    counts: [i64; 3],
    centered: [bool; 3],
    steps: Vector,
    flat: bool,
}

#[derive(Clone)]
struct Snap {
    id: Option<&'static str>,
    shape: Shape,
    placement: Placement,
    grid: Option<Grid>,
}

enum Line {
    Snap(Snap),
    Include(usize, Placement, Option<Grid>),
    Clear(Option<&'static str>),
}

struct File {
    parts: Vec<(usize, Placement)>,
    lines: Vec<Line>,
}

#[derive(Clone)]
struct Point {
    id: Option<&'static str>,
    shape: Shape,
    placement: Placement,
    status: Status,
}

#[derive(Default, Clone)]
struct Read {
    live: Vec<Point>,
    cleared: Vec<Point>,
}

struct Files(HashMap<String, String>);

impl Library for Files {
    fn source(&self, path: &str) -> Option<&str> {
        self.0.get(path).map(String::as_str)
    }
}

impl Placement {
    fn apply(&self, v: Vector) -> Vector {
        std::array::from_fn(|row| {
            self.at[row] + (0..3).map(|k| self.rows[row][k] * v[k]).sum::<i64>()
        })
    }

    fn then(&self, child: &Placement) -> Placement {
        let column = |c: usize| {
            let end = self.apply(child.rows.map(|row| row[c]));
            [0, 1, 2].map(|row| end[row] - self.at[row])
        };
        let columns = [column(0), column(1), column(2)];
        Placement {
            at: self.apply(child.at),
            rows: std::array::from_fn(|row| columns.map(|column| column[row])),
        }
    }

    fn text(&self) -> (String, String) {
        (spaced(&self.at), spaced(self.rows.as_flattened()))
    }
}

impl Grid {
    fn points(&self) -> Vec<Vector> {
        let along = |axis: usize| {
            let (count, step) = (self.counts[axis], self.steps[axis]);
            let back = if self.centered[axis] {
                (count - 1) * step / 2
            } else {
                0
            };
            (0..count).map(move |i| i * step - back)
        };
        along(0)
            .flat_map(|x| along(1).flat_map(move |y| along(2).map(move |z| [x, y, z])))
            .collect()
    }

    fn text(&self) -> String {
        let axes: &[usize] = if self.flat { &[0, 2] } else { &[0, 1, 2] };
        let mark = |&axis: &usize| {
            let centre = if self.centered[axis] { "C " } else { "" };
            format!("{centre}{}", self.counts[axis])
        };
        let counts: Vec<String> = axes.iter().map(mark).collect();
        let steps: Vec<i64> = axes.iter().map(|&axis| self.steps[axis]).collect();
        format!("{} {}", counts.join(" "), spaced(&steps))
    }
}

fn spaced(values: &[i64]) -> String {
    let words: Vec<String> = values.iter().map(i64::to_string).collect();
    words.join(" ")
}

fn any_placement(random: &mut Random, stretch: i64) -> Placement {
    let order = random.among(&[
        [0, 1, 2],
        [0, 1, 2],
        [1, 2, 0],
        [2, 0, 1],
        [0, 2, 1],
        [2, 1, 0],
        [1, 0, 2],
    ]);
    let sizes = [1, stretch, 1].map(|size| size * random.among(&[1, 1, -1]));
    Placement {
        at: [0; 3].map(|_| random.among(&[0, 0, 10, -20, 8, 33])),
        rows: std::array::from_fn(|row| {
            std::array::from_fn(|c| if order[row] == c { sizes[c] } else { 0 })
        }),
    }
}

fn any_grid(random: &mut Random) -> Option<Grid> {
    if random.below(2) == 0 {
        return None;
    }
    let flat = random.below(2) == 0;
    let mut grid = Grid {
        counts: [0; 3].map(|_| random.among(&[1, 2, 3])),
        centered: [0; 3].map(|_| random.below(2) == 0),
        steps: [0; 3].map(|_| random.among(&[20, 10, -8, 0])),
        flat,
    };
    if flat {
        grid.counts[1] = 1;
        grid.centered[1] = false;
        grid.steps[1] = 0;
    }
    Some(grid)
}

fn any_shape(random: &mut Random) -> Shape {
    let gender = random.among(&[Gender::Male, Gender::Female]);
    let radius = random.among(&[4.0, 6.0, 8.5]);
    let length = random.among(&[2.0, 4.0, 20.0]);
    let [center, slide] = [0; 2].map(|_| random.below(2) == 0);
    match random.below(6) {
        0 => Shape::Clip {
            radius,
            length,
            center,
            slide,
        },
        1 => Shape::Finger {
            first: gender,
            widths: (0..1 + random.below(3)).map(|k| k as f64 + 2.5).collect(),
            radius: (random.below(2) == 0).then_some(radius),
            center,
        },
        2 => Shape::Generic {
            gender,
            bounding: random.among(&[
                Bounding::Sphere { radius },
                Bounding::Cube { size: length },
                Bounding::Box {
                    size: [radius, length, 1.0],
                },
                Bounding::Cylinder { radius, length },
            ]),
            matching: random.among(&[None, Some(GenericMatch::Size), Some(GenericMatch::Group)]),
            free_placement: slide,
            mirror: random.among(&[
                Mirror::None,
                Mirror::Cor,
                Mirror::CorX,
                Mirror::CorY,
                Mirror::CorZ,
            ]),
        },
        _ => Shape::Cylinder {
            gender,
            sections: (0..1 + random.below(3))
                .map(|k| Section {
                    shape: random.among(&[
                        SectionShape::Round,
                        SectionShape::Axle,
                        SectionShape::Square,
                        SectionShape::FlexibleEnd,
                        SectionShape::FlexibleStart,
                    ]),
                    radius: radius + k as f64,
                    length,
                })
                .collect(),
            caps: random.among(&[Caps::None, Caps::One, Caps::Two, Caps::A, Caps::B]),
            center,
            slide,
            scaling: random.among(&[Scaling::Fixed, Scaling::AlongAxis]),
        },
    }
}

fn letter(gender: Gender) -> String {
    match gender {
        Gender::Male => "M".into(),
        Gender::Female => "f".into(),
    }
}

fn described(shape: &Shape) -> (&'static str, Vec<(&'static str, String)>) {
    match shape {
        Shape::Cylinder {
            gender,
            sections,
            caps,
            center,
            slide,
            scaling,
        } => {
            let section = |section: &Section| {
                let code = match section.shape {
                    SectionShape::Round => "R",
                    SectionShape::Axle => "A",
                    SectionShape::Square => "S",
                    SectionShape::FlexibleEnd => "_L",
                    SectionShape::FlexibleStart => "L_",
                };
                format!("{code} {} {}", section.radius, section.length)
            };
            let caps = match caps {
                Caps::None => "none",
                Caps::One => "one",
                Caps::Two => "two",
                Caps::A => "A",
                Caps::B => "B",
            };
            let scale = match scaling {
                Scaling::Fixed => "none",
                Scaling::AlongAxis => "YOnly",
            };
            let sections: Vec<String> = sections.iter().map(section).collect();
            (
                "SNAP_CYL",
                vec![
                    ("gender", letter(*gender)),
                    ("secs", sections.join("   ")),
                    ("caps", caps.into()),
                    ("center", center.to_string()),
                    ("slide", slide.to_string()),
                    ("scale", scale.into()),
                ],
            )
        }
        Shape::Clip {
            radius,
            length,
            center,
            slide,
        } => (
            "SNAP_CLP",
            vec![
                ("radius", radius.to_string()),
                ("length", length.to_string()),
                ("center", center.to_string()),
                ("slide", slide.to_string()),
            ],
        ),
        Shape::Finger {
            first,
            widths,
            radius,
            center,
        } => {
            let widths: Vec<String> = widths.iter().map(f64::to_string).collect();
            let mut values = vec![("genderOfs", letter(*first)), ("seq", widths.join(" "))];
            values.extend(radius.map(|radius| ("radius", radius.to_string())));
            values.extend((!center).then(|| ("center", "false".into())));
            ("SNAP_FGR", values)
        }
        Shape::Generic {
            gender,
            bounding,
            matching,
            free_placement,
            mirror,
        } => {
            let bounding = match bounding {
                Bounding::Sphere { radius } => format!("sph {radius}"),
                Bounding::Cube { size } => format!("cube {size}"),
                Bounding::Box { size: [x, y, z] } => format!("box {x} {y} {z}"),
                Bounding::Cylinder { radius, length } => format!("cyl {radius} {length}"),
            };
            let mut values = vec![("gender", letter(*gender)), ("bounding", bounding)];
            values.extend(matching.map(|matching| match matching {
                GenericMatch::Size => ("match", "size".into()),
                GenericMatch::Group => ("match", "group".into()),
            }));
            values.extend(free_placement.then(|| ("placement", "free".into())));
            match mirror {
                Mirror::None => {}
                Mirror::Cor => values.push(("mirror", "cor".into())),
                Mirror::CorX => values.push(("mirror", "corX".into())),
                Mirror::CorY => values.push(("mirror", "corY".into())),
                Mirror::CorZ => values.push(("mirror", "corZ".into())),
            }
            ("SNAP_GEN", values)
        }
    }
}

fn written(random: &mut Random, line: &Line) -> String {
    let (kind, mut values) = match line {
        Line::Clear(id) => (
            "SNAP_CLEAR",
            id.iter().map(|id| ("id", id.to_string())).collect(),
        ),
        Line::Include(target, placement, grid) => {
            let mut values = vec![("ref", FILES[*target].1.to_string())];
            values.extend(posed(placement, *grid));
            ("SNAP_INCL", values)
        }
        Line::Snap(snap) => {
            let (kind, mut values) = described(&snap.shape);
            values.extend(snap.id.map(|id| ("id", id.to_string())));
            values.extend(posed(&snap.placement, snap.grid));
            (kind, values)
        }
    };
    let mut text = format!("0 !LDCAD {kind}");
    while !values.is_empty() {
        let (key, value) = values.swap_remove(random.below(values.len()));
        let key = if random.below(2) == 0 {
            key.to_ascii_uppercase()
        } else {
            key.to_string()
        };
        let gap = random.among(&["", " ", "  "]);
        text += &format!("{gap} [{key}{gap}={gap}{value}{gap}]");
    }
    text
}

fn posed(placement: &Placement, grid: Option<Grid>) -> Vec<(&'static str, String)> {
    let (at, rows) = placement.text();
    let mut values = vec![("pos", at), ("ori", rows)];
    values.extend(grid.map(|grid| ("grid", grid.text())));
    values
}

fn any_files(random: &mut Random) -> Vec<File> {
    (0..FILES.len())
        .map(|file| {
            let id = |random: &mut Random| random.among(&[None, Some(IDS[0]), Some(IDS[1])]);
            let parts = (0..random.below(3).min(file))
                .map(|_| {
                    let stretch = random.among(&[1, 1, 1, 2, 3]);
                    (random.below(file), any_placement(random, stretch))
                })
                .collect();
            let lines = (0..random.below(5))
                .map(|_| match random.below(8) {
                    0 => Line::Clear(id(random)),
                    1 | 2 if file > 0 => Line::Include(
                        random.below(file),
                        any_placement(random, 1),
                        any_grid(random),
                    ),
                    _ => Line::Snap(Snap {
                        id: id(random),
                        shape: any_shape(random),
                        placement: any_placement(random, 1),
                        grid: any_grid(random),
                    }),
                })
                .collect();
            File { parts, lines }
        })
        .collect()
}

fn cells(placement: &Placement, grid: Option<Grid>) -> Vec<Placement> {
    let points = grid.map_or_else(|| vec![[0; 3]], |grid| grid.points());
    points
        .into_iter()
        .map(|point| Placement {
            at: placement.apply(point),
            ..*placement
        })
        .collect()
}

fn clears(files: &[File], file: usize) -> Vec<Option<&'static str>> {
    let lines = files[file].lines.iter();
    lines
        .flat_map(|line| match line {
            Line::Clear(id) => vec![*id],
            Line::Include(target, ..) => clears(files, *target),
            Line::Snap(_) => Vec::new(),
        })
        .collect()
}

fn matches(scope: Option<&str>, point: &Point) -> bool {
    scope.is_none() || scope == point.id
}

fn read(files: &[File], file: usize) -> Read {
    let mut out = Read::default();
    let take = |out: &mut Read, from: &Read, at: &Placement| {
        for (into, points) in [
            (&mut out.live, &from.live),
            (&mut out.cleared, &from.cleared),
        ] {
            into.extend(points.iter().map(|point| Point {
                placement: at.then(&point.placement),
                ..point.clone()
            }));
        }
    };
    for (part, at) in &files[file].parts {
        take(&mut out, &read(files, *part), at);
    }
    for line in &files[file].lines {
        match line {
            Line::Clear(scope) => {
                let (gone, kept) = out
                    .live
                    .into_iter()
                    .partition(|point| matches(*scope, point));
                out.live = kept;
                let gone: Vec<Point> = gone;
                out.cleared.extend(gone);
            }
            Line::Include(target, at, grid) => {
                for scope in clears(files, *target) {
                    for point in out.live.iter_mut().filter(|point| matches(scope, point)) {
                        point.status = Status::Unverified;
                    }
                }
                let target = read(files, *target);
                for cell in cells(at, *grid) {
                    take(&mut out, &target, &cell);
                }
            }
            Line::Snap(snap) => {
                for placement in cells(&snap.placement, snap.grid) {
                    out.live.push(Point {
                        id: snap.id,
                        shape: snap.shape.clone(),
                        placement,
                        status: Status::Verified,
                    });
                }
            }
        }
    }
    out
}

fn named(id: Option<&str>, status: Status, shape: &Shape, at: Vector, rows: [Vector; 3]) -> String {
    format!("{id:?} {status:?} {shape:?} {at:?} {rows:?}")
}

fn expected(points: &[Point]) -> BTreeSet<String> {
    points
        .iter()
        .map(|point| {
            let Placement { at, rows } = point.placement;
            let stretch: i64 = rows.iter().map(|row| row[1].abs()).sum();
            let mut shape = point.shape.clone();
            if let Shape::Cylinder {
                sections,
                scaling: Scaling::AlongAxis,
                ..
            } = &mut shape
            {
                for section in sections {
                    section.length *= stretch as f64;
                }
            }
            let upright = std::array::from_fn(|r| {
                std::array::from_fn(|c| UP[r] * rows[r][c].signum() * UP[c])
            });
            let at = std::array::from_fn(|k| UP[k] * at[k]);
            named(point.id, point.status, &shape, at, upright)
        })
        .collect()
}

fn whole(value: f64) -> i64 {
    assert_eq!(value, value.round());
    value as i64
}

fn found(connectors: &[Connector]) -> BTreeSet<String> {
    connectors
        .iter()
        .flat_map(|connector| {
            assert_eq!(connector.source, Source::Shadow);
            let offsets = connector
                .grid
                .map_or_else(|| vec![[0.0; 3]], |grid| grid.offsets());
            offsets.into_iter().map(move |offset| {
                let m = connector.placement.m.map(whole);
                let rows = [[m[0], m[1], m[2]], [m[4], m[5], m[6]], [m[8], m[9], m[10]]];
                let at = connector.placement.apply(offset).map(whole);
                let id = connector.id.as_deref();
                named(id, connector.status, &connector.shape, at, rows)
            })
        })
        .collect()
}

#[test]
fn a_part_file_reads_as_the_connectors_its_lines_place_one_by_one() {
    let (mut live, mut cleared, mut doubtful, mut stretched) = (0, 0, 0, 0);
    for seed in 0..SCENES {
        let mut random = Random(seed);
        let files = any_files(&mut random);
        let mut library = HashMap::new();
        let mut shadow = HashMap::new();
        for (file, (path, _)) in files.iter().zip(FILES) {
            let drawn: Vec<String> = file
                .parts
                .iter()
                .map(|(part, at)| {
                    let (origin, rows) = at.text();
                    format!("1 16 {origin} {rows} {}", FILES[*part].1)
                })
                .collect();
            let snaps: Vec<String> = file
                .lines
                .iter()
                .map(|line| written(&mut random, line))
                .collect();
            library.insert(path.to_string(), drawn.join("\n"));
            shadow.insert(path.to_string(), snaps.join("\n"));
        }
        let (library, shadow) = (Files(library), Files(shadow));
        let mut snaps = ShadowSnaps::new(&library, &shadow);
        for _ in 0..FILES.len() {
            let file = random.below(FILES.len());
            let extraction = snaps.snaps(FILES[file].0);
            let direct = read(&files, file);
            assert_eq!(
                found(&extraction.connectors),
                expected(&direct.live),
                "scene {seed}"
            );
            assert_eq!(
                found(&extraction.suppressed),
                expected(&direct.cleared),
                "scene {seed}"
            );
            for (index, connector) in extraction.connectors.iter().enumerate() {
                let earlier = &extraction.connectors[..index];
                assert!(
                    !earlier.iter().any(|kept| same_connector(kept, connector)),
                    "scene {seed}"
                );
            }
            for issue in &extraction.issues {
                assert!(
                    matches!(issue, Issue::ScaledFixedShape { .. }),
                    "scene {seed} {issue:?}"
                );
            }
            live += direct.live.len();
            cleared += direct.cleared.len();
            stretched += usize::from(!extraction.issues.is_empty());
            let unsure = |point: &&Point| point.status == Status::Unverified;
            doubtful += direct.live.iter().filter(unsure).count();
        }
    }
    assert!(
        live > 20_000 && cleared > 2_000 && doubtful > 500 && stretched > 500,
        "{live} {cleared} {doubtful} {stretched}"
    );
}
