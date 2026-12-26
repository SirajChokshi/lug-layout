use std::collections::{BTreeMap, HashSet};
use std::fs;
use std::io::{self, Read, Write};
use std::path::Path;
use std::process::ExitCode;

use brick_compile::shortcut::component_placements;
use brick_compile_cli::{stem, PART_EXTENSION, PART_FOLDER};
use brick_ldraw::ldraw::{recolored_subfile_line, rereferenced_subfile_line};
use brick_ldraw::model::{model_part_uses_with, PartUse};
use serde_json::{json, Value};

const PART_ID_PREFIX: &str = "ldraw:";
const SIGNATURE_SEPARATOR: &str = "\u{0}";
const CARRIAGE_RETURN: char = '\r';

fn text<'a>(value: &'a Value, field: &str) -> Result<&'a str, String> {
    value[field]
        .as_str()
        .ok_or(format!("{field} must be a string"))
}

fn part_id(reference: &str) -> String {
    format!("{PART_ID_PREFIX}{}", stem(reference))
}

fn use_json(found: &PartUse, lines: &[&str]) -> Value {
    json!({
        "part": part_id(&found.part),
        "color": found.color,
        "quantity": found.quantity,
        "inherited": found.inherited,
        "lines": found
            .lines
            .iter()
            .map(|&line| json!({
                "line": line,
                "text": lines
                    .get(line - 1)
                    .map_or("", |text| text.trim_end_matches(CARRIAGE_RETURN)),
            }))
            .collect::<Vec<_>>(),
    })
}

fn model_uses(model: &Value) -> Result<Value, String> {
    let name = text(model, "name")?;
    let path = text(model, "path")?;
    let bytes = fs::read(path).map_err(|e| format!("{path}: {e}"))?;
    let source = String::from_utf8_lossy(&bytes);
    let uses = model_part_uses_with(&source, brick_compile_cli::flexible_donors())
        .map_err(|e| format!("{name}: {e}"))?;
    let lines: Vec<&str> = source.lines().collect();
    Ok(json!({
        "name": name,
        "uses": uses.iter().map(|found| use_json(found, &lines)).collect::<Vec<_>>(),
    }))
}

fn top_level_parts(root: &Path) -> Result<Vec<String>, String> {
    let folder = root.join(PART_FOLDER);
    let mut parts = Vec::new();
    for entry in fs::read_dir(&folder).map_err(|e| format!("{}: {e}", folder.display()))? {
        let entry = entry.map_err(|e| e.to_string())?;
        let name = entry.file_name().to_string_lossy().to_lowercase();
        if entry.path().is_file() && name.ends_with(PART_EXTENSION) {
            parts.push(name);
        }
    }
    parts.sort_unstable();
    Ok(parts)
}

fn same_component_groups(root: &Path) -> Result<Vec<Vec<String>>, String> {
    let files = top_level_parts(root)?;
    let ids: HashSet<&str> = files
        .iter()
        .map(|file| file.trim_end_matches(PART_EXTENSION))
        .collect();
    let mut groups: BTreeMap<String, Vec<String>> = BTreeMap::new();
    for file in &files {
        let path = root.join(PART_FOLDER).join(file);
        let bytes = fs::read(&path).map_err(|e| format!("{}: {e}", path.display()))?;
        let placements =
            component_placements(&String::from_utf8_lossy(&bytes), |id| ids.contains(id));
        if !placements.is_empty() {
            groups
                .entry(placements.join(SIGNATURE_SEPARATOR))
                .or_default()
                .push(part_id(file));
        }
    }
    Ok(groups
        .into_values()
        .filter(|group| group.len() > 1)
        .collect())
}

fn uses(request: &Value) -> Result<Value, String> {
    let models = request["models"]
        .as_array()
        .ok_or("models must be an array")?
        .iter()
        .map(model_uses)
        .collect::<Result<Vec<_>, _>>()?;
    let groups = same_component_groups(Path::new(text(request, "ldraw")?))?;
    Ok(json!({ "models": models, "sameComponents": groups }))
}

fn rewritten_line(index: usize, edit: &Value) -> Result<Value, String> {
    let line = text(edit, "text")?;
    let rewritten = match (edit["color"].as_u64(), edit["part"].as_str()) {
        (Some(color), None) => {
            let color = u32::try_from(color).map_err(|e| format!("edit {index}: {e}"))?;
            recolored_subfile_line(line, color)
        }
        (None, Some(part)) => {
            let id = part
                .strip_prefix(PART_ID_PREFIX)
                .ok_or(format!("edit {index}: {part} is not an LDraw part id"))?;
            rereferenced_subfile_line(line, &format!("{id}{PART_EXTENSION}"))
        }
        _ => return Err(format!("edit {index} must name either a colour or a part")),
    };
    rewritten
        .map(Value::from)
        .ok_or(format!("edit {index}: {line:?} is not a subfile line"))
}

fn rewrite(request: &Value) -> Result<Value, String> {
    let lines = request["lines"]
        .as_array()
        .ok_or("lines must be an array")?
        .iter()
        .enumerate()
        .map(|(index, edit)| rewritten_line(index, edit))
        .collect::<Result<Vec<_>, _>>()?;
    Ok(json!({ "lines": lines }))
}

fn run() -> Result<Value, String> {
    let mut input = String::new();
    io::stdin()
        .read_to_string(&mut input)
        .map_err(|e| e.to_string())?;
    let request: Value = serde_json::from_str(&input).map_err(|e| e.to_string())?;
    match request["op"].as_str() {
        Some("uses") => uses(&request),
        Some("rewrite") => rewrite(&request),
        other => Err(format!("unknown op {other:?}")),
    }
}

fn main() -> ExitCode {
    match run() {
        Ok(output) => {
            let mut stdout = io::stdout().lock();
            match writeln!(stdout, "{output}") {
                Ok(()) => ExitCode::SUCCESS,
                Err(e) => {
                    eprintln!("omr-part-uses: {e}");
                    ExitCode::FAILURE
                }
            }
        }
        Err(e) => {
            eprintln!("omr-part-uses: {e}");
            ExitCode::FAILURE
        }
    }
}
