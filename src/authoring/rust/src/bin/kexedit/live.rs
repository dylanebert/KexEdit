use std::{
    fs,
    io::{self, Read as _, Write as _},
    net::Shutdown,
    os::{
        fd::AsRawFd,
        unix::{
            fs::{FileTypeExt, MetadataExt},
            net::{UnixListener, UnixStream},
        },
    },
};

use kexedit_authoring::SavedRide;
use serde_json::{Value, json};

use super::{
    Failure, Live, Read, View, capture,
    file_edit::{Edit, Ops, Session},
    help, input_error, inspect, parse_read,
    viewer::Viewer,
};

type Reply = Result<String, Failure>;

pub fn client(target: &str, action: Live<'_>) -> Reply {
    let (words, presentation, mutation) = match action {
        Live::Apply(ops) => (
            vec![
                "apply".into(),
                ops.text().map_err(input_error)?.into_owned(),
            ],
            None,
            true,
        ),
        Live::Undo => (vec!["undo".into()], None, true),
        Live::Stop => (vec!["stop".into()], None, false),
        Live::Describe => (vec!["describe".into()], None, false),
        Live::Capture(request) => {
            let mut words = vec![
                "capture".into(),
                "--output".into(),
                capture::absolute(request.output)?,
            ];
            if request.replace {
                words.push("--replace".into());
            }
            (words, None, false)
        }
        Live::Read(read, json) => {
            let words = match read {
                Read::Get => vec!["get".into()],
                Read::Solve => vec!["solve".into()],
                Read::Sample(tick) => vec!["sample".into(), tick.to_string()],
                Read::Observe { tick, offset } => {
                    let mut words = vec!["observe".into(), tick.to_string()];
                    if let Some(offset) = offset {
                        words.extend(["--offset".into(), offset.to_string()]);
                    }
                    words
                }
            };
            (words, Some((read, json)), false)
        }
    };
    let mut socket =
        UnixStream::connect(target).map_err(|err| input_error(format!("{target}: {err}")))?;
    let lost = |reason: &str| {
        input_error(if mutation {
            format!("outcome_unknown: {reason}; read the ride before editing again")
        } else {
            reason.to_owned()
        })
    };
    let mut response = Vec::new();
    socket
        .write_all(json!(words).to_string().as_bytes())
        .and_then(|()| socket.shutdown(Shutdown::Write))
        .and_then(|()| socket.read_to_end(&mut response))
        .map_err(|err| lost(&format!("{target}: {err}")))?;
    let result: Value =
        serde_json::from_slice(&response).map_err(|_| lost("lost host response"))?;
    if let Some(output) = result["stdout"].as_str() {
        return match presentation {
            Some((read, json)) => inspect::present(output.into(), read, json),
            None => Ok(output.into()),
        };
    }
    if let (Some(code @ (1 | 2)), Some(error)) = (result["code"].as_u64(), result["error"].as_str())
    {
        return Err((code as u8, error.into()));
    }
    Err(lost("invalid host response"))
}

struct Endpoint<'a> {
    path: &'a str,
    identity: Option<(u64, u64)>,
}

impl Endpoint<'_> {
    fn remove(&mut self) -> io::Result<()> {
        let Some(identity) = self.identity else {
            return Ok(());
        };
        match fs::symlink_metadata(self.path) {
            Ok(meta) if (meta.dev(), meta.ino()) == identity => fs::remove_file(self.path),
            Ok(_) => Ok(()), // Leave a replacement endpoint alone.
            Err(err) if err.kind() == io::ErrorKind::NotFound => Ok(()),
            Err(err) => Err(err),
        }?;
        self.identity = None;
        Ok(())
    }
}

impl Drop for Endpoint<'_> {
    fn drop(&mut self) {
        let _ = self.remove();
    }
}

pub fn host(path: &str, target: &str, view: Option<View>) -> Reply {
    match fs::symlink_metadata(target) {
        Ok(_) => return Err(input_error(format!("target already exists: {target}"))),
        Err(err) if err.kind() == io::ErrorKind::NotFound => (),
        Err(err) => return Err(input_error(format!("{target}: {err}"))),
    }
    let mut session = Session::open(path).map_err(input_error)?;
    if !matches!(session.ride, SavedRide::Shaped(_) | SavedRide::Sampled(_)) {
        return Err(input_error("host requires a version 5 or 6 ride"));
    }
    // The headless executable is single-threaded. Mask at bind, not after it.
    let mask = unsafe { libc::umask(0o177) };
    let listener = UnixListener::bind(target);
    unsafe { libc::umask(mask) };
    let socket_error = |err: io::Error| input_error(format!("{target}: {err}"));
    let listener = listener.map_err(socket_error)?;
    let meta = fs::symlink_metadata(target).map_err(socket_error)?;
    if !meta.file_type().is_socket() || meta.uid() != unsafe { libc::geteuid() } {
        return Err(input_error(format!(
            "target is not an owner-only socket: {target}"
        )));
    }
    let mut endpoint = Endpoint {
        path: target,
        identity: Some((meta.dev(), meta.ino())),
    };
    if meta.mode() & 0o777 != 0o600 {
        return Err(input_error(format!(
            "target is not an owner-only socket: {target}"
        )));
    }
    listener.set_nonblocking(true).map_err(socket_error)?;
    let mut viewer = view
        .map(Viewer::start)
        .transpose()
        .map_err(|err| input_error(format!("host --view: {err}")))?;
    eprintln!("host listening: {target}");
    let mut stop = serve(
        &listener,
        &mut session,
        view.map(|view| view.offset),
        viewer.as_mut(),
    )
    .map_err(socket_error)?;
    drop(viewer);
    let unlink = endpoint.remove().map_err(socket_error);
    drop(listener);
    let unlock = session.close().map_err(input_error);
    let cleanup = unlink.and(unlock).map(|()| String::new());
    // Stop is acknowledged only after the listener and writer are released.
    let _ = stop.write_all(&envelope(cleanup.clone()));
    cleanup
}

