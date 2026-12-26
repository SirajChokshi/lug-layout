use brick_ldraw::model::{ModelError, MAX_SUBMODEL_DEPTH};
use brick_outcome::{Code, Reason, Subject, CORE};
use brick_solid::lattice::LatticeError;
use brick_solid::seat::Seating;

pub const EMPTY_FILE: Code = Code::new(CORE, "empty-file");
pub const NOT_LDRAW: Code = Code::new(CORE, "not-ldraw");
pub const DAMAGED_LINES: Code = Code::new(CORE, "damaged-lines");
pub const NO_PARTS: Code = Code::new(CORE, "no-parts");
pub const SUBMODEL_LOOP: Code = Code::new(CORE, "submodel-loop");
pub const SUBMODEL_TOO_DEEP: Code = Code::new(CORE, "submodel-too-deep");
pub const OFF_GRID: Code = Code::new(CORE, "off-grid");

pub fn model_reason(error: &ModelError) -> Option<Reason> {
    let reason = match error {
        ModelError::Empty => Reason::new(EMPTY_FILE),
        ModelError::NotLdraw { count } => Reason::new(NOT_LDRAW).counted(line_count(*count)),
        ModelError::DamagedLines { count } => {
            Reason::new(DAMAGED_LINES).counted(line_count(*count))
        }
        ModelError::NoParts => Reason::new(NO_PARTS),
        ModelError::SubmodelLoop { files } => sections_reason(SUBMODEL_LOOP, loop_members(files)),
        ModelError::SubmodelTooDeep { file } => {
            sections_reason(SUBMODEL_TOO_DEEP, std::slice::from_ref(file))
                .counted(MAX_SUBMODEL_DEPTH as u32)
        }
        ModelError::TooManyPlacements
        | ModelError::TooManyLooseTriangles
        | ModelError::StaleIdentification { .. }
        | ModelError::UnreachedIdentification { .. }
        | ModelError::CarriedInstanceMissing { .. }
        | ModelError::TranslucentFileColoursExhausted
        | ModelError::FinishedFileColoursExhausted => return None,
    };
    Some(reason)
}

fn loop_members(files: &[String]) -> &[String] {
    files.split_last().map_or(files, |(_, members)| members)
}

fn line_count(count: usize) -> u32 {
    u32::try_from(count).unwrap_or(u32::MAX)
}

fn sections_reason(code: Code, names: &[String]) -> Reason {
    names
        .iter()
        .filter_map(|name| Subject::section(name).ok())
        .map(|subject| {
            let name = subject.id().to_string();
            subject.named(name)
        })
        .fold(Reason::new(code), Reason::about)
}

pub fn seating_reason(seating: &Seating) -> Option<Reason> {
    seating.issue()?;
    let code = match seating.lattice {
        Err(LatticeError::NoInstances) => NO_PARTS,
        _ => OFF_GRID,
    };
    Some(Reason::new(code))
}

#[cfg(test)]
mod tests {
    use super::*;
    use brick_ldraw::model::{bake_model, bake_model_with, BakeOptions, Carry};

    #[test]
    fn a_file_that_draws_nothing_says_whether_it_is_empty_not_ldraw_or_only_comments() {
        let refused = [
            "",
            " \n\n",
            "Milk 2L\nEggs\n",
            "\u{1}\u{7f}garbage\n",
            "0 a model of nothing\n0 Author: me\n",
            "0 FILE main.ldr\n0 Name: main.ldr\n",
            "0 FILE main.ldr\n1 16 0 0 0 1 0 0 0 1 0 0 0 1 grid.ldr\n0 FILE grid.ldr\n0 // a layer not drawn yet\n",
        ]
        .map(|source| {
            bake_model(source)
                .err()
                .and_then(|error| model_reason(&error))
                .map(|reason| reason.code().to_string())
        });
        assert_eq!(
            refused,
            [
                "core:empty-file",
                "core:empty-file",
                "core:not-ldraw",
                "core:not-ldraw",
                "core:no-parts",
                "core:no-parts",
                "core:no-parts",
            ]
            .map(|code| Some(code.to_string()))
        );
    }

