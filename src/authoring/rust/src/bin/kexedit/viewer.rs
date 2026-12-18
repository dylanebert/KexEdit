use std::{
    io::{self, Read as _, Write as _},
    os::{
        fd::{AsRawFd, OwnedFd},
        unix::net::UnixStream,
    },
    process::{Child, Stdio},
    time::Duration,
};

use kexedit_authoring::SavedRide;

use super::{Read, View, inspect, presentation};

// The inherited channel belongs to this host, not the public Unix pathname.
// The companion sends '!' once ready, then '?' per snapshot, never pipelined.
// Replies are canonical ride JSON followed by NUL (which JSON escapes).
pub struct Viewer {
    channel: UnixStream,
    child: Child,
    reply: Option<(Vec<u8>, usize)>,
}

impl Viewer {
    pub fn start(view: View) -> io::Result<Self> {
        let (channel, companion) = UnixStream::pair()?;
        channel.set_read_timeout(Some(Duration::from_secs(5)))?;
        let mut command = presentation::command()?;
        command.arg("--host-view").arg(view.offset.to_string());
        if view.no_open {
            command.arg("--no-open");
        }
        let child = command
            .stdin(Stdio::from(OwnedFd::from(companion)))
            .spawn()
            .map_err(|err| io::Error::other(format!("cannot start companion: {err}")))?;
        drop(command); // Release the parent's copy of the companion's endpoint.
        let mut viewer = Self {
            channel,
            child,
            reply: None,
        };
        let mut ready = [0];
        viewer
            .channel
            .read_exact(&mut ready)
            .map_err(|err| io::Error::other(format!("companion did not start: {err}")))?;
        if ready != *b"!" {
            return Err(io::Error::other("invalid companion startup response"));
        }
        viewer.channel.set_nonblocking(true)?;
        Ok(viewer)
    }

    pub fn pollfd(&self) -> libc::pollfd {
        libc::pollfd {
            fd: self.channel.as_raw_fd(),
            events: libc::POLLIN
                | if self.reply.is_some() {
                    libc::POLLOUT
                } else {
                    0
                },
            revents: 0,
        }
    }

    pub fn service(&mut self, events: libc::c_short, ride: &SavedRide) -> io::Result<()> {
        if events & (libc::POLLHUP | libc::POLLERR | libc::POLLNVAL) != 0 {
            return Err(io::Error::other("companion disconnected"));
        }
        if events & libc::POLLIN != 0 {
            let mut request = [0; 2];
            match self.channel.read(&mut request) {
                Ok(0) => return Err(io::Error::other("companion disconnected")),
                Ok(1) if request[0] == b'?' && self.reply.is_none() => {
                    let mut text = inspect::read(ride, Read::Get)
                        .map_err(|(_, err)| io::Error::other(err))?
                        .into_bytes();
                    text.push(0);
                    self.reply = Some((text, 0));
                }
                Ok(_) => return Err(io::Error::other("invalid companion snapshot request")),
                Err(err) if super::live::transient(&err) => (),
                Err(err) => return Err(err),
            }
        }
        if events & libc::POLLOUT != 0
            && let Some((bytes, sent)) = &mut self.reply
        {
            match self.channel.write(&bytes[*sent..]) {
                Ok(0) => return Err(io::Error::other("companion disconnected")),
                Ok(n) => {
                    *sent += n;
                    if *sent == bytes.len() {
                        self.reply = None;
                    }
                }
                Err(err) if super::live::transient(&err) => (),
                Err(err) => return Err(err),
            }
        }
        Ok(())
    }
}

impl Drop for Viewer {
    fn drop(&mut self) {
        // Close the HTTP listener before releasing the ride or acknowledging stop.
        let _ = self.child.kill();
        let _ = self.child.wait();
    }
}
