use std::{
    ffi::OsString,
    fs::{self, DirBuilder, OpenOptions},
    io::{self, Write},
    path::{Path, PathBuf},
    process,
    sync::atomic::{AtomicU64, Ordering},
};

use kexedit_authoring::{
    ComponentRefusal, FileRevision, LaneBatchError, SavedRide, Value, apply_lane_batch_detailed,
    open_saved_ride, read_edit_ops, save_lane_document, serialize_edit_inverse,
};

#[derive(Clone, Copy, Debug, PartialEq)]
pub enum Edit {
    Apply,
    Undo,
}

#[derive(Debug, PartialEq)]
pub enum Ops<'a> {
    Inline(&'a str),
    File(&'a str),
}

pub fn commit(path: &str, edit: Edit, input: Ops<'_>) -> Result<String, String> {
    let file = fs::canonicalize(path).map_err(|err| format!("{path}: {err}"))?;
    let mut lock = OsString::from(file.as_os_str());
    lock.push(".kexedit-lock");
    let lock = PathBuf::from(lock);
    let _lock = PrivateDir::create(lock).map_err(|err| {
        if err.kind() == io::ErrorKind::AlreadyExists {
            format!("{}: ride is locked by another writer. Stop the host or wait for the edit to finish.", file.display())
        } else {
            format!("{}: cannot lock ride: {err}", file.display())
        }
    })?;

    let text = fs::read_to_string(&file).map_err(|err| format!("{path}: {err}"))?;
    let SavedRide::Shaped(document) =
        open_saved_ride(&text).map_err(|err| String::from_utf16_lossy(&err))?
    else {
        let verb = if edit == Edit::Apply { "apply" } else { "undo" };
        return Err(format!("{verb} requires a version 5 ride"));
    };
    let ops_file;
    let ops = read_edit_ops(match input {
        Ops::Inline(text) => text,
        Ops::File(path) => {
            ops_file = fs::read_to_string(path).map_err(|err| format!("{path}: {err}"))?;
            &ops_file
        }
    })?;
    let Value::Array(components) = ops.get(ops.root()) else {
        unreachable!("read_edit_ops requires an array")
    };
    let (next, inverse) = apply_lane_batch_detailed(&document, &ops, components)
        .map_err(|err| refusal(err, components.len()))?;
    let bytes = save_lane_document(&next, FileRevision::Stamped);
    replace(&file, &bytes)
        .map_err(|err| format!("{path}: cannot replace ride: {err}\nNo changes written."))?;
    Ok(match edit {
        Edit::Apply => serialize_edit_inverse(&inverse),
        Edit::Undo => bytes,
    })
}

fn refusal(error: LaneBatchError, count: usize) -> String {
    match error {
        LaneBatchError::InvalidResult(reason) => String::from_utf16_lossy(&reason),
        LaneBatchError::Component(error) => match error.reason {
            ComponentRefusal::Invalid(_) => error.message(),
            ComponentRefusal::Stale {
                path,
                expected,
                found,
                replacement_matches,
            } => {
                let speed = path == r#"["initial","speed"]"#;
                let path = if speed { "initial.speed" } else { &path };
                let expected = expected.as_deref().unwrap_or("an absent value");
                let found = found.as_deref().unwrap_or("an absent value");
                let advice = if speed && count == 1 && replacement_matches {
                    "The requested speed is already set."
                } else {
                    "Read the ride again and review the edit before retrying."
                };
                format!(
                    "Edit refused at {path} (op {}): expected {expected}, found {found}.\nNo changes written. {advice}",
                    error.index
                )
            }
        },
    }
}

struct PrivateDir(PathBuf);

impl PrivateDir {
    fn create(path: PathBuf) -> io::Result<Self> {
        let mut builder = DirBuilder::new();
        #[cfg(unix)]
        {
            use std::os::unix::fs::DirBuilderExt;
            builder.mode(0o700);
        }
        builder.create(&path)?;
        Ok(Self(path))
    }
}

impl Drop for PrivateDir {
    fn drop(&mut self) {
        let _ = fs::remove_dir(&self.0);
    }
}

fn replace(file: &Path, bytes: &str) -> io::Result<()> {
    let permissions = fs::metadata(file)?.permissions();
    let parent = file.parent().expect("canonical file has a parent");
    static SERIAL: AtomicU64 = AtomicU64::new(0);
    let staging = loop {
        let serial = SERIAL.fetch_add(1, Ordering::Relaxed);
        match PrivateDir::create(parent.join(format!(".kexedit-{}-{serial}", process::id()))) {
            Err(err) if err.kind() == io::ErrorKind::AlreadyExists => continue,
            result => break result?,
        }
    };
    let next = staging.0.join("ride");
    let result = (|| {
        let mut output = OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(&next)?;
        output.write_all(bytes.as_bytes())?;
        output.set_permissions(permissions)?;
        output.sync_all()?;
        drop(output);
        fs::rename(&next, file)
    })();
    if result.is_err() {
        let _ = fs::remove_file(&next);
    }
    result
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::run;

    const RIDE: &str = include_str!("../../../../first-drop.kex");
    const EDIT: &str = r#"[{"p":["initial","speed"],"od":6.7,"oi":0}]"#;
    const INVERSE: &str = "[{\"p\":[\"initial\",\"speed\"],\"od\":0,\"oi\":6.7}]\n";

    struct Scratch(PrivateDir);

    impl Scratch {
        fn new(case: &str) -> Self {
            use std::time::{SystemTime, UNIX_EPOCH};
            let stamp = SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .unwrap()
                .as_nanos();
            Self(
                PrivateDir::create(
                    std::env::temp_dir().join(format!("kexedit-{case}-{}-{stamp}", process::id())),
                )
                .unwrap(),
            )
        }

        fn path(&self) -> &Path {
            &self.0.0
        }

        fn entries(&self) -> Vec<OsString> {
            let mut entries: Vec<_> = fs::read_dir(self.path())
                .unwrap()
                .map(|entry| entry.unwrap().file_name())
                .collect();
            entries.sort();
            entries
        }
    }

    impl Drop for Scratch {
        fn drop(&mut self) {
            fs::remove_dir_all(self.path()).unwrap();
        }
    }

    #[test]
    fn file_edit_refuses_batches_and_restores_exact_bytes() {
        let dir = Scratch::new("refusal");
        let ride = dir.path().join("ride.kex");
        fs::write(&ride, RIDE).unwrap();
        let path = ride.to_str().unwrap();
        for (ops, diagnostic) in [
            (
                r#"[{"p":["initial","speed"],"od":6.7,"oi":0},{"p":["initial","speed"],"od":6.7,"oi":0}]"#,
                "initial.speed (op 1): expected 6.7, found 0.\nNo changes written. Read the ride again",
            ),
            (r#"[{"p":["length"],"od":650,"oi":0}]"#, "invalid result:"),
            (
                r#"[{"p":[],"od":null}]"#,
                "at [] (op 0): expected null, found {",
            ),
            (
                r#"[{"p":["initial","speed"],"od":1e999,"oi":0}]"#,
                "expected Infinity, found 6.7",
            ),
            (
                r#"[{"p":["transitions",0],"ld":null}]"#,
                "at [\"transitions\",0] (op 0): expected null, found {",
            ),
            (
                r#"[{"p":["initial","speed"],"oi":0}]"#,
                "expected an absent value, found 6.7",
            ),
            (
                r#"[{"p":["initial","speed"],"oi":0,"oi":1}]"#,
                "duplicate JSON member",
            ),
        ] {
            let (status, message) = run(&["apply", path, ops]).unwrap_err();
            assert_eq!(status, 1);
            assert!(message.contains(diagnostic), "{message}");
            assert_eq!(fs::read_to_string(&ride).unwrap(), RIDE);
            assert_eq!(dir.entries(), ["ride.kex"]);
        }
        let inverse = run(&["apply", path, EDIT]).unwrap();
        assert_eq!(inverse, INVERSE);
        let changed = RIDE.replacen("\"speed\": 6.7", "\"speed\": 0", 1);
        assert_ne!(changed, RIDE);
        assert_eq!(fs::read_to_string(&ride).unwrap(), changed);
        let (_, message) = run(&["apply", path, EDIT]).unwrap_err();
        assert!(message.ends_with("The requested speed is already set."));
        let (_, message) = run(&["undo", path, EDIT]).unwrap_err();
        assert!(message.contains("expected 6.7, found 0"));
        let (_, message) =
            run(&["undo", path, &inverse.replace("\"od\":0", "\"od\":-0")]).unwrap_err();
        assert!(message.contains("expected -0, found 0"));
        assert_eq!(fs::read_to_string(&ride).unwrap(), changed);
        assert_eq!(run(&["undo", path, &inverse]).unwrap(), RIDE);
        assert_eq!(fs::read_to_string(&ride).unwrap(), RIDE);
        assert_eq!(dir.entries(), ["ride.kex"]);
    }

    #[test]
    fn file_edit_refuses_non_v5_without_rewriting() {
        let dir = Scratch::new("version");
        let ride = dir.path().join("legacy.ride.json");
        for contents in [
            include_str!("../../../../straight.ride.json"),
            include_str!("../../../../manual.ride.json"),
        ] {
            fs::write(&ride, contents).unwrap();
            for verb in ["apply", "undo"] {
                assert_eq!(
                    run(&[verb, ride.to_str().unwrap(), EDIT]).unwrap_err(),
                    (1, format!("{verb} requires a version 5 ride"))
                );
                assert_eq!(fs::read_to_string(&ride).unwrap(), contents);
                assert_eq!(dir.entries(), ["legacy.ride.json"]);
            }
        }
    }

    #[cfg(unix)]
    #[test]
    fn file_edit_alias_respects_the_host_lock_and_preserves_the_symlink() {
        let dir = Scratch::new("alias");
        let ride = dir.path().join("ride.kex");
        let alias = dir.path().join("alias.kex");
        fs::write(&ride, RIDE).unwrap();
        std::os::unix::fs::symlink("ride.kex", &alias).unwrap();
        let lock = dir.path().join("ride.kex.kexedit-lock");
        fs::create_dir(&lock).unwrap();
        for verb in ["apply", "undo"] {
            let (status, message) = run(&[verb, alias.to_str().unwrap(), EDIT]).unwrap_err();
            assert_eq!(status, 1);
            assert!(message.contains("ride is locked"), "{message}");
            assert_eq!(fs::read_to_string(&ride).unwrap(), RIDE);
            assert_eq!(
                dir.entries(),
                ["alias.kex", "ride.kex", "ride.kex.kexedit-lock"]
            );
        }
        fs::remove_dir(lock).unwrap();
        assert_eq!(
            run(&["apply", alias.to_str().unwrap(), EDIT]).unwrap(),
            INVERSE
        );
        assert_eq!(
            run(&["undo", alias.to_str().unwrap(), INVERSE]).unwrap(),
            RIDE
        );
        assert_eq!(fs::read_link(&alias).unwrap(), Path::new("ride.kex"));
        assert_eq!(fs::read_to_string(&ride).unwrap(), RIDE);
        assert_eq!(dir.entries(), ["alias.kex", "ride.kex"]);
    }

    #[test]
    fn file_edit_failed_rename_cleans_staging_and_leaves_destination_alone() {
        let dir = Scratch::new("rename");
        let destination = dir.path().join("destination");
        // Renaming a staged regular file over a directory fails even as root.
        fs::create_dir(&destination).unwrap();
        let previous = destination.join("original");
        fs::write(&previous, RIDE).unwrap();
        assert!(replace(&destination, "replacement\n").is_err());
        assert_eq!(fs::read_to_string(previous).unwrap(), RIDE);
        assert_eq!(dir.entries(), ["destination"]);
    }
}
