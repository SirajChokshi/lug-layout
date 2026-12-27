use std::cmp::Ordering;
use std::collections::HashMap;

use serde::{Deserialize, Serialize, Serializer};

use super::{BlueBrickMap, Brick, BrickRef, ConnectionRef, DecimalText, LayerContent};
use brick_math::identify::IDENTIFY_REPRESENTATION_GUARD_LDU;
use brick_math::trig::{cos, planar_length, sin};
use brick_math::units;
use brick_math::zeta16::{
    attach_pose16, connector_pose, encode, js_round, normalize_heading, poses_join16, step_radians,
    to_studs, PlaneStuds, Pose16, Zeta16, COEFFICIENTS, HALF_TURN, ORDER,
};

const STUD_LDU: f64 = units::STUD_LDU as f64;
const QUARTER_TURN_STEPS: i64 = ORDER / 4;
const QUARTER_TURNS: i64 = 4;
const DEGREES_PER_STEP: f64 = 360.0 / ORDER as f64;
const DEGREES_PER_QUARTER_TURN: i64 = 90;
const FLAT: &str = "0";
pub const PAIRING_TIE_STUDS: f64 = IDENTIFY_REPRESENTATION_GUARD_LDU / STUD_LDU;

#[derive(Clone, Copy, Debug, Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase", deny_unknown_fields)]
pub enum Target {
    Track {
        layer: usize,
        brick: usize,
        piece: usize,
    },
    Part {
        layer: usize,
        brick: usize,
        part: usize,
    },
}

impl Target {
    fn brick(&self) -> BrickRef {
        match *self {
            Target::Track { layer, brick, .. } | Target::Part { layer, brick, .. } => {
                BrickRef { layer, brick }
            }
        }
    }
}

#[derive(Clone, Debug, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct ConnectorRecord {
    pub coefficients: Vec<String>,
    pub heading: i64,
}

#[derive(Clone, Debug, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct TrackPieceRecord {
    pub connectors: Vec<ConnectorRecord>,
    pub hull: Vec<f64>,
    pub frame: [f64; 2],
}

#[derive(Clone, Debug, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct PartRecord {
    pub plan: [f64; 4],
}

#[derive(Clone, Debug, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct RelayQuery {
    pub targets: Vec<Target>,
    pub pieces: Vec<TrackPieceRecord>,
    pub parts: Vec<PartRecord>,
}

#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RelayedPiece {
    pub brick: BrickRef,
    pub piece: usize,
    #[serde(serialize_with = "encoded_pose")]
    pub placement: Pose16,
    pub shift_studs: f64,
}

#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RelayedComponent {
    pub pieces: Vec<RelayedPiece>,
    pub turn_degrees: f64,
    pub shift_studs: f64,
}

#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PlacedPart {
    pub brick: BrickRef,
    pub part: usize,
    pub x: i64,
    pub z: i64,
    pub rot: i64,
    pub shift_studs: f64,
}

#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(
    tag = "kind",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub enum RelayIssue {
    Unpaired {
        from: ConnectionRef,
        to: ConnectionRef,
    },
    Ambiguous {
        from: ConnectionRef,
        to: ConnectionRef,
    },
    NotClosing {
        from: ConnectionRef,
        to: ConnectionRef,
        gap_studs: f64,
    },
    Altitude {
        brick: BrickRef,
        altitude: DecimalText,
    },
    NotQuarterTurn {
        brick: BrickRef,
        orientation: DecimalText,
    },
}

#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Relay {
    pub components: Vec<RelayedComponent>,
    pub parts: Vec<PlacedPart>,
    pub issues: Vec<RelayIssue>,
}

#[derive(Serialize)]
struct EncodedPose {
    coefficients: Vec<String>,
    heading: i64,
}

fn encoded_pose<S: Serializer>(pose: &Pose16, serializer: S) -> Result<S::Ok, S::Error> {
    EncodedPose {
        coefficients: encode(&pose.position),
        heading: pose.heading,
    }
    .serialize(serializer)
}

struct PieceGeometry {
    connectors: Vec<Pose16>,
    hull: Vec<PlaneStuds>,
}

