use std::{
    env,
    ffi::CString,
    fs::{self, Metadata},
    io::{self, Read, Write},
    os::unix::fs::OpenOptionsExt,
    path::{Component, Path, PathBuf},
    process::{Child, Command, ExitStatus},
    sync::Arc,
    thread,
    time::{Duration, Instant},
};

use serde_json::Value;

use super::{
    Failure,
    directory::{Directory, OwnedDir, name, same_file},
    file_edit::staging_name,
    input_error,
};

#[derive(Debug, PartialEq)]
pub struct Capture<'a> {
    pub output: &'a str,
    pub replace: bool,
}

pub fn parse<'a>(args: &[&'a str]) -> Option<Capture<'a>> {
    match *args {
        ["--output", output] | ["--output", output, "--replace"]
            if !output.is_empty() && !output.starts_with("--") =>
        {
            Some(Capture {
                output,
                replace: args.len() == 3,
            })
        }
        _ => None,
    }
}

pub fn absolute(output: &str) -> Result<String, Failure> {
    let path = env::current_dir().map_err(failure)?.join(output);
    let mut resolved = PathBuf::new();
    for component in path.components() {
        match component {
            Component::ParentDir => {
                resolved.pop();
            }
            Component::CurDir => (),
            part => resolved.push(part),
        }
    }
    resolved
        .into_os_string()
        .into_string()
        .map_err(|_| input_error("capture: output path must be UTF-8"))
}

pub fn file(requested: &str, capture: Capture<'_>) -> Result<String, Failure> {
    let output = absolute(capture.output)?;
    let path = fs::canonicalize(requested).map_err(failure)?;
    let mut ride = fs::OpenOptions::new()
        .read(true)
        .custom_flags(libc::O_NONBLOCK | libc::O_NOFOLLOW)
        .open(&path)
        .map_err(failure)?;
    let source = ride.metadata().map_err(failure)?;
    if !source.is_file() {
        return Err(input_error("capture: expected a regular ride file"));
    }
    let mut snapshot = String::new();
    ride.read_to_string(&mut snapshot).map_err(failure)?;
    kexedit_authoring::open_saved_ride(&snapshot)
        .map_err(|err| input_error(String::from_utf16_lossy(&err)))?;
    render(&snapshot, &source, &output, capture.replace, || {
        // Keep the requested lookup, including symlinked parents and `..`.
        // The canonical path alone cannot detect a retargeted input alias.
        for lookup in [&path, Path::new(requested)] {
            if !fs::metadata(lookup).is_ok_and(|current| same_file(&current, &source)) {
                return Err(io::Error::other("ride changed during capture"));
            }
        }
        Ok(())
    })
}

fn failure(error: io::Error) -> Failure {
    input_error(format!("capture: {error}"))
}

pub fn render(
    snapshot: &str,
    source: &Metadata,
    output: &str,
    replace: bool,
    verify_source: impl Fn() -> io::Result<()>,
) -> Result<String, Failure> {
    publish(snapshot, source, Path::new(output), replace, verify_source).map_err(failure)
}

const EXISTS: &str = "artifact already exists; pass --replace or choose another --output path";

fn publish(
    snapshot: &str,
    source: &Metadata,
    output: &Path,
    replace: bool,
    verify_source: impl Fn() -> io::Result<()>,
) -> io::Result<String> {
    let leaf = output
        .file_name()
        .ok_or_else(|| io::Error::other("expected an output filename"))?;
    let destination = name(leaf)?;
    let requested_parent = output
        .parent()
        .filter(|_| output.is_absolute())
        .ok_or_else(|| io::Error::other("expected an absolute output path"))?;
    let parent_path = fs::canonicalize(requested_parent)?;
    let parent = Arc::new(Directory::open(&parent_path)?);
    let parent_identity = parent.metadata()?;
    let check_output = || -> io::Result<()> {
        verify_source()?;
        if !same_file(&fs::symlink_metadata(&parent_path)?, &parent_identity)
            || !same_file(&fs::metadata(requested_parent)?, &parent_identity)
        {
            return Err(io::Error::other("output directory changed during capture"));
        }
        match fs::symlink_metadata(parent_path.join(leaf)) {
            Ok(_) if !replace => Err(io::Error::other(EXISTS)),
            Ok(entry) if !entry.is_file() => {
                Err(io::Error::other("can only replace a regular file"))
            }
            Ok(entry) if same_file(source, &entry) => {
                Err(io::Error::other("cannot replace its ride"))
            }
            Ok(_) => Ok(()),
            Err(err) if err.kind() == io::ErrorKind::NotFound => Ok(()),
            Err(err) => Err(err),
        }
    };
    check_output()?;
    let mut command = companion()?;
    let (staging, path) = loop {
        let leaf = staging_name();
        match OwnedDir::create(parent.clone(), CString::new(leaf.as_str()).unwrap()) {
            Err(err) if err.kind() == io::ErrorKind::AlreadyExists => continue,
            result => break (Staging(result?), parent_path.join(leaf)),
        }
    };
    let dir = &staging.0.directory;
    dir.create_file(c"snapshot")?
        .write_all(snapshot.as_bytes())?;
    command
        .arg(path.join("capture.png"))
        .stdin(dir.read(c"snapshot")?)
        .stdout(dir.create_file(c"receipt")?)
        .stderr(dir.create_file(c"diagnostic")?);
    // Regular-file redirection avoids a blocked pipe for snapshots, receipts or diagnostics.
    let mut child = command
        .spawn()
        .map_err(|err| io::Error::other(format!("cannot start companion: {err}")))?;
    let status = wait_for_companion(&mut child, Duration::from_secs(15))?;
    if !status.success() {
        let mut message = Vec::new();
        dir.read(c"diagnostic")?
            .take(4096)
            .read_to_end(&mut message)?;
        let message = String::from_utf8_lossy(&message);
        return Err(io::Error::other(format!(
            "companion failed ({status}): {}",
            message.trim()
        )));
    }
    let mut text = Vec::new();
    dir.read(c"receipt")?.take(4096).read_to_end(&mut text)?;
    let receipt = receipt(output, &text)?;
    if !staging.0.in_place()? || !dir.read(c"capture.png")?.metadata()?.is_file() {
        return Err(io::Error::other("companion did not stage a regular PNG"));
    }
    check_output()?;
    if replace {
        dir.rename_to(c"capture.png", &parent, &destination)?;
    } else {
        dir.link_to(c"capture.png", &parent, &destination)
            .map_err(|err| {
                if err.kind() == io::ErrorKind::AlreadyExists {
                    io::Error::other(EXISTS)
                } else {
                    err
                }
            })?;
    }
    Ok(receipt)
}

