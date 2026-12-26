use std::collections::{BTreeMap, BTreeSet, HashMap};

use crate::ldraw::normalize_reference;

const EXCHANGE_META: &str = "BUFEXCHG";
const STORE: &str = "STORE";
const RETRIEVE: &str = "RETRIEVE";
const SUBFILE_KIND: &str = "1";
const MATRIX_TOKENS: usize = 12;
const DRAWING_KINDS: [&str; 5] = ["1", "2", "3", "4", "5"];

enum Step<'a> {
    Store(&'a str),
    Retrieve(&'a str),
    Draw,
    Other,
}

fn step(line: &str) -> Step<'_> {
    let mut tokens = line.split_whitespace();
    let Some(kind) = tokens.next() else {
        return Step::Other;
    };
    if DRAWING_KINDS.contains(&kind) {
        return Step::Draw;
    }
    if kind != "0"
        || !tokens
            .next()
            .is_some_and(|word| word.eq_ignore_ascii_case(EXCHANGE_META))
    {
        return Step::Other;
    }
    match (tokens.next(), tokens.next()) {
        (Some(buffer), Some(action)) if action.eq_ignore_ascii_case(STORE) => Step::Store(buffer),
        (Some(buffer), Some(action)) if action.eq_ignore_ascii_case(RETRIEVE) => {
            Step::Retrieve(buffer)
        }
        _ => Step::Other,
    }
}

fn brick(line: &str) -> Option<(&str, String)> {
    let mut tokens = line.split_whitespace();
    if tokens.next()? != SUBFILE_KIND {
        return None;
    }
    let color = tokens.next()?;
    let name: Vec<&str> = tokens.skip(MATRIX_TOKENS).collect();
    (!name.is_empty()).then(|| (color, normalize_reference(&name.join(" "))))
}

fn never_drawn_again(lines: &[&str], hidden: &[usize], retrieve: usize) -> Vec<usize> {
    let mut again: HashMap<(&str, String), usize> = HashMap::new();
    for line in &lines[retrieve..] {
        if let Some(brick) = brick(line) {
            *again.entry(brick).or_default() += 1;
        }
    }
    hidden
        .iter()
        .copied()
        .filter(|&index| {
            brick(lines[index]).is_some_and(|brick| match again.get_mut(&brick) {
                Some(left) if *left > 0 => {
                    *left -= 1;
                    false
                }
                _ => true,
            })
        })
        .collect()
}

fn retrieves_a_buffer(body: &str) -> bool {
    body.lines()
        .any(|line| matches!(step(line), Step::Retrieve(_)))
}

pub(crate) fn without_step_previews(body: String) -> String {
    if !retrieves_a_buffer(&body) {
        return body;
    }
    let lines: Vec<&str> = body.lines().collect();
    let mut shown: BTreeSet<usize> = BTreeSet::new();
    let mut buffers: HashMap<String, BTreeSet<usize>> = HashMap::new();
    let mut hidden_at: BTreeMap<usize, usize> = BTreeMap::new();
    for (index, line) in lines.iter().enumerate() {
        match step(line) {
            Step::Store(buffer) => {
                buffers.insert(buffer.to_ascii_uppercase(), shown.clone());
            }
            Step::Retrieve(buffer) => {
                let restored = buffers
                    .get(&buffer.to_ascii_uppercase())
                    .cloned()
                    .unwrap_or_default();
                hidden_at.extend(shown.difference(&restored).map(|&line| (line, index)));
                shown = restored;
            }
            Step::Draw => {
                shown.insert(index);
            }
            Step::Other => {}
        }
    }
    hidden_at.retain(|line, _| !shown.contains(line));
    if hidden_at.is_empty() {
        return body;
    }
    let mut hidden_by: BTreeMap<usize, Vec<usize>> = BTreeMap::new();
    for (&line, &retrieve) in &hidden_at {
        hidden_by.entry(retrieve).or_default().push(line);
    }
    for (&retrieve, hidden) in &hidden_by {
        for line in never_drawn_again(&lines, hidden, retrieve) {
            hidden_at.remove(&line);
        }
    }
    let mut out = String::with_capacity(body.len());
    for (index, line) in lines.iter().enumerate() {
        if !hidden_at.contains_key(&index) {
            out.push_str(line);
        }
        out.push('\n');
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    fn drawn(source: &str) -> Vec<String> {
        without_step_previews(source.to_string())
            .lines()
            .filter(|line| matches!(step(line), Step::Draw))
            .map(|line| line.split_whitespace().last().unwrap().to_string())
            .collect()
    }

    fn part(name: &str) -> String {
        format!("1 4 0 0 0 1 0 0 0 1 0 0 0 1 {name}\n")
    }

    #[test]
    fn a_brick_shown_hovering_and_then_placed_is_in_the_model_once() {
        let source = [
            &part("base.dat"),
            "0 BUFEXCHG A STORE\n",
            &part("seated.dat"),
            "0 STEP\n0 BUFEXCHG B STORE\n",
            "3 4 0 0 0 1 0 0 0 0 1\n",
            "0 bufexchg a retrieve\n",
            &part("seated.dat"),
        ]
        .concat();
        assert_eq!(drawn(&source), ["base.dat", "seated.dat"]);
        assert_eq!(
            without_step_previews(source.clone()).lines().count(),
            source.lines().count()
        );
    }

    #[test]
    fn a_brick_that_is_exchanged_away_and_never_drawn_again_stays() {
        let source = [
            "0 BUFEXCHG B STORE\n",
            &part("hull.dat"),
            "0 BUFEXCHG A STORE\n0 BUFEXCHG B RETRIEVE\n",
            &part("plate.dat"),
            &part("mast.dat"),
            &part("mast.dat"),
            "0 BUFEXCHG A RETRIEVE\n",
            &part("mast.dat"),
        ]
        .concat();
        assert_eq!(
            drawn(&source),
            ["hull.dat", "plate.dat", "mast.dat", "mast.dat"]
        );
    }

    #[test]
    fn a_brick_shown_hovering_in_two_steps_is_in_the_model_once() {
        let preview = format!(
            "0 BUFEXCHG A STORE\n{}0 BUFEXCHG A RETRIEVE\n",
            part("roof.dat")
        );
        let source = [&*preview, &*preview, &part("roof.dat")].concat();
        assert_eq!(drawn(&source), ["roof.dat"]);
    }

    #[test]
    fn a_body_that_retrieves_nothing_is_unchanged() {
        let source = format!("{}0 BUFEXCHG A STORE\r\n{}", part("a.dat"), part("b.dat"));
        assert_eq!(without_step_previews(source.clone()), source);
    }
}
