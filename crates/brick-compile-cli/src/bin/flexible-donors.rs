use std::collections::{BTreeMap, BTreeSet};
use std::fs;
use std::path::Path;
use std::process::ExitCode;

use brick_compile_cli::shipped::{collect, FsLibrary};
use brick_ldraw::flatten::Flattener;
use brick_ldraw::ldcad_path::{donor_key, path_offsets};
use brick_ldraw::library::Lod;
use brick_ldraw::model::mpd_sections;
use brick_math::affine::{Affine, Vec3};
use serde_json::{json, Value};

const PRIVATE_PREFIX: &str = "ldc";
const CYLINDER: &str = "4-4cyli.dat";
const BOX: &str = "box4o8a.dat";
const UNVERIFIED: &str = "unverified";
const IDENTITY: [f64; 12] = [1.0, 0.0, 0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 0.0, 1.0, 0.0];
const MAX_DEPTH: usize = 16;
const ROUND: f64 = 1e-4;

#[derive(Clone, Debug, PartialEq)]
struct Piece {
    part: String,
    placement: [f64; 12],
    inverted: bool,
}

#[derive(Clone, Debug)]
struct Donor {
    pieces: Vec<Piece>,
    from: f64,
    to: f64,
    provenance: String,
}

fn rounded(value: f64) -> f64 {
    let r = (value / ROUND).round() * ROUND;
    if r == 0.0 {
        0.0
    } else {
        (r * 1e6).round() / 1e6
    }
}

fn attributes(line: &str) -> BTreeMap<String, String> {
    let mut out = BTreeMap::new();
    let mut rest = line;
    while let Some(open) = rest.find('[') {
        let Some(close) = rest[open..].find(']') else {
            break;
        };
        if let Some((k, v)) = rest[open + 1..open + close].split_once('=') {
            out.insert(k.trim().to_string(), v.trim().to_string());
        }
        rest = &rest[open + close + 1..];
    }
    out
}

fn subfile(line: &str) -> Option<(Affine, String)> {
    let tokens: Vec<&str> = line.split_whitespace().collect();
    if tokens.first() != Some(&"1") || tokens.len() < 15 {
        return None;
    }
    let n: Vec<f64> = tokens[2..14]
        .iter()
        .map(|t| t.parse::<f64>())
        .collect::<Result<_, _>>()
        .ok()?;
    Some((
        Affine::from_ldraw(
            [n[0], n[1], n[2]],
            [n[3], n[4], n[5], n[6], n[7], n[8], n[9], n[10], n[11]],
        ),
        tokens[14..].join(" "),
    ))
}

fn frame(values: &str) -> Option<Affine> {
    let n: Vec<f64> = values
        .split_whitespace()
        .map(|t| t.parse::<f64>())
        .collect::<Result<_, _>>()
        .ok()?;
    (n.len() == 12).then(|| {
        Affine::from_ldraw(
            [n[0], n[1], n[2]],
            [n[3], n[4], n[5], n[6], n[7], n[8], n[9], n[10], n[11]],
        )
    })
}

fn inverse(m: &Affine) -> Option<Affine> {
    let a = m.m;
    let det = a[0] * (a[5] * a[10] - a[6] * a[9]) - a[1] * (a[4] * a[10] - a[6] * a[8])
        + a[2] * (a[4] * a[9] - a[5] * a[8]);
    if det.abs() < 1e-12 {
        return None;
    }
    let i = [
        (a[5] * a[10] - a[6] * a[9]) / det,
        (a[2] * a[9] - a[1] * a[10]) / det,
        (a[1] * a[6] - a[2] * a[5]) / det,
        (a[6] * a[8] - a[4] * a[10]) / det,
        (a[0] * a[10] - a[2] * a[8]) / det,
        (a[2] * a[4] - a[0] * a[6]) / det,
        (a[4] * a[9] - a[5] * a[8]) / det,
        (a[1] * a[8] - a[0] * a[9]) / det,
        (a[0] * a[5] - a[1] * a[4]) / det,
    ];
    let t = [a[3], a[7], a[11]];
    let x = -(i[0] * t[0] + i[1] * t[1] + i[2] * t[2]);
    let y = -(i[3] * t[0] + i[4] * t[1] + i[5] * t[2]);
    let z = -(i[6] * t[0] + i[7] * t[1] + i[8] * t[2]);
    Some(Affine {
        m: [
            i[0], i[1], i[2], x, i[3], i[4], i[5], y, i[6], i[7], i[8], z,
        ],
    })
}

