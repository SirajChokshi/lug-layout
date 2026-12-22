use std::env;
use std::fs;
use std::path::{Component, Path, PathBuf};
use std::process::{self, Command};

use super::harness::repository_file;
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

fn lexical(path: &Path) -> PathBuf {
    path.components()
        .fold(PathBuf::new(), |mut normal, component| {
            match component {
                Component::ParentDir => {
                    normal.pop();
                }
                Component::CurDir => {}
                other => normal.push(other),
            }
            normal
        })
}

fn repository_root() -> PathBuf {
    repository_file("")
        .canonicalize()
        .expect("the repository root resolves")
}

fn read_by_the_check(cargo: Command) -> PathBuf {
    lexical(&cargo_target_directory(cargo))
}

#[test]
fn with_no_override_the_check_reads_the_workspace_target() {
    let scratch = Scratch::new("none");
    assert_eq!(
        read_by_the_check(scratch.cargo()),
        repository_root().join("target")
    );
}

#[test]
fn the_check_reads_an_absolute_cargo_target_dir() {
    let scratch = Scratch::new("absolute");
    let built_into = scratch.root.join("absolute");
    let mut cargo = scratch.cargo();
    cargo.env("CARGO_TARGET_DIR", &built_into);
    assert_eq!(read_by_the_check(cargo), built_into);
}

#[test]
fn the_check_reads_a_cargo_target_dir_relative_to_the_repository_root() {
    let scratch = Scratch::new("relative");
    let built_into = scratch.root.join("relative");
    let normal = |path: &Path| -> Vec<PathBuf> {
        path.components()
            .filter(|component| matches!(component, Component::Normal(_)))
            .map(|component| PathBuf::from(component.as_os_str()))
            .collect()
    };
    let relative: PathBuf = normal(&repository_root())
        .iter()
        .map(|_| PathBuf::from(".."))
        .chain(normal(&built_into))
        .collect();
    let mut cargo = scratch.cargo();
    cargo.env("CARGO_TARGET_DIR", &relative);
    assert_eq!(read_by_the_check(cargo), built_into);
}

#[test]
fn the_check_reads_cargo_build_target_dir() {
    let scratch = Scratch::new("build-env");
    let built_into = scratch.root.join("build-env");
    let mut cargo = scratch.cargo();
    cargo.env("CARGO_BUILD_TARGET_DIR", &built_into);
    assert_eq!(read_by_the_check(cargo), built_into);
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
    assert_eq!(read_by_the_check(scratch.cargo()), built_into);
}