    #[test]
    fn a_file_that_draws_nothing_is_refused_for_damaged_lines_first_then_for_lines_that_are_not_ldraw_then_as_comments_only(
    ) {
        let refused = [
            "0 my part\n1 16 0 0 0 1 0 0 0 1 0 0 0 1\n",
            "3 16 0 0 0 1 0 0 0 1\n",
            "0 my part\nshopping list\n2 24 0 0 0 1 1\n4 16 0 0 0\n",
            "0 Shopping\nMilk 2L\nEggs\n",
            "Milk 2L\nEggs\n",
            "0 a model of nothing\n0 Author: me\n",
        ]
        .map(|source| {
            bake_model(source)
                .err()
                .and_then(|error| model_reason(&error))
                .map(|reason| (reason.code().to_string(), reason.count()))
        });
        assert_eq!(
            refused,
            [
                Some(("core:damaged-lines".to_string(), Some(1))),
                Some(("core:damaged-lines".to_string(), Some(1))),
                Some(("core:damaged-lines".to_string(), Some(2))),
                Some(("core:not-ldraw".to_string(), Some(2))),
                Some(("core:not-ldraw".to_string(), Some(2))),
                Some(("core:no-parts".to_string(), None)),
            ]
        );
    }

    #[test]
    fn submodels_that_include_each_other_are_named_in_the_order_they_loop() {
        let source = "0 FILE main.ldr\n1 16 0 0 0 1 0 0 0 1 0 0 0 1 a.ldr\n0 FILE a.ldr\n1 16 0 0 0 1 0 0 0 1 0 0 0 1 b.ldr\n1 4 0 0 0 1 0 0 0 1 0 0 0 1 3001.dat\n0 FILE b.ldr\n1 16 0 0 0 1 0 0 0 1 0 0 0 1 a.ldr\n";
        let reason = bake_model(source)
            .err()
            .and_then(|error| model_reason(&error));
        let named: Option<Vec<&str>> = reason
            .as_ref()
            .map(|reason| reason.subjects().iter().filter_map(Subject::name).collect());
        assert_eq!(
            (reason.as_ref().map(|r| r.code().to_string()), named),
            (
                Some("core:submodel-loop".to_string()),
                Some(vec!["a.ldr", "b.ldr"])
            )
        );
    }

    #[test]
    fn a_recorded_carry_naming_an_instance_the_model_lacks_carries_no_reason() {
        let source = "0 FILE main.ldr\n1 4 0 0 0 1 0 0 0 1 0 0 0 1 3001.dat\n1 4 20 0 0 1 0 0 0 1 0 0 0 1 3001.dat\n";
        let carried = vec![Carry {
            parts: vec![5],
            via: 1,
            onto: 0,
        }];
        let error = bake_model_with(
            source,
            BakeOptions {
                carried,
                ..BakeOptions::default()
            },
        )
        .err();
        assert_eq!(
            (
                error.clone(),
                error
                    .as_ref()
                    .and_then(model_reason)
                    .map(|r| r.code().to_string())
            ),
            (
                Some(ModelError::CarriedInstanceMissing {
                    instance: 5,
                    instances: 2
                }),
                None
            )
        );
    }

    #[test]
    fn submodels_nested_past_the_limit_name_the_section_where_the_nesting_stops() {
        let depth = MAX_SUBMODEL_DEPTH + 2;
        let source: String = (0..depth)
            .map(|level| {
                let line = if level + 1 < depth {
                    format!("1 16 0 0 0 1 0 0 0 1 0 0 0 1 level{}.ldr", level + 1)
                } else {
                    "1 4 0 0 0 1 0 0 0 1 0 0 0 1 3001.dat".to_string()
                };
                format!("0 FILE level{level}.ldr\n{line}\n")
            })
            .collect();
        let reason = bake_model(&source)
            .err()
            .and_then(|error| model_reason(&error));
        assert_eq!(
            reason.map(|reason| (
                reason.code().to_string(),
                reason
                    .subjects()
                    .iter()
                    .filter_map(Subject::name)
                    .map(str::to_string)
                    .collect::<Vec<_>>(),
                reason.count()
            )),
            Some((
                "core:submodel-too-deep".to_string(),
                vec![format!("level{}.ldr", MAX_SUBMODEL_DEPTH + 1)],
                Some(MAX_SUBMODEL_DEPTH as u32)
            ))
        );
    }
}
