use brick_ldraw::export::WideZeta16;
use brick_ldraw::export::{
    DrawnPart, FieldPlacement, FieldPose, FieldShear, Group, LatticePose, LayoutFile, Model,
    ModelBody, Placement, Pose, Target,
};
use brick_math::affine::Affine;
use brick_math::zeta16::COEFFICIENTS;
use serde::Deserialize;

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct LayoutInput {
    name: String,
    title: String,
    notes: Vec<String>,
    groups: Vec<GroupInput>,
    models: Vec<ModelInput>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct GroupInput {
    name: String,
    notes: Vec<String>,
    placements: Vec<PlacementInput>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct PlacementInput {
    color: u32,
    target: TargetInput,
    pose: PoseInput,
}

#[derive(Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase", deny_unknown_fields)]
enum TargetInput {
    Part { path: String },
    Model { key: String },
}

#[derive(Deserialize)]
#[serde(
    tag = "kind",
    rename_all = "camelCase",
    rename_all_fields = "camelCase",
    deny_unknown_fields
)]
enum PoseInput {
    Lattice {
        x: f64,
        z: f64,
        y_plates: f64,
        turn: u8,
        shift: [f64; 3],
    },
    Field(Box<FieldInput>),
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct FieldInput {
    pose: FieldPoseInput,
    frame: [f64; 2],
    frame_half_steps: i64,
    y: f64,
    #[serde(default)]
    shear: Option<FieldShearInput>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct FieldPoseInput {
    position: [String; COEFFICIENTS],
    heading: i64,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct FieldShearInput {
    low: FieldPoseInput,
    high: FieldPoseInput,
    rise_plates: f64,
}

#[derive(Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase", deny_unknown_fields)]
enum ModelInput {
    Original {
        key: String,
        name: String,
        text: String,
    },
    Drawn {
        key: String,
        name: String,
        notes: Vec<String>,
        parts: Vec<DrawnPartInput>,
        source: Option<String>,
        inline: Vec<String>,
    },
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct DrawnPartInput {
    color: u32,
    reference: String,
    matrix: [f64; 12],
}

fn coefficients(values: &[String; COEFFICIENTS]) -> Result<WideZeta16, String> {
    let mut out = [0_i128; COEFFICIENTS];
    for (slot, value) in out.iter_mut().zip(values) {
        *slot = value
            .parse()
            .map_err(|_| format!("{value} is not a field coefficient this export can hold"))?;
    }
    Ok(out)
}

impl FieldPoseInput {
    fn pose(&self) -> Result<FieldPose, String> {
        Ok(FieldPose {
            position: coefficients(&self.position)?,
            heading: self.heading,
        })
    }
}

impl PoseInput {
    fn pose(&self) -> Result<Pose, String> {
        Ok(match self {
            PoseInput::Lattice {
                x,
                z,
                y_plates,
                turn,
                shift,
            } => Pose::Lattice(LatticePose {
                x: *x,
                z: *z,
                y_plates: *y_plates,
                turn: *turn,
                shift: *shift,
            }),
            PoseInput::Field(field) => {
                let FieldInput {
                    pose,
                    frame,
                    frame_half_steps,
                    y,
                    shear,
                } = field.as_ref();
                Pose::Field(Box::new(FieldPlacement {
                    pose: pose.pose()?,
                    frame: *frame,
                    frame_half_steps: *frame_half_steps,
                    y: *y,
                    shear: match shear {
                        Some(shear) => Some(FieldShear {
                            low: shear.low.pose()?,
                            high: shear.high.pose()?,
                            rise_plates: shear.rise_plates,
                        }),
                        None => None,
                    },
                }))
            }
        })
    }
}

impl ModelInput {
    fn model(self) -> Model {
        match self {
            ModelInput::Original { key, name, text } => Model {
                key,
                name,
                body: ModelBody::Original { text },
            },
            ModelInput::Drawn {
                key,
                name,
                notes,
                parts,
                source,
                inline,
            } => Model {
                key,
                name,
                body: ModelBody::Drawn {
                    notes,
                    parts: parts
                        .into_iter()
                        .map(|part| DrawnPart {
                            color: part.color,
                            reference: part.reference,
                            matrix: Affine { m: part.matrix },
                        })
                        .collect(),
                    source,
                    inline,
                },
            },
        }
    }
}

pub fn layout_file(source: &str) -> Result<LayoutFile, String> {
    let input: LayoutInput =
        serde_json::from_str(source).map_err(|e| format!("layout to export: {e}"))?;
    let groups = input
        .groups
        .into_iter()
        .map(|group| {
            let placements = group
                .placements
                .iter()
                .map(|placement| {
                    Ok(Placement {
                        color: placement.color,
                        target: match &placement.target {
                            TargetInput::Part { path } => Target::Part(path.clone()),
                            TargetInput::Model { key } => Target::Model(key.clone()),
                        },
                        pose: placement.pose.pose()?,
                    })
                })
                .collect::<Result<_, String>>()?;
            Ok(Group {
                name: group.name,
                notes: group.notes,
                placements,
            })
        })
        .collect::<Result<_, String>>()?;
    Ok(LayoutFile {
        name: input.name,
        title: input.title,
        notes: input.notes,
        groups,
        models: input.models.into_iter().map(ModelInput::model).collect(),
    })
}
