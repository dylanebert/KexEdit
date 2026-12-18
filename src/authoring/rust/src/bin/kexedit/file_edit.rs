use std::{
    fs,
    io::{self, Write},
    path::PathBuf,
    process,
    sync::atomic::{AtomicU64, Ordering},
};

#[cfg(unix)]
use super::directory::{Directory, OwnedDir, name, same_file};
#[cfg(not(unix))]
use std::fs::OpenOptions;
#[cfg(unix)]
use std::{ffi::CString, io::Read as _, sync::Arc};
#[cfg(any(not(unix), test))]
use std::{ffi::OsString, path::Path};

use kexedit_authoring::{
    ComponentRefusal, FileRevision, Json, LaneBatchError, Node, SavedRide, Value,
    apply_lane_batch_detailed, read_edit_ops, save_lane_document, serialize_edit_inverse,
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

pub struct Writer {
    file: PathBuf,
    _lock: Lock,
    #[cfg(unix)]
    parent: Arc<Directory>,
    #[cfg(unix)]
    name: CString,
    #[cfg(unix)]
    ride: fs::File,
}

#[cfg(unix)]
type Lock = OwnedDir;
#[cfg(not(unix))]
type Lock = PrivateDir;

impl Writer {
    pub fn open(path: &str) -> Result<Self, String> {
        let file = fs::canonicalize(path).map_err(|err| format!("{path}: {err}"))?;
        Self::acquire(file).map_err(|err| {
        if err.kind() == io::ErrorKind::AlreadyExists {
            format!("{path}: ride is locked by another writer. Stop the host or wait for the edit to finish.")
        } else {
            format!("{path}: cannot lock ride: {err}")
        }
        })
    }

    #[cfg(unix)]
    fn acquire(file: PathBuf) -> io::Result<Self> {
        let parent = Arc::new(Directory::open(
            file.parent().expect("canonical file has a parent"),
        )?);
        let leaf = file
            .file_name()
            .ok_or_else(|| io::Error::other("expected a ride filename"))?;
        let mut lock_name = leaf.to_os_string();
        lock_name.push(".kexedit-lock");
        let lock = OwnedDir::create(parent.clone(), name(&lock_name)?)?;
        let name = name(leaf)?;
        let ride = parent.read(&name)?;
        if !ride.metadata()?.is_file() {
            return Err(io::Error::other("expected a regular ride file"));
        }
        let writer = Self {
            file,
            _lock: lock,
            parent,
            name,
            ride,
        };
        writer.ensure_current()?;
        Ok(writer)
    }

    #[cfg(not(unix))]
    fn acquire(file: PathBuf) -> io::Result<Self> {
        let mut lock = OsString::from(file.as_os_str());
        lock.push(".kexedit-lock");
        let lock = PrivateDir::create(PathBuf::from(lock))?;
        Ok(Self { file, _lock: lock })
    }

    fn load(&self) -> Result<(SavedRide, String), String> {
        let error = |err| format!("{}: {err}", self.file.display());
        #[cfg(not(unix))]
        let text = fs::read_to_string(&self.file).map_err(error)?;
        #[cfg(unix)]
        let text = {
            let mut text = String::new();
            (&self.ride).read_to_string(&mut text).map_err(error)?;
            text
        };
        let ride = kexedit_authoring::open_saved_ride(&text)
            .map_err(|err| String::from_utf16_lossy(&err))?;
        Ok((ride, text))
    }

    #[cfg(unix)]
    fn ensure_current(&self) -> io::Result<()> {
        let check = || -> io::Result<bool> {
            let parent =
                fs::symlink_metadata(self.file.parent().expect("canonical file has a parent"))?;
            if !same_file(&parent, &self.parent.metadata()?) || !self._lock.in_place()? {
                return Ok(false);
            }
            let ride = self.parent.read(&self.name)?;
            Ok(same_file(&ride.metadata()?, &self.ride.metadata()?))
        };
        match check() {
            Ok(true) => Ok(()),
            Ok(false) => Err(io::Error::other(
                "ride ownership changed; stop this host and open the current ride",
            )),
            Err(err) => Err(io::Error::other(format!(
                "cannot verify ride ownership: {err}"
            ))),
        }
    }
}

impl<'a> Ops<'a> {
    pub fn text(self) -> Result<std::borrow::Cow<'a, str>, String> {
        match self {
            Self::Inline(text) => Ok(text.into()),
            Self::File(path) => fs::read_to_string(path)
                .map(Into::into)
                .map_err(|err| format!("{path}: {err}")),
        }
    }
}

