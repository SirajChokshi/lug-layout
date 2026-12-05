use std::collections::{BTreeMap, HashMap};
use std::fs;
use std::path::Path;

use brick_compile::ldraw::normalize_reference;
use brick_compile::library::Library;
use serde_json::Value;

use crate::errata::{parse_omr_errata, OmrErratum};
use crate::read_json;

pub struct FsLibrary {
    pub files: HashMap<String, String>,
}

impl Library for FsLibrary {
    fn source(&self, path: &str) -> Option<&str> {
        self.files.get(path).map(String::as_str)
    }
}

pub fn collect(
    root: &Path,
    dir: &Path,
    files: &mut HashMap<String, String>,
) -> std::io::Result<()> {
    for entry in fs::read_dir(dir)? {
        let path = entry?.path();
        if path.is_dir() {
            collect(root, &path, files)?;
            continue;
        }
        let relative = path
            .strip_prefix(root)
            .map_err(std::io::Error::other)?
            .to_string_lossy()
            .replace('\\', "/")
            .to_lowercase();
        files.insert(
            relative,
            String::from_utf8_lossy(&fs::read(&path)?).into_owned(),
        );
    }
    Ok(())
}

pub struct ThirdPartyPart {
    pub namespace: String,
    pub source: String,
    pub vendor: String,
    pub name: String,
}

#[derive(Default)]
pub struct ThirdParty {
    pub parts: Vec<ThirdPartyPart>,
    pub files: Vec<String>,
}

pub struct ThirdPartyInputs<'a> {
    pub config: &'a Path,
    pub root: &'a Path,
    pub catalog: &'a Path,
}

fn json_str<'a>(value: &'a Value, label: &str) -> Result<&'a str, String> {
    value.as_str().ok_or(format!("{label} must be a string"))
}

pub fn third_party_parts(
    inputs: Option<ThirdPartyInputs<'_>>,
    files: &mut HashMap<String, String>,
) -> Result<ThirdParty, String> {
    let Some(ThirdPartyInputs {
        config,
        root,
        catalog,
    }) = inputs
    else {
        return Ok(ThirdParty::default());
    };
    let config = read_json(config)?;
    let catalog = read_json(catalog)?;
    let catalog_parts: Vec<&str> = catalog["pieces"]
        .as_array()
        .ok_or("trackCatalog.pieces must be an array")?
        .iter()
        .filter_map(|piece| piece["part"].as_str())
        .collect();
    let mut third_party = ThirdParty::default();
    for source in config["sources"]
        .as_array()
        .ok_or("third-party sources must be an array")?
    {
        let id = json_str(&source["id"], "a third-party source id")?;
        let namespace = json_str(&source["namespace"], "a third-party namespace")?;
        let vendor = json_str(&source["vendor"], "a third-party vendor")?;
        let directory = root.join(namespace);
        let mut source_files = HashMap::new();
        collect(&directory, &directory, &mut source_files)
            .map_err(|e| format!("{}: {e}", directory.display()))?;
        for (path, text) in source_files {
            if files.contains_key(&path) {
                return Err(format!(
                    "{id}: {path} would shadow the LDraw file of the same name"
                ));
            }
            third_party.files.push(path.clone());
            files.insert(path, text);
        }
        let prefix = format!("{namespace}:");
        for part in &catalog_parts {
            if let Some(name) = part.strip_prefix(&prefix) {
                third_party.parts.push(ThirdPartyPart {
                    namespace: namespace.to_string(),
                    source: id.to_string(),
                    vendor: vendor.to_string(),
                    name: name.to_string(),
                });
            }
        }
    }
    third_party.files.sort();
    Ok(third_party)
}

pub fn acknowledged_not_drawn(
    entry: &Value,
    file: &str,
) -> Result<BTreeMap<String, String>, String> {
    let mut acknowledged = BTreeMap::new();
    for item in entry["notDrawn"].as_array().cloned().unwrap_or_default() {
        let (Some(section), Some(reason)) = (item["section"].as_str(), item["reason"].as_str())
        else {
            return Err(format!(
                "{file}: notDrawn entries need a section and a reason"
            ));
        };
        acknowledged.insert(normalize_reference(section), reason.to_string());
    }
    Ok(acknowledged)
}

pub fn read_errata(path: &Path) -> Result<Vec<OmrErratum>, String> {
    parse_omr_errata(&read_json(path)?).map_err(|e| format!("{}: {e}", path.display()))
}