fn clean(m: &Affine) -> [f64; 12] {
    m.m.map(rounded)
}

fn faces(body: &str) -> Vec<Vec3> {
    let mut out = Vec::new();
    for line in body.lines() {
        let t: Vec<&str> = line.split_whitespace().collect();
        let n = match t.first() {
            Some(&"3") => 3,
            Some(&"4") => 4,
            _ => continue,
        };
        for i in 0..n {
            let v: Vec<f64> = t[2 + 3 * i..5 + 3 * i]
                .iter()
                .filter_map(|x| x.parse().ok())
                .collect();
            if v.len() == 3 {
                out.push([v[0], v[1], v[2]]);
            }
        }
    }
    out
}

fn private(reference: &str) -> bool {
    donor_key(reference).starts_with(PRIVATE_PREFIX)
}

struct Sources {
    library: FsLibrary,
}

impl Sources {
    fn library_extent(&self, reference: &str) -> Option<(f64, f64)> {
        let mut flattener = Flattener::new(&self.library, Lod::Standard, &[]);
        let path = flattener.resolve(reference)?;
        let flat = flattener.flatten(&path).ok()?;
        let ys = flat.triangles.iter().flat_map(|t| t.points.map(|p| p[1]));
        let (low, high) = ys.fold((f64::INFINITY, f64::NEG_INFINITY), |(l, h), y| {
            (l.min(y), h.max(y))
        });
        (low.is_finite() && high > low).then_some((rounded(low), rounded(high)))
    }

    fn has(&self, reference: &str) -> bool {
        let flattener = Flattener::new(&self.library, Lod::Standard, &[]);
        flattener.resolve(reference).is_some()
    }
}

struct Model {
    name: String,
    sections: BTreeMap<String, String>,
}

impl Model {
    fn section(&self, reference: &str) -> Option<&String> {
        self.sections.get(&normalize(reference))
    }
}

fn normalize(reference: &str) -> String {
    reference.trim().replace('\\', "/").to_ascii_lowercase()
}

fn expand(
    model: &Model,
    sources: &Sources,
    body: &str,
    at: Affine,
    inverted: bool,
    depth: usize,
    out: &mut Vec<Piece>,
) -> bool {
    let mut flip = false;
    for line in body.lines() {
        let trimmed = line.trim();
        if trimmed.eq_ignore_ascii_case("0 BFC INVERTNEXT") {
            flip = true;
            continue;
        }
        let Some((matrix, reference)) = subfile(trimmed) else {
            continue;
        };
        let here = at.then(&matrix);
        let this_inverted = inverted ^ flip;
        flip = false;
        if let Some(child) = model.section(&reference) {
            if !private(&reference) {
                return false;
            }
            let child_faces = faces(child);
            let child_refs = child.lines().any(|l| subfile(l.trim()).is_some());
            if child_refs {
                if depth >= MAX_DEPTH
                    || !expand(model, sources, child, here, this_inverted, depth + 1, out)
                {
                    return false;
                }
            } else if !child_faces.is_empty() {
                let Some(shell) = shell_of(&child_faces) else {
                    return false;
                };
                out.push(Piece {
                    part: shell.to_string(),
                    placement: clean(&here),
                    inverted: this_inverted,
                });
            }
        } else if sources.has(&reference) {
            out.push(Piece {
                part: normalize(&reference).replace('/', "\\"),
                placement: clean(&here),
                inverted: this_inverted,
            });
        } else {
            return false;
        }
    }
    true
}

fn shell_of(points: &[Vec3]) -> Option<&'static str> {
    let corner = points
        .iter()
        .any(|p| p[0].abs() > 0.99 && p[2].abs() > 0.99);
    let unit = points.iter().all(|p| {
        p[0].abs() <= 1.0 + 1e-3 && p[2].abs() <= 1.0 + 1e-3 && p[1] >= -1e-3 && p[1] <= 1.0 + 1e-3
    });
    if !unit {
        return None;
    }
    Some(if corner { BOX } else { CYLINDER })
}