pub fn commit(path: &str, edit: Edit, input: Ops<'_>) -> Result<String, String> {
    let mut session = Session::open(path)?;
    session.edit(edit, Some(input))
}

pub struct Session {
    writer: Writer,
    pub ride: SavedRide,
    #[cfg(unix)]
    snapshot: String,
    history: Vec<String>,
}

impl Session {
    pub fn open(path: &str) -> Result<Self, String> {
        let writer = Writer::open(path)?;
        let (ride, _snapshot) = writer.load()?;
        Ok(Self {
            writer,
            ride,
            #[cfg(unix)]
            snapshot: _snapshot,
            history: Vec::new(),
        })
    }

    #[cfg(unix)]
    pub fn capture(&self, capture: super::capture::Capture<'_>) -> Result<String, super::Failure> {
        let source = self
            .writer
            .ride
            .metadata()
            .map_err(|err| super::input_error(err.to_string()))?;
        super::capture::render(
            &self.snapshot,
            &source,
            capture.output,
            capture.replace,
            || self.writer.ensure_current(),
        )
    }

    #[cfg(unix)]
    pub fn close(mut self) -> Result<(), String> {
        self.writer._lock.remove().map_err(|err| {
            format!(
                "{}: cannot release ride lock: {err}",
                self.writer.file.display()
            )
        })
    }

    pub fn edit(&mut self, edit: Edit, input: Option<Ops<'_>>) -> Result<String, String> {
        self.edit_with(edit, input, replace)
    }

    fn edit_with(
        &mut self,
        edit: Edit,
        input: Option<Ops<'_>>,
        replace: impl FnOnce(&mut Writer, &str) -> Result<(), ReplaceError>,
    ) -> Result<String, String> {
        let SavedRide::Shaped(document) = &self.ride else {
            let verb = if edit == Edit::Apply { "apply" } else { "undo" };
            return Err(format!("{verb} requires a version 5 ride"));
        };
        let text = match input {
            Some(input) => input.text()?,
            None => self
                .history
                .last()
                .ok_or("undo: no edit in history; file undo requires inverse ops")?
                .as_str()
                .into(),
        };
        let ops = read_edit_ops(&text)?;
        let Value::Array(components) = ops.get(ops.root()) else {
            unreachable!("read_edit_ops requires an array")
        };
        let (next, inverse) = apply_lane_batch_detailed(document, &ops, components)
            .map_err(|err| refusal(err, &ops, components.len()))?;
        let bytes = save_lane_document(&next, FileRevision::Stamped);
        let result = replace(&mut self.writer, &bytes);
        let path = self.writer.file.display();
        let durability = match result {
            Ok(()) => Ok(()),
            Err(ReplaceError::NotReplaced(err)) => {
                return Err(format!(
                    "{path}: cannot replace ride: {err}\nNo changes written."
                ));
            }
            #[cfg(unix)]
            Err(ReplaceError::Replaced(err)) => Err(format!(
                "{path}: ride replaced, but could not sync its directory: {err}\nDurability is unconfirmed. Read the ride before taking further action."
            )),
        };
        // Rename changes the visible ride even if directory sync fails.
        self.ride = SavedRide::Shaped(next);
        #[cfg(unix)]
        self.snapshot.clone_from(&bytes);
        let receipt = match edit {
            Edit::Apply => {
                let inverse = serialize_edit_inverse(&inverse);
                self.history.push(inverse.clone());
                inverse
            }
            Edit::Undo => {
                self.history.pop();
                bytes
            }
        };
        durability.map(|()| receipt)
    }
}

