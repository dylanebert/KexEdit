#![cfg(all(unix, feature = "cli"))]

use std::{
    fs,
    io::{Read, Write},
    net::Shutdown,
    os::unix::{
        fs::{PermissionsExt, symlink},
        net::{UnixListener, UnixStream},
    },
    path::PathBuf,
    process::{Child, Command, Output, Stdio},
    thread,
    time::{Duration, Instant, SystemTime, UNIX_EPOCH},
};

use serde_json::{Value, json};

const RIDE: &str = include_str!("../../first-drop.kex");
const EDIT: &str = r#"[{"p":["initial","speed"],"od":6.7,"oi":0}]"#;
const WAIT: Duration = Duration::from_secs(3);

struct Case(PathBuf);
impl Case {
    fn new() -> Self {
        let stamp = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        // Darwin's per-user TMPDIR can exceed sun_path once the socket name is appended.
        let root = if cfg!(target_os = "macos") {
            PathBuf::from("/tmp")
        } else {
            std::env::temp_dir()
        };
        let dir = root
            .canonicalize()
            .unwrap()
            .join(format!("kx-{}-{stamp}", std::process::id()));
        fs::create_dir(&dir).unwrap();
        fs::write(dir.join("ride.kex"), RIDE).unwrap();
        Self(dir)
    }

    fn cmd(&self, args: &[&str]) -> Command {
        let mut cmd = Command::new(env!("CARGO_BIN_EXE_kexedit"));
        cmd.current_dir(&self.0)
            .env_remove("KEXEDIT_PRESENTATION_BUN")
            .env_remove("KEXEDIT_PRESENTATION_COMPANION")
            .args(args);
        cmd
    }

    fn run(&self, args: &[&str]) -> Output {
        self.cmd(args).output().unwrap()
    }

    fn start(&self) -> Host {
        self.start_with(self.cmd(&["host", "ride.kex", "--target", "sock"]))
    }

    fn start_with(&self, mut cmd: Command) -> Host {
        let host = Host(
            cmd.stdout(Stdio::null())
                .stderr(Stdio::piped())
                .spawn()
                .unwrap(),
        );
        let probe = self.connect();
        drop(probe);
        host
    }

    fn connect(&self) -> UnixStream {
        let start = Instant::now();
        loop {
            match UnixStream::connect(self.0.join("sock")) {
                Ok(socket) => {
                    socket.set_read_timeout(Some(WAIT)).unwrap();
                    socket.set_write_timeout(Some(WAIT)).unwrap();
                    return socket;
                }
                Err(err) => {
                    assert!(start.elapsed() < WAIT, "connect: {err}");
                    thread::sleep(Duration::from_millis(5));
                }
            }
        }
    }

    fn request(&self, words: &[&str]) -> UnixStream {
        let mut socket = self.connect();
        socket
            .write_all(json!(words).to_string().as_bytes())
            .unwrap();
        socket.shutdown(Shutdown::Write).unwrap();
        socket
    }

    fn stop(&self, host: &mut Host) {
        assert_eq!(reply(self.request(&["stop"])), json!({"stdout": ""}));
        assert!(host.0.wait().unwrap().success());
        assert!(!self.0.join("sock").exists());
        assert!(!self.0.join("ride.kex.kexedit-lock").exists());
    }

    fn bytes(&self) -> String {
        fs::read_to_string(self.0.join("ride.kex")).unwrap()
    }
}