struct TrackBrick<'a> {
    brick: BrickRef,
    piece: usize,
    geometry: &'a PieceGeometry,
    altitude: &'a DecimalText,
    centre: PlaneStuds,
    steps: f64,
}

struct Link {
    from: ConnectionRef,
    to: ConnectionRef,
    a: usize,
    b: usize,
}

#[derive(Clone, Copy)]
struct Edge {
    end: usize,
    other: usize,
    other_end: usize,
    link: usize,
}

#[derive(Clone, Copy)]
enum Pairing {
    Ends(usize, usize),
    Unpaired,
    Ambiguous,
}

struct DrawnEnd {
    at: PlaneStuds,
    steps: f64,
}

struct Candidate {
    ends: (usize, usize),
    distance: f64,
    facing: bool,
}

fn coefficients(record: &ConnectorRecord) -> Result<Zeta16, String> {
    let values = record
        .coefficients
        .iter()
        .map(|text| {
            text.parse::<i64>()
                .map_err(|_| format!("connector coefficient {text:?} isn't an integer"))
        })
        .collect::<Result<Vec<i64>, String>>()?;
    values.try_into().map_err(|values: Vec<i64>| {
        format!(
            "a connector has {} coefficients, not {COEFFICIENTS}",
            values.len()
        )
    })
}

fn piece_geometry(record: &TrackPieceRecord) -> Result<PieceGeometry, String> {
    let connectors = record
        .connectors
        .iter()
        .map(|connector| Ok(Pose16::new(coefficients(connector)?, connector.heading)))
        .collect::<Result<Vec<Pose16>, String>>()?;
    let [frame_x, frame_z] = record.frame;
    let hull = record
        .hull
        .as_chunks::<2>()
        .0
        .iter()
        .map(|[x, z]| PlaneStuds {
            x: (x + frame_x) / STUD_LDU,
            z: (z + frame_z) / STUD_LDU,
        })
        .collect();
    Ok(PieceGeometry { connectors, hull })
}

fn decimal(text: &DecimalText) -> f64 {
    text.as_str().parse().unwrap_or(f64::NAN)
}

fn precedes(a: &ConnectionRef, b: &ConnectionRef) -> bool {
    (a.layer, a.brick, a.connection) < (b.layer, b.brick, b.connection)
}

fn rotated(point: PlaneStuds, steps: f64) -> PlaneStuds {
    let cos = cos(steps * step_radians());
    let sin = sin(steps * step_radians());
    PlaneStuds {
        x: cos * point.x - sin * point.z,
        z: sin * point.x + cos * point.z,
    }
}

fn box_centre(hull: &[PlaneStuds], steps: f64) -> PlaneStuds {
    let mut min = PlaneStuds {
        x: f64::INFINITY,
        z: f64::INFINITY,
    };
    let mut max = PlaneStuds {
        x: f64::NEG_INFINITY,
        z: f64::NEG_INFINITY,
    };
    for point in hull.iter().map(|point| rotated(*point, steps)) {
        min = PlaneStuds {
            x: min.x.min(point.x),
            z: min.z.min(point.z),
        };
        max = PlaneStuds {
            x: max.x.max(point.x),
            z: max.z.max(point.z),
        };
    }
    PlaneStuds {
        x: (min.x + max.x) / 2.0,
        z: (min.z + max.z) / 2.0,
    }
}

fn nearest_step(steps: f64) -> i64 {
    normalize_heading(js_round(steps) as i64)
}

fn distance_studs(a: PlaneStuds, b: PlaneStuds) -> f64 {
    planar_length(a.x - b.x, a.z - b.z)
}

fn brick_at(map: &BlueBrickMap, at: BrickRef) -> Option<&Brick> {
    match &map.layers.get(at.layer)?.content {
        LayerContent::Brick(layer) => layer.bricks.get(at.brick),
        _ => None,
    }
}

fn centre_studs(brick: &Brick) -> PlaneStuds {
    PlaneStuds {
        x: decimal(&brick.area.x) + decimal(&brick.area.width) / 2.0,
        z: decimal(&brick.area.y) + decimal(&brick.area.height) / 2.0,
    }
}

