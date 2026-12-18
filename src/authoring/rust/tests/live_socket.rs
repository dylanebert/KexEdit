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
        let dir = std::env::temp_dir().join(format!("kx-{}-{stamp}", std::process::id()));
        fs::create_dir(&dir).unwrap();
        fs::write(dir.join("ride.kex"), RIDE).unwrap();
        Self(dir)
    }

    fn cmd(&self, args: &[&str]) -> Command {
        let mut cmd = Command::new(env!("CARGO_BIN_EXE_kexedit"));
        cmd.current_dir(&self.0).args(args);
        cmd
    }

    fn run(&self, args: &[&str]) -> Output {
        self.cmd(args).output().unwrap()
    }

    fn start(&self) -> Host {
        let host = Host(
            self.cmd(&["host", "ride.kex", "--target", "sock"])
                .stdout(Stdio::null())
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
    let mut host = case.start();
    assert_eq!(
        fs::metadata(&target).unwrap().permissions().mode() & 0o777,
        0o600
    );
    for args in [
        &["host", "alias.kex", "--target", "other"][..],
        &["apply", "alias.kex", EDIT],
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
    assert!(case.run(&["apply", "alias.kex", EDIT]).status.success());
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