impl Drop for Case {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

struct Host(Child);
impl Drop for Host {
    fn drop(&mut self) {
        let _ = self.0.kill();
        let _ = self.0.wait();
    }
}

fn reply(mut socket: UnixStream) -> Value {
    let mut text = String::new();
    socket.read_to_string(&mut text).unwrap();
    serde_json::from_str(&text).unwrap()
}

// The controlled renderer writes its input as the artifact so a valid-looking
// receipt cannot hide the wrong source bytes. Production runs the Bun entry instead.
fn capture_command(case: &Case, mode: &str, args: &[&str]) -> Command {
    let companion = case.0.join("renderer");
    if !companion.exists() {
        fs::write(
            &companion,
            r#"#!/bin/sh
set -eu
[ "$PWD/renderer" = "$0" ]
[ "$PWD/entry.ts" = "$1" ]
printf 'launch\n' >> launches
/bin/cat > "$2"
case "${CAPTURE_MODE}" in
    fail) echo 'controlled renderer failure' >&2; exit 7;;
    bad-receipt) echo '{}'; exit;;
    gate) : > entered; while [ ! -e release ]; do /bin/sleep .01; done;;
esac
printf '%s\n' '{"width":1,"height":2,"camera":{"position":[1,2,3],"rotation":[0,0,0,1],"fov":45}}'
"#,
        )
        .unwrap();
        fs::set_permissions(&companion, fs::Permissions::from_mode(0o700)).unwrap();
        fs::write(case.0.join("entry.ts"), "unused by the controlled renderer").unwrap();
    }
    let mut cmd = case.cmd(args);
    cmd.env("KEXEDIT_PRESENTATION_BUN", companion)
        .env("KEXEDIT_PRESENTATION_COMPANION", case.0.join("entry.ts"))
        .env("CAPTURE_MODE", mode);
    cmd
}

fn diagnostic(output: Output, expected: &str) {
    assert_eq!(output.status.code(), Some(1), "{output:?}");
    assert!(output.stdout.is_empty(), "{output:?}");
    assert!(
        String::from_utf8_lossy(&output.stderr).contains(expected),
        "{output:?}"
    );
}

const VIEW: &[&str] = &[
    "host",
    "ride.kex",
    "--target",
    "sock",
    "--view",
    "--no-open",
    "--offset",
    "-1",
];

fn view_command(case: &Case, script: &str) -> Command {
    let runner = case.0.join("viewer");
    let entry = case.0.join("view.ts");
    fs::write(&runner, format!("#!/bin/sh\nset -eu\n{script}\n")).unwrap();
    fs::set_permissions(&runner, fs::Permissions::from_mode(0o700)).unwrap();
    fs::write(&entry, "unused by the controlled viewer").unwrap();
    let mut command = case.cmd(VIEW);
    command
        .env("KEXEDIT_PRESENTATION_BUN", runner)
        .env("KEXEDIT_PRESENTATION_COMPANION", entry);
    command
}

#[test]
fn view_startup_failure_releases_host_ownership() {
    let case = Case::new();
    let mut failed = view_command(&case, "echo 'controlled startup failure' >&2; exit 7");
    diagnostic(case.run(VIEW), "set KEXEDIT_PRESENTATION_BUN");
    diagnostic(failed.output().unwrap(), "controlled startup failure");
    assert!(!case.0.join("sock").exists());
    assert!(!case.0.join("ride.kex.kexedit-lock").exists());
    assert_eq!(case.bytes(), RIDE);
    case.stop(&mut case.start());
}

#[test]
fn viewer_without_a_reader_does_not_hold_apply_or_stop() {
    let case = Case::new();
    let mut ride: Value = serde_json::from_str(RIDE).unwrap();
    ride["length"] = json!(4096);
    let transition = ride["transitions"][0].clone();
    ride["transitions"] = json!(
        (0..4096)
            .map(|tick| {
                let mut row = transition.clone();
                row["start"] = json!(tick);
                row["end"] = json!(tick + 1);
                row
            })
            .collect::<Vec<_>>()
    );
    fs::write(case.0.join("ride.kex"), ride.to_string()).unwrap();
    // Request a snapshot larger than a socket buffer, then never read it.
    let command = view_command(
        &case,
        r#"
[ "$2 $3 $4" = '--host-view -1 --no-open' ]
printf '%s' "$$" > viewer.pid
printf '!?' >&0
exec /bin/sleep 60
"#,
    );
    let mut host = case.start_with(command);
    assert!(reply(case.request(&["apply", EDIT]))["stdout"].is_string());
    assert!(reply(case.request(&["undo"]))["stdout"].is_string());
    case.stop(&mut host);
    let pid = fs::read_to_string(case.0.join("viewer.pid"))
        .unwrap()
        .parse()
        .unwrap();
    assert_eq!(unsafe { libc::kill(pid, 0) }, -1, "viewer survived stop");
}

