use std::collections::HashMap;

const EXCHANGE_META: &str = "BUFEXCHG";
const STORE: &str = "STORE";
const RETRIEVE: &str = "RETRIEVE";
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

pub(crate) fn shown_at_the_end(body: String) -> String {
    let mut shown: Vec<usize> = Vec::new();
    let mut buffers: HashMap<String, Vec<usize>> = HashMap::new();
    let mut exchanged = false;
    for (index, line) in body.lines().enumerate() {
        match step(line) {
            Step::Store(buffer) => {
                buffers.insert(buffer.to_ascii_uppercase(), shown.clone());
            }
            Step::Retrieve(buffer) => {
                exchanged = true;
                shown = buffers
                    .get(&buffer.to_ascii_uppercase())
                    .cloned()
                    .unwrap_or_default();
            }
            Step::Draw => shown.push(index),
            Step::Other => {}
        }
    }
    if !exchanged {
        return body;
    }
    let mut kept = shown.into_iter().peekable();
    let mut out = String::with_capacity(body.len());
    for (index, line) in body.lines().enumerate() {
        if !matches!(step(line), Step::Draw) || kept.next_if_eq(&index).is_some() {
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
        shown_at_the_end(source.to_string())
            .lines()
            .filter(|line| matches!(step(line), Step::Draw))
            .map(|line| line.split_whitespace().last().unwrap().to_string())
            .collect()
    }

    fn part(name: &str) -> String {
        format!("1 4 0 0 0 1 0 0 0 1 0 0 0 1 {name}\n")
    }

    #[test]
    fn retrieving_a_buffer_drops_what_was_drawn_since_it_was_stored() {
        let source = [
            &part("base.dat"),
            "0 BUFEXCHG A STORE\n",
            &part("hovering.dat"),
            "0 STEP\n0 BUFEXCHG B STORE\n",
            &part("arrow.dat"),
            "0 bufexchg a retrieve\n",
            &part("seated.dat"),
        ]
        .concat();
        assert_eq!(drawn(&source), ["base.dat", "seated.dat"]);
        assert_eq!(
            shown_at_the_end(source.clone()).lines().count(),
            source.lines().count()
        );
    }

    #[test]
    fn a_later_buffer_brings_back_what_an_earlier_retrieve_dropped() {
        let source = [
            "0 BUFEXCHG B STORE\n",
            &part("hull.dat"),
            "0 BUFEXCHG A STORE\n0 BUFEXCHG B RETRIEVE\n",
            &part("detail.dat"),
            "0 BUFEXCHG A RETRIEVE\n",
            &part("mast.dat"),
        ]
        .concat();
        assert_eq!(drawn(&source), ["hull.dat", "mast.dat"]);
    }

    #[test]
    fn a_body_that_retrieves_nothing_is_unchanged() {
        let source = format!("{}0 BUFEXCHG A STORE\r\n{}", part("a.dat"), part("b.dat"));
        assert_eq!(shown_at_the_end(source.clone()), source);
    }
}
