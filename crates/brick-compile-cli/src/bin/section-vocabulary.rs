use std::fs;
use std::process::ExitCode;

use brick_compile_cli::{shadow_texts, Flags};
use brick_extract::SectionVocabulary;

fn run() -> Result<(), String> {
    let flags = Flags::read()?;
    let shadow = flags.path("--shadow")?;
    let texts = shadow_texts(&shadow);
    if texts.is_empty() {
        return Err(format!("{} holds no shadow files", shadow.display()));
    }
    let vocabulary = SectionVocabulary::from_metas(texts.iter().map(String::as_str));
    let text = serde_json::to_string(&vocabulary.to_json()).map_err(|e| e.to_string())?;
    let out = flags.path("--out")?;
    fs::write(&out, text).map_err(|e| format!("{}: {e}", out.display()))
}

fn main() -> ExitCode {
    match run() {
        Ok(()) => ExitCode::SUCCESS,
        Err(message) => {
            eprintln!("section-vocabulary: {message}");
            ExitCode::FAILURE
        }
    }
}