#[test]
fn companion_disconnect_stops_host_and_drops_writer_ownership() {
    let case = Case::new();
    let command = view_command(
        &case,
        r#"printf '%s' "$$" > viewer.pid; printf '!' >&0; exec /bin/sleep 60"#,
    );
    let mut host = case.start_with(command);
    assert!(reply(case.request(&["get"]))["stdout"].is_string());
    let pid = fs::read_to_string(case.0.join("viewer.pid"))
        .unwrap()
        .parse()
        .unwrap();
    assert_eq!(unsafe { libc::kill(pid, libc::SIGKILL) }, 0);
    let started = Instant::now();
    loop {
        if let Some(status) = host.0.try_wait().unwrap() {
            assert_eq!(status.code(), Some(1));
            break;
        }
        assert!(started.elapsed() < WAIT, "host survived companion failure");
        thread::sleep(Duration::from_millis(5));
    }
    assert!(!case.0.join("sock").exists());
    assert!(!case.0.join("ride.kex.kexedit-lock").exists());
    assert_eq!(case.bytes(), RIDE);
}

fn no_capture_staging(case: &Case) {
    assert!(fs::read_dir(&case.0).unwrap().all(|entry| {
        !entry
            .unwrap()
            .file_name()
            .to_string_lossy()
            .starts_with(".kexedit-")
    }));
}

#[test]
fn capture_file_uses_explicit_companion_and_keeps_existing_artifacts_on_failure() {
    let case = Case::new();
    let args = ["capture", "ride.kex", "--output", "drop.png"];
    let mut control = capture_command(&case, "ok", &args);
    let unconfigured = case.cmd(&args).env("PATH", &case.0).output().unwrap();
    diagnostic(unconfigured, "set KEXEDIT_PRESENTATION_BUN");
    diagnostic(
        capture_command(&case, "ok", &args)
            .env("KEXEDIT_PRESENTATION_COMPANION", "entry.ts")
            .output()
            .unwrap(),
        "set KEXEDIT_PRESENTATION_COMPANION",
    );
    diagnostic(
        capture_command(&case, "ok", &args)
            .env("KEXEDIT_PRESENTATION_BUN", case.0.join("absent"))
            .output()
            .unwrap(),
        "cannot start companion",
    );
    assert!(case.run(&["solve", "ride.kex"]).status.success());
    assert!(!case.0.join("launches").exists());
    assert!(!case.0.join("drop.png").exists());
    let result = control.output().unwrap();
    assert!(result.status.success(), "{result:?}");
    assert_eq!(
        serde_json::from_slice::<Value>(&result.stdout).unwrap(),
        json!({
            "output": case.0.join("drop.png"), "width": 1, "height": 2,
            "camera": {"position": [1,2,3], "rotation": [0,0,0,1], "fov":45}
        })
    );
    assert_eq!(fs::read_to_string(case.0.join("drop.png")).unwrap(), RIDE);
    fs::write(case.0.join("drop.png"), "keep me").unwrap();
    diagnostic(
        capture_command(&case, "ok", &args).output().unwrap(),
        "already exists",
    );
    let replace = ["capture", "ride.kex", "--output", "drop.png", "--replace"];
    for (mode, expected) in [
        ("fail", "controlled renderer failure"),
        ("bad-receipt", "invalid companion receipt"),
    ] {
        diagnostic(
            capture_command(&case, mode, &replace).output().unwrap(),
            expected,
        );
        assert_eq!(
            fs::read_to_string(case.0.join("drop.png")).unwrap(),
            "keep me"
        );
        no_capture_staging(&case);
    }
    assert_eq!(
        fs::read_to_string(case.0.join("launches")).unwrap(),
        "launch\n".repeat(3)
    );
    assert_eq!(case.bytes(), RIDE);
}