fn envelope(result: Reply) -> Vec<u8> {
    let value = match result {
        Ok(stdout) => json!({"stdout": stdout}),
        Err((code, error)) => json!({"code": code, "error": error}),
    };
    value.to_string().into_bytes()
}

fn run_request(
    session: &mut Session,
    verb: &str,
    args: &[&str],
    default_offset: Option<f64>,
) -> Reply {
    match (verb, args) {
        ("describe", []) => Ok(help::TOP.into()),
        ("apply", [ops]) => session
            .edit(Edit::Apply, Some(Ops::Inline(ops)))
            .map_err(input_error),
        ("undo", []) => session.edit(Edit::Undo, None).map_err(input_error),
        ("undo", _) => Err(input_error("host undo takes no inverse argument")),
        ("capture", _) => session.capture(
            capture::parse(args).ok_or_else(|| input_error("invalid host capture request"))?,
        ),
        ("get" | "sample" | "solve" | "observe", _) => {
            let (mut read, json) = parse_read(verb, args).map_err(input_error)?;
            if json {
                return Err(input_error("invalid host request"));
            }
            if let Read::Observe { offset, .. } = &mut read {
                *offset = offset.or(default_offset);
            }
            inspect::read(&session.ride, read)
        }
        _ => Err(input_error("invalid host request")),
    }
}

struct Peer {
    socket: UnixStream,
    request: Vec<u8>,
    reply: Option<(Vec<u8>, usize)>,
}

impl Peer {
    fn flush(&mut self) -> bool {
        let (bytes, sent) = self.reply.as_mut().expect("pending reply");
        match self.socket.write(&bytes[*sent..]) {
            Ok(0) => false,
            Ok(n) => {
                *sent += n;
                *sent < bytes.len()
            }
            Err(err) => transient(&err),
        }
    }
}

// Each connection supplies one JSON array framed by write EOF. Only complete
// requests enter the serial session. Reply delivery cannot roll back an edit.
fn serve(
    listener: &UnixListener,
    session: &mut Session,
    default_offset: Option<f64>,
    mut viewer: Option<&mut Viewer>,
) -> io::Result<UnixStream> {
    use libc::{POLLIN, POLLOUT, pollfd};
    let mut peers: Vec<Peer> = Vec::new();
    let mut fds = Vec::new();
    let mut chunk = [0; 8192];
    loop {
        fds.clear();
        fds.push(pollfd {
            fd: listener.as_raw_fd(),
            events: POLLIN,
            revents: 0,
        });
        fds.extend(peers.iter().map(|peer| pollfd {
            fd: peer.socket.as_raw_fd(),
            events: if peer.reply.is_some() {
                POLLOUT
            } else {
                POLLIN
            },
            revents: 0,
        }));
        if let Some(viewer) = &viewer {
            fds.push(viewer.pollfd());
        }
        // All descriptors stay open and the pollfd array is writable during poll.
        if unsafe { libc::poll(fds.as_mut_ptr(), fds.len() as libc::nfds_t, -1) } < 0 {
            let err = io::Error::last_os_error();
            if err.kind() == io::ErrorKind::Interrupted {
                continue;
            }
            return Err(err);
        }
        if let Some(viewer) = &mut viewer {
            viewer
                .service(fds[peers.len() + 1].revents, &session.ride)
                .map_err(|err| io::Error::other(format!("host --view: {err}")))?;
        }
        let mut i = 0;
        let mut stop = None;
        peers.retain_mut(|peer| {
            i += 1;
            if stop.is_some() || fds[i].revents == 0 {
                return true;
            }
            if peer.reply.is_some() {
                return peer.flush();
            }
            match peer.socket.read(&mut chunk) {
                Ok(0) => {
                    // A stop reply is sent outside the loop after cleanup.
                    let result = match serde_json::from_slice::<Vec<String>>(&peer.request) {
                        Ok(words) if words == ["stop"] => {
                            stop = Some(peer.socket.as_raw_fd());
                            return true;
                        }
                        Ok(words) if !words.is_empty() => run_request(
                            session,
                            &words[0],
                            &words[1..].iter().map(String::as_str).collect::<Vec<_>>(),
                            default_offset,
                        ),
                        _ => Err(input_error("invalid host request")),
                    };
                    peer.request = Vec::new();
                    peer.reply = Some((envelope(result), 0));
                    return peer.flush();
                }
                Ok(n) => peer.request.extend_from_slice(&chunk[..n]),
                Err(err) if transient(&err) => (),
                Err(_) => return false,
            }
            true
        });
        if let Some(stop) = stop {
            let index = peers
                .iter()
                .position(|peer| peer.socket.as_raw_fd() == stop)
                .unwrap();
            let stop = peers.swap_remove(index).socket;
            // Do not wait for peers that aren't reading, including partial senders.
            for mut peer in peers {
                peer.reply
                    .get_or_insert_with(|| (envelope(Err(input_error("host is stopping"))), 0));
                peer.flush();
            }
            return Ok(stop);
        }
        if fds[0].revents != 0 {
            match listener.accept() {
                Ok((socket, _)) => {
                    socket.set_nonblocking(true)?;
                    peers.push(Peer {
                        socket,
                        request: Vec::new(),
                        reply: None,
                    });
                }
                Err(err) if transient(&err) => (),
                Err(err) => return Err(err),
            }
        }
    }
}

pub(super) fn transient(err: &io::Error) -> bool {
    matches!(
        err.kind(),
        io::ErrorKind::WouldBlock | io::ErrorKind::Interrupted
    )
}