fn extent_of(sources: &Sources, pieces: &[Piece]) -> Option<(f64, f64)> {
    let mut low = f64::INFINITY;
    let mut high = f64::NEG_INFINITY;
    for piece in pieces {
        let m = Affine { m: piece.placement };
        let mut flattener = Flattener::new(&sources.library, Lod::Standard, &[]);
        let Some(flat) = flattener
            .resolve(&piece.part)
            .and_then(|path| flattener.flatten(&path).ok())
        else {
            continue;
        };
        for triangle in &flat.triangles {
            for point in triangle.points {
                let v = m.apply(point)[1];
                low = low.min(v);
                high = high.max(v);
            }
        }
    }
    (low.is_finite() && high > low).then_some((rounded(low), rounded(high)))
}

fn generated_body(body: &str) -> &str {
    let mut offset = 0;
    for line in body.split_inclusive('\n') {
        if line.contains("!LDCAD GENERATED") {
            return &body[offset..];
        }
        offset += line.len();
    }
    ""
}

fn fallback_mesh(model: &Model, body: &str) -> Vec<Vec3> {
    let generated = generated_body(body);
    let mut out = faces(generated);
    for line in generated.lines() {
        if let Some((matrix, reference)) = subfile(line.trim()) {
            if let Some(child) = model.section(&reference) {
                if child.contains("master=") {
                    out.extend(faces(child).into_iter().map(|p| matrix.apply(p)));
                }
            }
        }
    }
    out
}

fn measured_shell(body: &str, mesh: &[Vec3]) -> Option<Vec<Piece>> {
    let offsets = path_offsets(body, mesh)?;
    let mut radii: Vec<f64> = offsets.into_iter().filter(|r| r.is_finite()).collect();
    if radii.is_empty() {
        return None;
    }
    radii.sort_by(f64::total_cmp);
    let outer = rounded(radii[radii.len() - 1] * 2.0) / 2.0;
    let outer = (outer * 2.0).round() / 2.0;
    if outer <= 0.0 {
        return None;
    }
    let inner = radii
        .iter()
        .copied()
        .filter(|r| *r > outer * 0.3 && *r < outer * 0.75)
        .count();
    let mut pieces = vec![Piece {
        part: CYLINDER.to_string(),
        placement: [
            outer, 0.0, 0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 0.0, outer, 0.0,
        ],
        inverted: false,
    }];
    if inner * 5 > radii.len() {
        let mut inside: Vec<f64> = radii
            .iter()
            .copied()
            .filter(|r| *r > outer * 0.3 && *r < outer * 0.75)
            .collect();
        inside.sort_by(f64::total_cmp);
        let r = (inside[inside.len() / 2] * 2.0).round() / 2.0;
        pieces.push(Piece {
            part: CYLINDER.to_string(),
            placement: [r, 0.0, 0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 0.0, r, 0.0],
            inverted: true,
        });
    }
    Some(pieces)
}

fn snap(m: &Affine) -> [f64; 12] {
    m.m.map(|v| {
        let near = v.round();
        if (v - near).abs() < 2e-3 {
            if near == 0.0 {
                0.0
            } else {
                near
            }
        } else {
            rounded(v)
        }
    })
}

