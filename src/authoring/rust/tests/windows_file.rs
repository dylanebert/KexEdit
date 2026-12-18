#![cfg(all(windows, feature = "cli"))]

use std::{
    fs::{self, OpenOptions},
    os::windows::fs::OpenOptionsExt,
    path::PathBuf,
    process::{Command, Output},
    time::{SystemTime, UNIX_EPOCH},
};

const RIDE: &str = include_str!("../../first-drop.kex");
const EDIT: &str = r#"[{"p":["initial","speed"],"od":6.7,"oi":0}]"#;

struct Case(PathBuf);

impl Case {
    fn new() -> Self {
        let stamp = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let dir = std::env::temp_dir().join(format!("kx-{}-{stamp}", std::process::id()));
        fs::create_dir(&dir).unwrap();
        let case = Self(dir);
        fs::write(case.0.join("ride.kex"), RIDE).unwrap();
        case
    }

    fn run(&self, args: &[&str]) -> Output {
        Command::new(env!("CARGO_BIN_EXE_kexedit"))
            .current_dir(&self.0)
            .args(args)
            .output()
            .unwrap()
    }

    fn refuse(&self, args: &[&str], diagnostic: &str) -> String {
        let result = self.run(args);
        assert_eq!(result.status.code(), Some(1), "{args:?}: {result:?}");
        assert!(result.stdout.is_empty(), "{args:?}: {result:?}");
        let stderr = String::from_utf8(result.stderr).unwrap();
        assert!(stderr.contains(diagnostic), "{args:?}: {stderr}");
        assert_eq!(fs::read(self.0.join("ride.kex")).unwrap(), RIDE.as_bytes());
        stderr
    }

    fn only_ride_remains(&self) {
        let entries: Vec<_> = fs::read_dir(&self.0)
            .unwrap()
            .map(|entry| entry.unwrap().file_name())
            .collect();
        assert_eq!(entries, ["ride.kex"], "unexpected staging, lock or output");
    }
}

impl Drop for Case {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

#[test]
fn held_lock_and_denied_replacement_preserve_bytes_then_allow_retry() {
    let case = Case::new();
    let apply = ["apply", "ride.kex", EDIT];
    let lock = case.0.join("ride.kex.kexedit-lock");
    fs::create_dir(&lock).unwrap();
    case.refuse(&apply, "ride is locked by another writer");
    fs::remove_dir(&lock).expect("refused writer removed the held lock");
    case.only_ride_remains();

    // FILE_SHARE_READ | FILE_SHARE_WRITE, deliberately not FILE_SHARE_DELETE.
    let held = OpenOptions::new()
        .read(true)
        .share_mode(0x1 | 0x2)
        .open(case.0.join("ride.kex"))
        .unwrap();
    let stderr = case.refuse(&apply, "cannot replace ride:");
    assert!(stderr.ends_with("\nNo changes written.\n"), "{stderr}");
    case.only_ride_remains();

    drop(held);
    let applied = case.run(&apply);
    assert!(applied.status.success(), "retry: {applied:?}");
    assert!(applied.stderr.is_empty(), "retry: {applied:?}");
    assert_eq!(
        fs::read(case.0.join("ride.kex")).unwrap(),
        RIDE.replace("\"speed\": 6.7", "\"speed\": 0").as_bytes()
    );
    case.only_ride_remains();
}

#[test]
fn unix_only_commands_refuse_without_side_effects() {
    let case = Case::new();
    for args in [
        &["host", "ride.kex", "--target", "ride.sock"][..],
        &["get", "--target", "ride.sock"],
        &["stop", "--target", "ride.sock"],
    ] {
        case.refuse(args, "Live targets require Unix sockets.");
    }
    for args in [
        &["capture", "ride.kex", "--output", "drop.png"][..],
        &["capture", "--target", "ride.sock", "--output", "drop.png"],
    ] {
        case.refuse(args, "capture: requires a Unix executable");
    }
    case.only_ride_remains();
}