fn wait_for_companion(child: &mut Child, timeout: Duration) -> io::Result<ExitStatus> {
    let start = Instant::now();
    loop {
        match child.try_wait() {
            Ok(Some(status)) => return Ok(status),
            Ok(None) if start.elapsed() < timeout => thread::sleep(Duration::from_millis(10)),
            result => {
                let _ = child.kill();
                child.wait()?;
                return Err(result
                    .err()
                    .unwrap_or_else(|| io::Error::other("companion timed out")));
            }
        }
    }
}

fn companion() -> io::Result<Command> {
    let configured = |key| {
        env::var_os(key)
            .map(PathBuf::from)
            .filter(|path| path.is_absolute())
            .ok_or_else(|| {
                io::Error::other(format!("set {key} to an absolute path to enable capture"))
            })
    };
    let bun = configured("KEXEDIT_CAPTURE_BUN")?;
    let entry = fs::canonicalize(configured("KEXEDIT_CAPTURE_COMPANION")?)
        .map_err(|err| io::Error::other(format!("cannot locate companion: {err}")))?;
    let invalid_entry = || io::Error::other("companion must be a regular file");
    if !fs::metadata(&entry)?.is_file() {
        return Err(invalid_entry());
    }
    let mut command = Command::new(bun);
    command
        .current_dir(entry.parent().ok_or_else(invalid_entry)?)
        .arg(entry);
    Ok(command)
}

fn receipt(output: &Path, text: &[u8]) -> io::Result<String> {
    let invalid = || io::Error::other("invalid companion receipt");
    let value: Value = serde_json::from_slice(text).map_err(|_| invalid())?;
    let camera = &value["camera"];
    let numbers = |key, len| {
        camera[key]
            .as_array()
            .is_some_and(|values| values.len() == len && values.iter().all(Value::is_number))
    };
    if !["width", "height"]
        .iter()
        .all(|&key| value[key].as_u64().is_some_and(|n| n > 0))
        || !numbers("position", 3)
        || !numbers("rotation", 4)
        || !camera["fov"].is_number()
    {
        return Err(invalid());
    }
    Ok(format!(
        "{{\"output\":{},\"width\":{},\"height\":{},\"camera\":{}}}\n",
        serde_json::to_string(output)?,
        value["width"],
        value["height"],
        camera
    ))
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::os::unix::process::ExitStatusExt;

    #[test]
    fn companion_timeout_kills_and_reaps_the_child() {
        let mut child = Command::new("/bin/sleep").arg("60").spawn().unwrap();
        let pid = child.id() as libc::pid_t;
        let err = wait_for_companion(&mut child, Duration::from_millis(20)).unwrap_err();
        assert_eq!(err.to_string(), "companion timed out");
        assert_eq!(
            child.try_wait().unwrap().unwrap().signal(),
            Some(libc::SIGKILL)
        );
        let mut status = 0;
        assert_eq!(
            unsafe { libc::waitpid(pid, &mut status, libc::WNOHANG) },
            -1
        );
        assert_eq!(
            io::Error::last_os_error().raw_os_error(),
            Some(libc::ECHILD)
        );
    }
}

struct Staging(OwnedDir);

impl Drop for Staging {
    fn drop(&mut self) {
        for file in [c"snapshot", c"receipt", c"diagnostic", c"capture.png"] {
            let _ = self.0.directory.remove_file(file);
        }
    }
}