fn cap_fallback(model: &Model, sources: &Sources, body: &str, pose: &Affine) -> Option<Vec<Piece>> {
    let back = inverse(pose)?;
    let origin = [pose.m[3], pose.m[7], pose.m[11]];
    let declared: BTreeSet<String> = body
        .lines()
        .filter(|l| l.contains("!LDCAD PATH_CAP"))
        .filter_map(|l| attributes(l).get("part").map(|p| normalize(p)))
        .collect();
    let mut pieces = Vec::new();
    for line in generated_body(body).lines() {
        let Some((matrix, reference)) = subfile(line.trim()) else {
            continue;
        };
        if declared.contains(&normalize(&reference)) {
            continue;
        };
        let at = [matrix.m[3], matrix.m[7], matrix.m[11]];
        let gap = ((at[0] - origin[0]).powi(2)
            + (at[1] - origin[1]).powi(2)
            + (at[2] - origin[2]).powi(2))
        .sqrt();
        let local = back.then(&matrix);
        let reach = (local.m[3].powi(2) + local.m[7].powi(2) + local.m[11].powi(2)).sqrt();
        if gap > 1e-2 && reach > 8.0 {
            continue;
        }
        if model.section(&reference).is_some() || !sources.has(&reference) {
            continue;
        }
        pieces.push(Piece {
            part: normalize(&reference).replace('/', "\\"),
            placement: snap(&local),
            inverted: false,
        });
    }
    (!pieces.is_empty()).then_some(pieces)
}

fn derive(models: &[Model], sources: &Sources) -> (BTreeMap<String, Donor>, BTreeSet<String>) {
    let mut donors: BTreeMap<String, Donor> = BTreeMap::new();
    let mut fallbacks: BTreeSet<String> = BTreeSet::new();
    for model in models {
        for (name, body) in &model.sections {
            if !private(name) {
                continue;
            }
            let key = donor_key(name);
            if donors.contains_key(&key) {
                continue;
            }
            let mut pieces = Vec::new();
            if !expand(
                model,
                sources,
                body,
                Affine::IDENTITY,
                false,
                0,
                &mut pieces,
            ) || pieces.is_empty()
            {
                continue;
            }
            let Some((from, to)) = extent_of(sources, &pieces) else {
                continue;
            };
            donors.insert(
                key,
                Donor {
                    pieces,
                    from,
                    to,
                    provenance: format!("LDCad donor {name} embedded in OMR {}", model.name),
                },
            );
        }
    }
    for model in models {
        for (name, body) in &model.sections {
            let lines: Vec<&str> = body.lines().collect();
            if !lines
                .iter()
                .any(|l| l.contains("!LDCAD CONTENT") && l.contains("type=path"))
            {
                continue;
            }
            let skins: Vec<String> = lines
                .iter()
                .filter(|l| l.contains("!LDCAD PATH_SKIN"))
                .filter_map(|l| attributes(l).get("donPart").cloned())
                .collect();
            for skin in &skins {
                let key = donor_key(skin);
                if donors.contains_key(&key) {
                    continue;
                }
                if !private(skin) {
                    if model.section(skin).is_none() {
                        if let Some((from, to)) = sources.library_extent(skin) {
                            donors.insert(
                                key.clone(),
                                Donor {
                                    pieces: vec![Piece {
                                        part: key.clone().replace('/', "\\"),
                                        placement: IDENTITY,
                                        inverted: false,
                                    }],
                                    from,
                                    to,
                                    provenance: format!(
                                        "LDraw library part {key}, measured along its Y"
                                    ),
                                },
                            );
                        }
                    }
                    continue;
                }
                let only = skins
                    .iter()
                    .filter(|s| private(s))
                    .all(|s| donor_key(s) == key);
                if !only {
                    continue;
                }
                let mesh = fallback_mesh(model, body);
                if let Some(pieces) = measured_shell(body, &mesh) {
                    donors.insert(
                        key,
                        Donor {
                            pieces,
                            from: 0.0,
                            to: 1.0,
                            provenance: format!(
                                "LDCad fallback mesh of {name} in OMR {}, measured around its path",
                                model.name
                            ),
                        },
                    );
                }
            }
            for line in lines.iter().filter(|l| l.contains("!LDCAD PATH_CAP")) {
                let a = attributes(line);
                let (Some(part), Some(pose)) =
                    (a.get("part"), a.get("posOri").and_then(|v| frame(v)))
                else {
                    continue;
                };
                let key = donor_key(part);
                if !private(part) || donors.contains_key(&key) {
                    continue;
                }
                if let Some(pieces) = cap_fallback(model, sources, body, &pose) {
                    if let Some((from, to)) = extent_of(sources, &pieces) {
                        donors.insert(
                            key,
                            Donor {
                                pieces,
                                from,
                                to,
                                provenance: format!(
                                    "LDCad fallback of cap {part} in {name} of OMR {}",
                                    model.name
                                ),
                            },
                        );
                    }
                }
            }
            let caps: Vec<Affine> = lines
                .iter()
                .filter(|l| l.contains("!LDCAD PATH_CAP"))
                .filter_map(|l| attributes(l).get("posOri").and_then(|v| frame(v)))
                .collect();
            let mut generated: Vec<&str> = generated_body(body).lines().collect();
            let subs: Vec<&String> = generated
                .iter()
                .filter_map(|line| subfile(line.trim()))
                .filter_map(|(_, reference)| model.section(&reference))
                .filter(|child| child.contains("master="))
                .collect();
            for child in subs {
                generated.extend(child.lines());
            }
            for line in generated {
                let Some((matrix, reference)) = subfile(line.trim()) else {
                    continue;
                };
                let key = normalize(&reference);
                if ![CYLINDER, BOX].contains(&key.as_str()) {
                    continue;
                }
                let at_cap = caps.iter().any(|c| {
                    (c.m[3] - matrix.m[3]).abs() < 1e-3
                        && (c.m[7] - matrix.m[7]).abs() < 1e-3
                        && (c.m[11] - matrix.m[11]).abs() < 1e-3
                });
                if !at_cap {
                    fallbacks.insert(key);
                }
            }
        }
    }
    let mut used: BTreeSet<String> = BTreeSet::new();
    for model in models {
        for body in model.sections.values() {
            for line in body.lines() {
                let a = attributes(line);
                if line.contains("!LDCAD PATH_SKIN") {
                    if let Some(part) = a.get("donPart") {
                        used.insert(donor_key(part));
                    }
                } else if line.contains("!LDCAD PATH_CAP") {
                    if let Some(part) = a.get("part") {
                        used.insert(donor_key(part));
                    }
                }
            }
        }
    }
    donors.retain(|key, _| used.contains(key));
    (donors, fallbacks)
}