fn drawn_ends(brick: &TrackBrick) -> Vec<DrawnEnd> {
    let middle = box_centre(&brick.geometry.hull, brick.steps);
    brick
        .geometry
        .connectors
        .iter()
        .map(|connector| {
            let at = rotated(to_studs(&connector.position), brick.steps);
            DrawnEnd {
                at: PlaneStuds {
                    x: brick.centre.x - middle.x + at.x,
                    z: brick.centre.z - middle.z + at.z,
                },
                steps: brick.steps + connector.heading as f64,
            }
        })
        .collect()
}

fn nearest_ends(a: &TrackBrick, b: &TrackBrick) -> Pairing {
    let theirs = drawn_ends(b);
    let mut candidates: Vec<Candidate> = drawn_ends(a)
        .iter()
        .enumerate()
        .flat_map(|(i, end)| {
            theirs.iter().enumerate().map(move |(j, other)| Candidate {
                ends: (i, j),
                distance: distance_studs(end.at, other.at),
                facing: nearest_step(end.steps - other.steps) == HALF_TURN,
            })
        })
        .collect();
    brick_math::sort_by(&mut candidates, |p, q| {
        p.distance
            .partial_cmp(&q.distance)
            .unwrap_or(Ordering::Equal)
    });
    match (candidates.first(), candidates.get(1)) {
        (None, _) => Pairing::Ambiguous,
        (Some(best), Some(next)) if next.distance - best.distance <= PAIRING_TIE_STUDS => {
            Pairing::Ambiguous
        }
        (Some(best), _) if best.facing => Pairing::Ends(best.ends.0, best.ends.1),
        (Some(_), _) => Pairing::Unpaired,
    }
}

fn track_links(map: &BlueBrickMap, bricks: &[TrackBrick]) -> Vec<Link> {
    let index: HashMap<BrickRef, usize> = bricks
        .iter()
        .enumerate()
        .map(|(i, brick)| (brick.brick, i))
        .collect();
    let mut links = Vec::new();
    for (a, track) in bricks.iter().enumerate() {
        let Some(brick) = brick_at(map, track.brick) else {
            continue;
        };
        for (connection, link) in brick.connections.iter().enumerate() {
            let from = ConnectionRef {
                layer: track.brick.layer,
                brick: track.brick.brick,
                connection,
            };
            let Some(to) = link.link else { continue };
            if !precedes(&from, &to) {
                continue;
            }
            let other = BrickRef {
                layer: to.layer,
                brick: to.brick,
            };
            if let Some(&b) = index.get(&other) {
                links.push(Link { from, to, a, b });
            }
        }
    }
    links
}

fn paired_edges(
    bricks: &[TrackBrick],
    links: &[Link],
    issues: &mut Vec<RelayIssue>,
) -> Vec<Vec<Edge>> {
    let pairings: Vec<Pairing> = links
        .iter()
        .map(|link| nearest_ends(&bricks[link.a], &bricks[link.b]))
        .collect();
    let mut claims: HashMap<(usize, usize), u32> = HashMap::new();
    for (link, pairing) in links.iter().zip(&pairings) {
        if let Pairing::Ends(end, other_end) = *pairing {
            *claims.entry((link.a, end)).or_default() += 1;
            *claims.entry((link.b, other_end)).or_default() += 1;
        }
    }
    let claimed_once = |brick: usize, end: usize| claims.get(&(brick, end)) == Some(&1);
    let mut edges: Vec<Vec<Edge>> = bricks.iter().map(|_| Vec::new()).collect();
    for (l, (link, pairing)) in links.iter().zip(&pairings).enumerate() {
        let (from, to) = (link.from, link.to);
        match *pairing {
            Pairing::Unpaired => issues.push(RelayIssue::Unpaired { from, to }),
            Pairing::Ambiguous => issues.push(RelayIssue::Ambiguous { from, to }),
            Pairing::Ends(end, other_end)
                if !claimed_once(link.a, end) || !claimed_once(link.b, other_end) =>
            {
                issues.push(RelayIssue::Ambiguous { from, to })
            }
            Pairing::Ends(end, other_end) => {
                edges[link.a].push(Edge {
                    end,
                    other: link.b,
                    other_end,
                    link: l,
                });
                edges[link.b].push(Edge {
                    end: other_end,
                    other: link.a,
                    other_end: end,
                    link: l,
                });
            }
        }
    }
    edges
}