#[test]
fn capture_refuses_ride_and_alias_replacements_in_file_and_live_modes() {
    let case = Case::new();
    fs::hard_link(case.0.join("ride.kex"), case.0.join("hard.kex")).unwrap();
    symlink("ride.kex", case.0.join("alias.kex")).unwrap();
    symlink(&case.0, case.0.join("via-dir")).unwrap();
    let mut host = case.start_with(capture_command(
        &case,
        "ok",
        &["host", "ride.kex", "--target", "sock"],
    ));
    for (output, expected) in [
        ("ride.kex", "cannot replace its ride"),
        ("hard.kex", "cannot replace its ride"),
        ("via-dir/ride.kex", "cannot replace its ride"),
        ("alias.kex", "can only replace a regular file"),
        ("sock", "can only replace a regular file"),
    ] {
        let tail = ["--output", output, "--replace"];
        diagnostic(
            capture_command(
                &case,
                "ok",
                &[&["capture", "alias.kex"][..], &tail].concat(),
            )
            .output()
            .unwrap(),
            expected,
        );
        diagnostic(
            case.run(&[&["capture", "--target", "sock"][..], &tail].concat()),
            expected,
        );
    }
    assert_eq!(case.bytes(), RIDE);
    assert_eq!(fs::read_to_string(case.0.join("hard.kex")).unwrap(), RIDE);
    assert_eq!(
        fs::read_link(case.0.join("alias.kex")).unwrap(),
        PathBuf::from("ride.kex")
    );
    assert!(!case.0.join("launches").exists());
    case.stop(&mut host);
    no_capture_staging(&case);
}

#[test]
fn capture_live_uses_exact_committed_bytes_and_client_output_path() {
    let case = Case::new();
    let initial = format!("\n{RIDE}\n");
    fs::write(case.0.join("ride.kex"), &initial).unwrap();
    let mut host = case.start_with(capture_command(
        &case,
        "ok",
        &["host", "ride.kex", "--target", "sock"],
    ));
    let cwd = case.0.join("client");
    fs::create_dir(&cwd).unwrap();
    let capture = |expected: &str| {
        let result = case
            .cmd(&[
                "capture",
                "--target",
                "../sock",
                "--output",
                "drop.png",
                "--replace",
            ])
            .current_dir(&cwd)
            .output()
            .unwrap();
        assert!(result.status.success(), "{result:?}");
        assert_eq!(
            serde_json::from_slice::<Value>(&result.stdout).unwrap()["output"],
            json!(cwd.join("drop.png"))
        );
        assert_eq!(fs::read_to_string(cwd.join("drop.png")).unwrap(), expected);
        assert!(!case.0.join("drop.png").exists());
    };
    capture(&initial);
    assert!(
        case.run(&["apply", "--target", "sock", EDIT])
            .status
            .success()
    );
    let committed = case.bytes();
    assert_ne!(committed, RIDE);
    // An in-place out-of-band write preserves the inode but is not the host's
    // committed revision. A renderer that reopens the path would paint it.
    fs::write(case.0.join("ride.kex"), RIDE).unwrap();
    capture(&committed);
    assert_eq!(case.bytes(), RIDE);
    assert!(case.run(&["undo", "--target", "sock"]).status.success());
    capture(RIDE);
    assert_eq!(case.bytes(), RIDE);
    case.stop(&mut host);
    no_capture_staging(&case);
}

#[test]
fn capture_rejects_companion_directories_without_stopping_the_host() {
    let case = Case::new();
    for entry in [std::path::Path::new("/"), case.0.as_path()] {
        let direct = capture_command(
            &case,
            "ok",
            &["capture", "ride.kex", "--output", "drop.png"],
        )
        .env("KEXEDIT_PRESENTATION_COMPANION", entry)
        .output()
        .unwrap();
        diagnostic(direct, "companion must be a regular file");
        let mut cmd = capture_command(&case, "ok", &["host", "ride.kex", "--target", "sock"]);
        cmd.env("KEXEDIT_PRESENTATION_COMPANION", entry);
        let mut host = case.start_with(cmd);
        diagnostic(
            case.run(&["capture", "--target", "sock", "--output", "drop.png"]),
            "companion must be a regular file",
        );
        assert_eq!(reply(case.request(&["get"]))["stdout"], RIDE);
        case.stop(&mut host);
    }
    assert!(!case.0.join("launches").exists());
    assert!(!case.0.join("drop.png").exists());
    no_capture_staging(&case);
}

