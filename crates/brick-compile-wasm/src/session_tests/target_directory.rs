use std::env;
use std::fs;
use std::path::PathBuf;
use std::process::{self, Command};

use super::host_interface::cargo_target_directory;

struct Scratch {
    root: PathBuf,
}

impl Scratch {
    fn new(source: &str) -> Self {
        let root = env::temp_dir().join(format!("brr-host-interface-{source}-{}", process::id()));
        fs::create_dir_all(root.join("cargo-home")).expect("a scratch cargo home");
        Self {
            root: root.canonicalize().expect("the scratch directory resolves"),
        }
    }

    fn cargo_home(&self) -> PathBuf {
        self.root.join("cargo-home")
    }

    fn cargo(&self) -> Command {
        let mut cargo = Command::new(env!("CARGO"));
        cargo
            .env_remove("CARGO_TARGET_DIR")
            .env_remove("CARGO_BUILD_TARGET_DIR")
            .env("CARGO_HOME", self.cargo_home());
        cargo
    }
}

impl Drop for Scratch {
    fn drop(&mut self) {
        fs::remove_dir_all(&self.root).ok();
    }
}

#[test]
fn the_check_reads_an_absolute_cargo_target_dir() {
    let scratch = Scratch::new("absolute");
    let built_into = scratch.root.join("absolute");
    let mut cargo = scratch.cargo();
    cargo.env("CARGO_TARGET_DIR", &built_into);
    assert_eq!(cargo_target_directory(cargo), built_into);
}

#[test]
fn the_check_reads_a_cargo_config_build_target_dir() {
    let scratch = Scratch::new("config");
    let built_into = scratch.root.join("config");
    fs::write(
        scratch.cargo_home().join("config.toml"),
        format!(
            "[build]\ntarget-dir = {:?}\n",
            built_into.display().to_string()
        ),
    )
    .expect("a scratch cargo config");
    assert_eq!(cargo_target_directory(scratch.cargo()), built_into);
}