fn anchor_pose(brick: &TrackBrick) -> Pose16 {
    let heading = nearest_step(brick.steps);
    let middle = box_centre(&brick.geometry.hull, heading as f64);
    let x = js_round(brick.centre.x - middle.x) as i64;
    let z = js_round(brick.centre.z - middle.z) as i64;
    Pose16::new([x, 0, 0, 0, z, 0, 0, 0], heading)
}

fn laid_piece(brick: &TrackBrick, placement: Pose16) -> RelayedPiece {
    let origin = to_studs(&placement.position);
    let middle = box_centre(&brick.geometry.hull, placement.heading as f64);
    RelayedPiece {
        brick: brick.brick,
        piece: brick.piece,
        placement,
        shift_studs: distance_studs(
            PlaneStuds {
                x: origin.x + middle.x,
                z: origin.z + middle.z,
            },
            brick.centre,
        ),
    }
}

fn turn_degrees(brick: &TrackBrick, placement: &Pose16) -> f64 {
    let order = ORDER as f64;
    let half = HALF_TURN as f64;
    let steps = (placement.heading as f64 - brick.steps + half) % order;
    (((steps + order) % order) - half) * DEGREES_PER_STEP
}

struct Laying<'a> {
    bricks: &'a [TrackBrick<'a>],
    links: &'a [Link],
    edges: &'a [Vec<Edge>],
    placements: Vec<Option<Pose16>>,
    crossed: Vec<bool>,
}

impl Laying<'_> {
    fn lay(&mut self, at: usize, issues: &mut Vec<RelayIssue>) -> RelayedComponent {
        let anchor = &self.bricks[at];
        let anchored = anchor_pose(anchor);
        self.placements[at] = Some(anchored);
        let mut pieces = Vec::new();
        let mut order = vec![at];
        let mut q = 0;
        while let Some(&i) = order.get(q) {
            q += 1;
            let brick = &self.bricks[i];
            let Some(placement) = self.placements[i] else {
                continue;
            };
            pieces.push(laid_piece(brick, placement));
            for edge in &self.edges[i] {
                if self.crossed[edge.link] {
                    continue;
                }
                self.crossed[edge.link] = true;
                let other = &self.bricks[edge.other];
                let link = &self.links[edge.link];
                let end = connector_pose(&placement, &brick.geometry.connectors[edge.end]);
                let theirs_local = other.geometry.connectors[edge.other_end];
                let Some(known) = self.placements[edge.other] else {
                    self.placements[edge.other] = Some(attach_pose16(&theirs_local, &end));
                    order.push(edge.other);
                    continue;
                };
                let theirs = connector_pose(&known, &theirs_local);
                if poses_join16(&end, &theirs) {
                    continue;
                }
                issues.push(RelayIssue::NotClosing {
                    from: link.from,
                    to: link.to,
                    gap_studs: distance_studs(to_studs(&end.position), to_studs(&theirs.position)),
                });
            }
        }
        let shift_studs = pieces
            .iter()
            .map(|piece| piece.shift_studs)
            .fold(f64::NEG_INFINITY, f64::max);
        RelayedComponent {
            pieces,
            turn_degrees: turn_degrees(anchor, &anchored),
            shift_studs,
        }
    }
}

fn quarter_turns(orientation: &DecimalText) -> Option<i64> {
    let degrees = orientation.as_str().parse::<i64>().ok()?;
    (degrees % DEGREES_PER_QUARTER_TURN == 0)
        .then(|| (-(degrees / DEGREES_PER_QUARTER_TURN)).rem_euclid(QUARTER_TURNS))
}

fn model_rotated(rot: i64, x: f64, z: f64) -> (f64, f64) {
    match rot {
        1 => (z, -x),
        2 => (-x, -z),
        3 => (-z, x),
        _ => (x, z),
    }
}