#[test]
fn capture_live_failure_does_not_retry_or_change_undo_history() {
    let case = Case::new();
    let host_args = ["host", "ride.kex", "--target", "sock"];
    let args = [
        "capture",
        "--target",
        "sock",
        "--output",
        "drop.png",
        "--replace",
    ];
    let mut host = case.start();
    diagnostic(case.run(&args), "set KEXEDIT_PRESENTATION_BUN");
    case.stop(&mut host);

    let mut host = case.start_with(capture_command(&case, "fail", &host_args));
    assert!(
        case.run(&["apply", "--target", "sock", EDIT])
            .status
            .success()
    );
    let committed = case.bytes();
    assert_ne!(committed, RIDE);
    fs::write(case.0.join("drop.png"), "old artifact").unwrap();
    diagnostic(case.run(&args), "controlled renderer failure");
    assert_eq!(case.bytes(), committed);
    assert_eq!(
        case.run(&["get", "--target", "sock"]).stdout,
        committed.as_bytes()
    );
    assert_eq!(
        fs::read_to_string(case.0.join("drop.png")).unwrap(),
        "old artifact"
    );
    assert_eq!(
        fs::read_to_string(case.0.join("launches")).unwrap(),
        "launch\n"
    );
    assert!(case.run(&["undo", "--target", "sock"]).status.success());
    assert_eq!(case.bytes(), RIDE);
    case.stop(&mut host);
    no_capture_staging(&case);
}

fn entered(case: &Case) -> String {
    let start = Instant::now();
    loop {
        match fs::read_to_string(case.0.join("entered")) {
            Ok(text) => return text,
            Err(err) => assert!(start.elapsed() < WAIT, "companion did not enter: {err}"),
        }
        thread::sleep(Duration::from_millis(5));
    }
}

fn capture_refuses_retargeted_input(parent_alias: bool) {
    let case = Case::new();
    let (alias, from, to, input, output) = if parent_alias {
        for dir in ["old", "new"] {
            fs::create_dir(case.0.join(dir)).unwrap();
        }
        ("alias", "old", "new", "alias/ride.kex", "new/ride.kex")
    } else {
        (
            "alias.kex",
            "ride.kex",
            "other.kex",
            "alias.kex",
            "other.kex",
        )
    };
    let original = if parent_alias { "old/ride.kex" } else { from };
    fs::write(case.0.join(original), RIDE).unwrap();
    let destination = RIDE.replacen("\"speed\": 6.7", "\"speed\": 8", 1);
    assert_ne!(destination, RIDE);
    fs::write(case.0.join(output), &destination).unwrap();
    symlink(from, case.0.join(alias)).unwrap();
    let child = capture_command(
        &case,
        "gate",
        &["capture", input, "--output", output, "--replace"],
    )
    .stdout(Stdio::piped())
    .stderr(Stdio::piped())
    .spawn()
    .unwrap();
    entered(&case);
    symlink(to, case.0.join("next-alias")).unwrap();
    fs::rename(case.0.join("next-alias"), case.0.join(alias)).unwrap();
    fs::write(case.0.join("release"), "").unwrap();
    diagnostic(
        child.wait_with_output().unwrap(),
        "ride changed during capture",
    );
    assert_eq!(fs::read_to_string(case.0.join(input)).unwrap(), destination);
    assert_eq!(
        fs::read_to_string(case.0.join(output)).unwrap(),
        destination
    );
    assert_eq!(fs::read_to_string(case.0.join(original)).unwrap(), RIDE);
    no_capture_staging(&case);
    if parent_alias {
        assert_eq!(fs::read_dir(case.0.join("new")).unwrap().count(), 1);
    }
}

#[test]
fn capture_file_refuses_retargeted_input_symlink() {
    capture_refuses_retargeted_input(false);
}

#[test]
fn capture_file_refuses_retargeted_input_parent_symlink() {
    capture_refuses_retargeted_input(true);
}

