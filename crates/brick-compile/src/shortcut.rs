use brick_ldraw::ldraw::{self, ExactNumbers, Line};

const PART_SUFFIX: &str = ".dat";
const DIRECTORY_SEPARATOR: char = '/';

fn placement_text(exact: &ExactNumbers, fallback: &[f64; 12]) -> String {
    match exact {
        ExactNumbers::Matrix(numbers) => numbers
            .iter()
            .map(|number| number.exact().canonical())
            .collect::<Vec<_>>()
            .join(" "),
        _ => fallback
            .iter()
            .map(f64::to_string)
            .collect::<Vec<_>>()
            .join(" "),
    }
}

pub fn component_placements(source: &str, is_part: impl Fn(&str) -> bool) -> Vec<String> {
    let file = ldraw::parse_exact(source);
    let mut placements: Vec<String> = file
        .lines
        .iter()
        .zip(&file.exact)
        .filter_map(|(line, exact)| {
            let Line::Subfile {
                reference, matrix, ..
            } = line
            else {
                return None;
            };
            let id = reference
                .strip_suffix(PART_SUFFIX)
                .filter(|id| !id.contains(DIRECTORY_SEPARATOR) && is_part(id))?;
            Some(format!("{id} {}", placement_text(exact, &matrix.m)))
        })
        .collect();
    brick_math::sort(&mut placements);
    placements
}

#[cfg(test)]
mod tests {
    use super::component_placements;

    #[test]
    fn components_are_the_top_level_parts_a_file_places_compared_by_exact_placement() {
        let parts = ["3001", "3003"];
        let is_part = |id: &str| parts.contains(&id);
        let shortcut = "0 Shortcut\n1 4 0 -24 0 1 0 0 0 1 0 0 0 1 3001.dat\n1 16 10.50 0 0 1 0 0 0 1 0 0 0 1 3003.DAT\n1 16 0 0 0 1 0 0 0 1 0 0 0 1 stud.dat\n1 16 0 0 0 1 0 0 0 1 0 0 0 1 s/3001s01.dat\n";
        let reprinted = "0 Same parts in other colours\n1 16 10.5 0.0 0 1 0 0 0 1.000 0 0 0 1 3003.dat\n1 2 0 -24 0 1 0 0 0 1 0 0 0 1 3001.dat\n";
        let moved = "0 Moved\n1 4 0 -24 0 1 0 0 0 1 0 0 0 1 3001.dat\n1 16 10.25 0 0 1 0 0 0 1 0 0 0 1 3003.dat\n";
        let placed = component_placements(shortcut, is_part);
        assert_eq!(placed.len(), 2);
        assert_eq!(placed, component_placements(reprinted, is_part));
        assert_ne!(placed, component_placements(moved, is_part));
    }
}