fn placed_part(
    brick: &Brick,
    at: BrickRef,
    part: usize,
    record: &PartRecord,
) -> Result<PlacedPart, RelayIssue> {
    let rot = quarter_turns(&brick.orientation).ok_or_else(|| RelayIssue::NotQuarterTurn {
        brick: at,
        orientation: brick.orientation.clone(),
    })?;
    let centre = centre_studs(brick);
    let [min_x, min_z, max_x, max_z] = record.plan;
    let (middle_x, middle_z) = model_rotated(rot, (min_x + max_x) / 2.0, (min_z + max_z) / 2.0);
    let ideal_x = centre.x * STUD_LDU - middle_x;
    let ideal_z = centre.z * STUD_LDU - middle_z;
    let x = js_round(ideal_x / STUD_LDU) * STUD_LDU;
    let z = js_round(ideal_z / STUD_LDU) * STUD_LDU;
    Ok(PlacedPart {
        brick: at,
        part,
        x: x as i64,
        z: z as i64,
        rot,
        shift_studs: planar_length(x - ideal_x, z - ideal_z) / STUD_LDU,
    })
}

fn checked_targets(map: &BlueBrickMap, query: &RelayQuery) -> Result<Vec<Target>, String> {
    let mut targets = query.targets.clone();
    brick_math::sort_by_key(&mut targets, |target| {
        let at = target.brick();
        (at.layer, at.brick)
    });
    for pair in targets.windows(2) {
        if pair[0].brick() == pair[1].brick() {
            let at = pair[0].brick();
            return Err(format!(
                "brick {} of layer {} has more than one target",
                at.brick, at.layer
            ));
        }
    }
    for target in &targets {
        let at = target.brick();
        if brick_at(map, at).is_none() {
            return Err(format!(
                "layer {} has no brick {} to place",
                at.layer, at.brick
            ));
        }
        match *target {
            Target::Track { piece, .. } if piece >= query.pieces.len() => {
                return Err(format!("there's no track piece {piece}"));
            }
            Target::Part { part, .. } if part >= query.parts.len() => {
                return Err(format!("there's no part {part}"));
            }
            _ => {}
        }
    }
    Ok(targets)
}

pub fn relay(map: &BlueBrickMap, query: &RelayQuery) -> Result<Relay, String> {
    let targets = checked_targets(map, query)?;
    let geometries = query
        .pieces
        .iter()
        .map(piece_geometry)
        .collect::<Result<Vec<PieceGeometry>, String>>()?;
    let mut bricks = Vec::new();
    let mut part_targets = Vec::new();
    for target in &targets {
        let at = target.brick();
        let Some(brick) = brick_at(map, at) else {
            continue;
        };
        match *target {
            Target::Track { piece, .. } => bricks.push(TrackBrick {
                brick: at,
                piece,
                geometry: &geometries[piece],
                altitude: &brick.altitude,
                centre: centre_studs(brick),
                steps: decimal(&brick.orientation) / DEGREES_PER_STEP,
            }),
            Target::Part { part, .. } => part_targets.push((at, brick, part)),
        }
    }
    let mut issues: Vec<RelayIssue> = bricks
        .iter()
        .filter(|brick| brick.altitude.as_str() != FLAT)
        .map(|brick| RelayIssue::Altitude {
            brick: brick.brick,
            altitude: brick.altitude.clone(),
        })
        .collect();
    let links = track_links(map, &bricks);
    let edges = paired_edges(&bricks, &links, &mut issues);
    let mut laying = Laying {
        bricks: &bricks,
        links: &links,
        edges: &edges,
        placements: vec![None; bricks.len()],
        crossed: vec![false; links.len()],
    };
    let mut components = Vec::new();
    for quarter_turns_only in [true, false] {
        for (i, brick) in bricks.iter().enumerate() {
            let quarter_turned = nearest_step(brick.steps) % QUARTER_TURN_STEPS == 0;
            if laying.placements[i].is_none() && (quarter_turned || !quarter_turns_only) {
                components.push(laying.lay(i, &mut issues));
            }
        }
    }
    let mut parts = Vec::new();
    for (at, brick, part) in part_targets {
        if brick.altitude.as_str() != FLAT {
            issues.push(RelayIssue::Altitude {
                brick: at,
                altitude: brick.altitude.clone(),
            });
        }
        match placed_part(brick, at, part, &query.parts[part]) {
            Ok(placed) => parts.push(placed),
            Err(issue) => issues.push(issue),
        }
    }
    Ok(Relay {
        components,
        parts,
        issues,
    })
}