fn dotted_path(ops: &Json, path: Node) -> Option<String> {
    let Value::Array(parts) = ops.get(path) else {
        return None;
    };
    if parts.is_empty() {
        return None;
    }
    let mut dotted = String::new();
    for &part in parts {
        let Value::String(key) = ops.get(part) else {
            return None;
        };
        let key = String::from_utf16(key).ok()?;
        let mut bytes = key.bytes();
        if !bytes
            .next()
            .is_some_and(|b| b.is_ascii_alphabetic() || b == b'_')
            || !bytes.all(|b| b.is_ascii_alphanumeric() || b == b'_')
        {
            return None;
        }
        if !dotted.is_empty() {
            dotted.push('.');
        }
        dotted.push_str(&key);
    }
    Some(dotted)
}

fn refusal(error: LaneBatchError, ops: &Json, count: usize) -> String {
    match error {
        LaneBatchError::InvalidResult(reason) => String::from_utf16_lossy(&reason),
        LaneBatchError::Component(error) => match error.reason {
            ComponentRefusal::Invalid(_) => error.message(),
            ComponentRefusal::Stale {
                path,
                path_node,
                expected,
                found,
                replacement_matches,
            } => {
                let dotted = dotted_path(ops, path_node);
                let path = dotted.as_deref().unwrap_or(&path);
                let expected = expected.as_deref().unwrap_or("an absent value");
                let found = found.as_deref().unwrap_or("an absent value");
                let advice = match (count, replacement_matches, dotted.as_deref()) {
                    (1, true, Some(path)) => {
                        let field = path.rsplit('.').next().expect("nonempty path");
                        format!("The requested {field} is already set.")
                    }
                    _ => "Read the ride again and review the edit before retrying.".into(),
                };
                format!(
                    "Edit refused at {path} (op {}): expected {expected}, found {found}.\nNo changes written. {advice}",
                    error.index
                )
            }
        },
    }
}

#[cfg(any(not(unix), test))]
struct PrivateDir(PathBuf);

#[cfg(any(not(unix), test))]
impl PrivateDir {
    fn create(path: PathBuf) -> io::Result<Self> {
        let mut builder = fs::DirBuilder::new();
        #[cfg(unix)]
        {
            use std::os::unix::fs::DirBuilderExt;
            builder.mode(0o700);
        }
        builder.create(&path)?;
        Ok(Self(path))
    }
}

#[cfg(any(not(unix), test))]
impl Drop for PrivateDir {
    fn drop(&mut self) {
        let _ = fs::remove_dir(&self.0);
    }
}

#[derive(Debug)]
enum ReplaceError {
    NotReplaced(io::Error),
    #[cfg(unix)]
    Replaced(io::Error),
}

fn replace(writer: &mut Writer, bytes: &str) -> Result<(), ReplaceError> {
    #[cfg(unix)]
    return replace_with_sync(writer, bytes, fs::File::sync_all);
    #[cfg(not(unix))]
    stage_and_rename(&writer.file, bytes).map_err(ReplaceError::NotReplaced)
}

pub(super) fn staging_name() -> String {
    static SERIAL: AtomicU64 = AtomicU64::new(0);
    let serial = SERIAL.fetch_add(1, Ordering::Relaxed);
    format!(".kexedit-{}-{serial}", process::id())
}

#[cfg(unix)]
fn replace_with_sync(
    writer: &mut Writer,
    bytes: &str,
    sync: impl FnOnce(&fs::File) -> io::Result<()>,
) -> Result<(), ReplaceError> {
    writer.ensure_current().map_err(ReplaceError::NotReplaced)?;
    let permissions = writer
        .ride
        .metadata()
        .map_err(ReplaceError::NotReplaced)?
        .permissions();
    writer.ride = stage_and_rename(&writer.parent, &writer.name, bytes, permissions, || {
        writer.ensure_current()
    })
    .map_err(ReplaceError::NotReplaced)?;
    sync(writer.parent.file()).map_err(ReplaceError::Replaced)
}