#[test]
fn capture_live_serializes_publication_and_rechecks_replacement() {
    let case = Case::new();
    let mut host = case.start_with(capture_command(
        &case,
        "gate",
        &["host", "ride.kex", "--target", "sock"],
    ));
    let output = case.0.join("drop.png");
    let capture = case.request(&["capture", "--output", output.to_str().unwrap(), "--replace"]);
    entered(&case);
    let mut apply = case.request(&["apply", EDIT]);
    apply
        .set_read_timeout(Some(Duration::from_millis(50)))
        .unwrap();
    let mut probe = [0];
    assert!(matches!(
        apply.read(&mut probe).unwrap_err().kind(),
        std::io::ErrorKind::WouldBlock | std::io::ErrorKind::TimedOut
    ));
    assert_eq!(case.bytes(), RIDE);
    fs::hard_link(case.0.join("ride.kex"), &output).unwrap();
    fs::write(case.0.join("release"), "").unwrap();
    assert!(
        reply(capture)["error"]
            .as_str()
            .unwrap()
            .contains("cannot replace its ride")
    );
    apply.set_read_timeout(Some(WAIT)).unwrap();
    assert!(reply(apply)["stdout"].is_string());
    assert_eq!(fs::read_to_string(output).unwrap(), RIDE);
    assert_ne!(case.bytes(), RIDE);
    assert_eq!(
        fs::read_to_string(case.0.join("launches")).unwrap(),
        "launch\n"
    );
    case.stop(&mut host);
    no_capture_staging(&case);
}

#[test]
fn writer_alias_and_existing_endpoints_are_protected() {
    let case = Case::new();
    let target = case.0.join("sock");
    symlink("absent", &target).unwrap();
    let output = case.run(&["host", "ride.kex", "--target", "sock"]);
    assert!(String::from_utf8_lossy(&output.stderr).contains("target already exists"));
    assert_eq!(fs::read_link(&target).unwrap(), PathBuf::from("absent"));
    fs::remove_file(&target).unwrap();
    symlink("ride.kex", case.0.join("alias.kex")).unwrap();
    symlink(".", case.0.join("via-dir")).unwrap();
    let ride = case.0.join("ride.kex");
    fs::set_permissions(&ride, fs::Permissions::from_mode(0o640)).unwrap();
    let mut host = case.start();
    assert_eq!(
        fs::metadata(&target).unwrap().permissions().mode() & 0o777,
        0o600
    );
    for args in [
        &["host", "alias.kex", "--target", "other"][..],
        &["apply", "alias.kex", EDIT],
        &["apply", "via-dir/ride.kex", EDIT],
    ] {
        let refused = case.run(args);
        assert_eq!(refused.status.code(), Some(1));
        assert!(String::from_utf8_lossy(&refused.stderr).contains("ride is locked"));
    }
    assert!(!case.0.join("other").exists());
    let refused = case.run(&["host", "ride.kex", "--target", "sock"]);
    assert!(String::from_utf8_lossy(&refused.stderr).contains("target already exists"));
    assert_eq!(reply(case.request(&["get"]))["stdout"], RIDE);
    case.stop(&mut host);
    let applied = case.run(&["apply", "via-dir/alias.kex", EDIT]);
    assert!(applied.status.success(), "{applied:?}");
    assert_eq!(
        case.bytes(),
        RIDE.replacen("\"speed\": 6.7", "\"speed\": 0", 1)
    );
    assert_eq!(
        fs::metadata(&ride).unwrap().permissions().mode() & 0o777,
        0o640
    );
    assert_eq!(
        fs::read_link(case.0.join("alias.kex")).unwrap(),
        PathBuf::from("ride.kex")
    );
}

#[test]
fn failed_lock_acquisition_under_restrictive_umask_leaves_no_marker() {
    // Root can open a mode-000 directory and cannot exercise this failure.
    if unsafe { libc::geteuid() } == 0 {
        return;
    }
    let case = Case::new();
    let result = Command::new("sh")
        .current_dir(&case.0)
        .args([
            "-c",
            "umask 0777; exec \"$@\"",
            "sh",
            env!("CARGO_BIN_EXE_kexedit"),
            "apply",
            "ride.kex",
            EDIT,
        ])
        .output()
        .unwrap();
    assert_eq!(result.status.code(), Some(1));
    let diagnostic = String::from_utf8_lossy(&result.stderr);
    assert!(diagnostic.contains("Permission denied"), "{diagnostic}");
    assert_eq!(case.bytes(), RIDE);
    assert!(
        !case.0.join("ride.kex.kexedit-lock").exists(),
        "failed acquisition left its lock behind"
    );
    let next = case.run(&["apply", "ride.kex", EDIT]);
    assert!(
        next.status.success(),
        "{}",
        String::from_utf8_lossy(&next.stderr)
    );
    assert!(!case.0.join("ride.kex.kexedit-lock").exists());
}