fn table(donors: &BTreeMap<String, Donor>, fallbacks: &BTreeSet<String>) -> Value {
    json!({
        "donors": donors.iter().map(|(donor, d)| json!({
            "donor": donor,
            "pieces": d.pieces.iter().map(|p| json!({
                "part": p.part,
                "placement": p.placement,
                "inverted": p.inverted,
            })).collect::<Vec<_>>(),
            "donorY": [d.from, d.to],
            "provenance": d.provenance,
            "status": UNVERIFIED,
        })).collect::<Vec<_>>(),
        "fallbackPrimitives": fallbacks.iter().collect::<Vec<_>>(),
        "privateDonorPrefixes": [PRIVATE_PREFIX],
    })
}

fn run() -> Result<(), String> {
    let args: Vec<String> = std::env::args().skip(1).collect();
    let [ldraw, out, models @ ..] = args.as_slice() else {
        return Err("usage: flexible-donors <ldraw> <out.json> <model.mpd>...".to_string());
    };
    let mut files = std::collections::HashMap::new();
    collect(Path::new(ldraw), Path::new(ldraw), &mut files).map_err(|e| format!("{ldraw}: {e}"))?;
    let sources = Sources {
        library: FsLibrary { files },
    };
    let mut loaded = Vec::new();
    for path in models {
        let text = fs::read_to_string(path).map_err(|e| format!("{path}: {e}"))?;
        let name = Path::new(path)
            .file_name()
            .map(|n| n.to_string_lossy().into_owned())
            .unwrap_or_default();
        let sections = mpd_sections(&text)
            .into_iter()
            .map(|(k, v)| (normalize(&k), v))
            .collect();
        loaded.push(Model { name, sections });
    }
    let (donors, fallbacks) = derive(&loaded, &sources);
    let text =
        serde_json::to_string_pretty(&table(&donors, &fallbacks)).map_err(|e| e.to_string())?;
    fs::write(out, format!("{text}\n")).map_err(|e| format!("{out}: {e}"))
}

fn main() -> ExitCode {
    match run() {
        Ok(()) => ExitCode::SUCCESS,
        Err(message) => {
            eprintln!("{message}");
            ExitCode::FAILURE
        }
    }
}