#[cfg(unix)]
fn stage_and_rename(
    parent: &Arc<Directory>,
    name: &std::ffi::CStr,
    bytes: &str,
    permissions: fs::Permissions,
    before_rename: impl FnOnce() -> io::Result<()>,
) -> io::Result<fs::File> {
    let staging = loop {
        let leaf = CString::new(staging_name()).expect("staging name has no NUL");
        match OwnedDir::create(parent.clone(), leaf) {
            Err(err) if err.kind() == io::ErrorKind::AlreadyExists => continue,
            result => break result?,
        }
    };
    let mut output = staging.directory.create_file(c"ride")?;
    let result = (|| {
        write_staged(&mut output, bytes, permissions)?;
        before_rename()?;
        // Never resolve the old canonical pathname again for the write.
        staging.directory.rename_to(c"ride", parent, name)
    })();
    if result.is_err() {
        let _ = staging.directory.remove_file(c"ride");
    }
    result.map(|()| output)
}

fn write_staged(
    output: &mut fs::File,
    bytes: &str,
    permissions: fs::Permissions,
) -> io::Result<()> {
    output.write_all(bytes.as_bytes())?;
    output.set_permissions(permissions)?;
    output.sync_all()
}

#[cfg(not(unix))]
fn stage_and_rename(file: &Path, bytes: &str) -> io::Result<()> {
    let permissions = fs::metadata(file)?.permissions();
    let parent = file.parent().expect("canonical file has a parent");
    let staging = loop {
        match PrivateDir::create(parent.join(staging_name())) {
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
        write_staged(&mut output, bytes, permissions)?;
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
                r#"[{"p":["constants","mass"],"od":400,"oi":500}]"#,
                "Edit refused at constants.mass (op 0): expected 400, found 500.\nNo changes written. The requested mass is already set.",
            ),
            (
                r#"[{"p":["constants","mass.unit"],"od":"kg"}]"#,
                "at [\"constants\",\"mass.unit\"] (op 0): expected \"kg\", found an absent value.\nNo changes written. Read the ride again",
            ),
            (
                r#"[{"p":["constants","unknown"],"od":1}]"#,
                "at constants.unknown (op 0): expected 1, found an absent value.\nNo changes written. Read the ride again",
            ),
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
    fn file_edit_load_error_releases_its_own_lock() {
        let dir = Scratch::new("load-error");
        let ride = dir.path().join("ride.kex");
        fs::write(&ride, "{").unwrap();
        let diagnostic =
            commit(ride.to_str().unwrap(), Edit::Apply, Ops::Inline(EDIT)).unwrap_err();
        assert!(diagnostic.contains("malformed JSON"), "{diagnostic}");
        assert_eq!(dir.entries(), ["ride.kex"]);
    }

    #[cfg(unix)]
    #[test]
    fn file_edit_error_and_drop_leave_a_replaced_lock_owned_by_the_new_writer() {
        let dir = Scratch::new("replaced-lock");
        let ride = dir.path().join("ride.kex");
        let lock = dir.path().join("ride.kex.kexedit-lock");
        let path = ride.to_str().unwrap();
        fs::write(&ride, RIDE).unwrap();
        let mut old = Session::open(path).unwrap();
        fs::remove_dir(&lock).unwrap();
        let mut new = Session::open(path).unwrap();
        let error = old.edit(Edit::Apply, Some(Ops::Inline(EDIT))).unwrap_err();
        assert!(error.contains("ride ownership changed"), "{error}");
        assert_eq!(fs::read_to_string(&ride).unwrap(), RIDE);
        drop(old);
        assert!(
            commit(path, Edit::Apply, Ops::Inline(EDIT))
                .unwrap_err()
                .contains("ride is locked")
        );
        assert_eq!(
            new.edit(Edit::Apply, Some(Ops::Inline(EDIT))).unwrap(),
            INVERSE
        );
        new.close().unwrap();
        assert_eq!(dir.entries(), ["ride.kex"]);
    }

    #[cfg(unix)]
    #[test]
    fn file_edit_refuses_a_replacement_ride_even_with_its_original_lock() {
        let dir = Scratch::new("replaced-ride");
        let ride = dir.path().join("ride.kex");
        let original = dir.path().join("original.kex");
        fs::write(&ride, RIDE).unwrap();
        let mut session = Session::open(ride.to_str().unwrap()).unwrap();
        fs::rename(&ride, &original).unwrap();
        fs::write(&ride, RIDE).unwrap();
        let error = session
            .edit(Edit::Apply, Some(Ops::Inline(EDIT)))
            .unwrap_err();
        assert!(error.contains("ride ownership changed"), "{error}");
        assert_eq!(fs::read_to_string(&ride).unwrap(), RIDE);
        session.close().unwrap();
        assert_eq!(dir.entries(), ["original.kex", "ride.kex"]);
    }

    #[cfg(unix)]
    #[test]
    fn rename_stays_in_the_owned_parent_after_the_last_ownership_check() {
        let dir = Scratch::new("rename-parent");
        let parent = dir.path().join("rides");
        let moved = dir.path().join("moved");
        fs::create_dir(&parent).unwrap();
        let ride = parent.join("ride.kex");
        fs::write(&ride, RIDE).unwrap();
        let writer = Writer::open(ride.to_str().unwrap()).unwrap();
        stage_and_rename(
            &writer.parent,
            &writer.name,
            "edited",
            writer.ride.metadata().unwrap().permissions(),
            || {
                writer.ensure_current()?;
                fs::rename(&parent, &moved)?;
                fs::create_dir(&parent)?;
                fs::write(&ride, RIDE)
            },
        )
        .unwrap();
        drop(writer);
        assert_eq!(fs::read_to_string(&ride).unwrap(), RIDE);
        assert_eq!(
            fs::read_to_string(moved.join("ride.kex")).unwrap(),
            "edited"
        );
        assert!(!moved.join("ride.kex.kexedit-lock").exists());
        assert_eq!(fs::read_dir(moved).unwrap().count(), 1);
    }

    #[cfg(unix)]
    #[test]
    fn live_history_follows_rename_even_when_directory_sync_fails() {
        let dir = Scratch::new("sync");
        let path = dir.path().join("ride.kex");
        fs::write(&path, RIDE).unwrap();
        let mut session = Session::open(path.to_str().unwrap()).unwrap();
        let fail_sync = |file: &mut Writer, bytes: &str| {
            replace_with_sync(file, bytes, |_| {
                Err(io::Error::other("injected sync failure"))
            })
        };
        for (edit, input, expected) in [
            (
                Edit::Apply,
                Some(Ops::Inline(EDIT)),
                RIDE.replacen("\"speed\": 6.7", "\"speed\": 0", 1),
            ),
            (Edit::Undo, None, RIDE.into()),
        ] {
            let err = session.edit_with(edit, input, fail_sync).unwrap_err();
            assert!(err.contains("Durability is unconfirmed"), "{err}");
            assert_eq!(fs::read_to_string(&path).unwrap(), expected);
            assert_eq!(
                crate::inspect::read(&session.ride, crate::Read::Get).unwrap(),
                expected
            );
        }
        assert!(
            session
                .edit(Edit::Undo, None)
                .unwrap_err()
                .contains("no edit in history")
        );
    }

    #[test]
    fn file_edit_failed_rename_cleans_staging_and_leaves_destination_alone() {
        let dir = Scratch::new("rename");
        let destination = dir.path().join("destination");
        // Renaming a staged regular file over a directory fails even as root.
        fs::create_dir(&destination).unwrap();
        let previous = destination.join("original");
        fs::write(&previous, RIDE).unwrap();
        #[cfg(unix)]
        let result = stage_and_rename(
            &Arc::new(Directory::open(dir.path()).unwrap()),
            c"destination",
            "replacement\n",
            fs::metadata(&previous).unwrap().permissions(),
            || Ok(()),
        )
        .map(drop);
        #[cfg(not(unix))]
        let result = stage_and_rename(&destination, "replacement\n");
        assert!(result.is_err());
        assert_eq!(fs::read_to_string(previous).unwrap(), RIDE);
        assert_eq!(dir.entries(), ["destination"]);
    }
}