#[test]
fn moved_parent_keeps_the_new_host_lock_when_the_old_host_stops() {
    let case = Case::new();
    let rides = case.0.join("rides");
    let moved = case.0.join("moved");
    fs::create_dir(&rides).unwrap();
    fs::write(rides.join("ride.kex"), RIDE).unwrap();
    let spawn = |target| {
        Host(
            case.cmd(&["host", "rides/ride.kex", "--target", target])
                .spawn()
                .unwrap(),
        )
    };
    let mut old = spawn("sock");
    assert_eq!(reply(case.request(&["get"]))["stdout"], RIDE);
    fs::rename(&rides, &moved).unwrap();
    fs::create_dir(&rides).unwrap();
    fs::write(rides.join("ride.kex"), RIDE).unwrap();
    let mut new = spawn("new.sock");
    let start = Instant::now();
    while !case.0.join("new.sock").exists() {
        assert!(start.elapsed() < WAIT, "replacement host did not bind");
        thread::sleep(Duration::from_millis(5));
    }
    let excluded = || {
        let result = case.run(&[
            "apply",
            "rides/ride.kex",
            r#"[{"p":["length"],"od":650,"oi":651}]"#,
        ]);
        assert_eq!(
            result.status.code(),
            Some(1),
            "replacement ride lost its writer lock"
        );
        assert!(String::from_utf8_lossy(&result.stderr).contains("ride is locked"));
    };
    excluded();
    let stale = reply(case.request(&["apply", EDIT]));
    assert_eq!(reply(case.request(&["stop"])), json!({"stdout": ""}));
    assert!(old.0.wait().unwrap().success());
    excluded();
    assert_eq!(
        stale["code"], 1,
        "old host edited the replacement ride: {stale:?}"
    );
    assert!(!moved.join("ride.kex.kexedit-lock").exists());
    assert!(!case.0.join("sock").exists());
    assert_eq!(fs::read_to_string(moved.join("ride.kex")).unwrap(), RIDE);
    assert_eq!(fs::read_to_string(rides.join("ride.kex")).unwrap(), RIDE);
    assert!(
        case.run(&["apply", "--target", "new.sock", EDIT])
            .status
            .success()
    );
    assert!(case.run(&["stop", "--target", "new.sock"]).status.success());
    assert!(new.0.wait().unwrap().success());
    assert!(!rides.join("ride.kex.kexedit-lock").exists());
    assert!(!case.0.join("new.sock").exists());
    assert!(
        case.run(&[
            "undo",
            "rides/ride.kex",
            r#"[{"p":["initial","speed"],"od":0,"oi":6.7}]"#
        ])
        .status
        .success()
    );
    assert_eq!(fs::read_to_string(rides.join("ride.kex")).unwrap(), RIDE);
}

#[test]
fn cleanup_does_not_remove_a_replacement_endpoint() {
    let case = Case::new();
    let mut host = case.start();
    let mut stop = case.connect();
    let target = case.0.join("sock");
    fs::remove_file(&target).unwrap();
    let replacement = UnixListener::bind(&target).unwrap();
    stop.write_all(br#"["stop"]"#).unwrap();
    stop.shutdown(Shutdown::Write).unwrap();
    assert_eq!(reply(stop), json!({"stdout": ""}));
    assert!(host.0.wait().unwrap().success());
    assert!(!case.0.join("ride.kex.kexedit-lock").exists());
    let _connection = UnixStream::connect(&target).expect("replacement survives stop");
    drop(replacement);
}

#[test]
fn wire_keeps_describe_and_sample_diagnostics() {
    let case = Case::new();
    let mut host = case.start();
    let help = case.run(&["--help"]);
    assert!(help.status.success());
    assert_eq!(
        reply(case.request(&["describe"]))["stdout"],
        String::from_utf8(help.stdout).unwrap()
    );
    assert_eq!(
        reply(case.request(&["sample", "650"])),
        json!({"code": 1, "error": "sample tick: expected an integer in [0, 650)"})
    );
    assert_eq!(
        reply(case.request(&["sample", "-1"])),
        json!({"code": 1, "error": "sample tick: expected a nonnegative integer"})
    );
    case.stop(&mut host);
}

#[test]
fn interrupted_and_unframed_requests_do_not_mutate_or_hold_stop() {
    let case = Case::new();
    let mut host = case.start();
    let mut interrupted = case.connect();
    interrupted.write_all(b"[\"apply\",").unwrap();
    interrupted.shutdown(Shutdown::Write).unwrap();
    assert_eq!(reply(interrupted)["code"], 1);
    let mut partial = case.connect();
    partial
        .write_all(json!(["apply", EDIT]).to_string().as_bytes())
        .unwrap();
    assert_eq!(reply(case.request(&["get"]))["stdout"], RIDE);
    case.stop(&mut host);
    assert_eq!(
        reply(partial),
        json!({"code": 1, "error": "host is stopping"})
    );
    assert_eq!(case.bytes(), RIDE);
}

#[test]
fn conflicting_commits_serialize_and_lost_reply_keeps_undo_history() {
    let case = Case::new();
    let mut host = case.start();
    let a = case.request(&["apply", EDIT]);
    let b = case.request(&["apply", EDIT]);
    let replies = [reply(a), reply(b)];
    assert_eq!(
        replies.iter().filter(|r| r["stdout"].is_string()).count(),
        1,
        "{replies:?}"
    );
    assert_eq!(
        replies
            .iter()
            .filter(|r| r["error"]
                .as_str()
                .is_some_and(|s| s.contains("expected 6.7, found 0")))
            .count(),
        1
    );
    let second = r#"[{"p":["initial","speed"],"od":0,"oi":2}]"#;
    let previous = case.bytes();
    drop(case.request(&["apply", second]));
    let start = Instant::now();
    while case.bytes() == previous {
        assert!(
            start.elapsed() < WAIT,
            "disconnected mutation never committed"
        );
        thread::sleep(Duration::from_millis(5));
    }
    assert_eq!(reply(case.request(&["undo"]))["stdout"], previous);
    assert_eq!(reply(case.request(&["undo"]))["stdout"], RIDE);
    assert_eq!(reply(case.request(&["undo"]))["code"], 1);
    case.stop(&mut host);
}

#[test]
fn client_reads_ops_locally_and_never_retries_after_losing_the_reply() {
    let case = Case::new();
    fs::write(case.0.join("local.json"), EDIT).unwrap();
    let listener = UnixListener::bind(case.0.join("sock")).unwrap();
    let mut client = Host(
        case.cmd(&["apply", "--target", "sock", "--ops-file", "local.json"])
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .spawn()
            .unwrap(),
    );
    let (mut peer, _) = listener.accept().unwrap();
    peer.set_read_timeout(Some(WAIT)).unwrap();
    let mut bytes = Vec::new();
    peer.read_to_end(&mut bytes).unwrap();
    assert_eq!(
        serde_json::from_slice::<Value>(&bytes).unwrap(),
        json!(["apply", EDIT])
    );
    drop(peer);
    let start = Instant::now();
    let status = loop {
        if let Some(status) = client.0.try_wait().unwrap() {
            break status;
        }
        assert!(
            start.elapsed() < WAIT,
            "client did not exit after lost reply"
        );
        thread::sleep(Duration::from_millis(5));
    };
    let mut error = String::new();
    client
        .0
        .stderr
        .take()
        .unwrap()
        .read_to_string(&mut error)
        .unwrap();
    assert_eq!(status.code(), Some(1));
    assert!(error.contains("outcome_unknown:"), "{error}");
    listener.set_nonblocking(true).unwrap();
    assert_eq!(
        listener.accept().unwrap_err().kind(),
        std::io::ErrorKind::WouldBlock
    );
}
