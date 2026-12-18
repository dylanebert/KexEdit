use std::{
    ffi::{CStr, CString, OsStr},
    fs::{File, Metadata, OpenOptions},
    io,
    mem::MaybeUninit,
    os::{
        fd::{AsRawFd, FromRawFd},
        unix::{
            ffi::OsStrExt,
            fs::{MetadataExt, OpenOptionsExt},
        },
    },
    path::Path,
    sync::Arc,
};

pub fn name(value: &OsStr) -> io::Result<CString> {
    CString::new(value.as_bytes()).map_err(io::Error::from)
}

fn status(value: libc::c_int) -> io::Result<()> {
    if value < 0 {
        Err(io::Error::last_os_error())
    } else {
        Ok(())
    }
}

pub fn same_file(a: &Metadata, b: &Metadata) -> bool {
    (a.dev(), a.ino()) == (b.dev(), b.ino())
}

type Identity = (libc::dev_t, libc::ino_t);

pub struct Directory(File);

impl Directory {
    pub fn open(path: &Path) -> io::Result<Self> {
        OpenOptions::new()
            .read(true)
            .custom_flags(libc::O_DIRECTORY | libc::O_NOFOLLOW)
            .open(path)
            .map(Self)
    }

    fn open_at(&self, name: &CStr, flags: libc::c_int) -> io::Result<File> {
        // All names and descriptors outlive the call; successful openat returns an owned fd.
        let fd = unsafe {
            libc::openat(
                self.0.as_raw_fd(),
                name.as_ptr(),
                flags | libc::O_CLOEXEC | libc::O_NOFOLLOW,
                0o600 as libc::c_int,
            )
        };
        status(fd)?;
        Ok(unsafe { File::from_raw_fd(fd) })
    }

    fn identity_at(&self, name: &CStr) -> io::Result<Option<Identity>> {
        let mut stat = MaybeUninit::<libc::stat>::uninit();
        // Inspect without opening the child: its permissions may forbid opening it.
        let result = unsafe {
            libc::fstatat(
                self.0.as_raw_fd(),
                name.as_ptr(),
                stat.as_mut_ptr(),
                libc::AT_SYMLINK_NOFOLLOW,
            )
        };
        match status(result) {
            Ok(()) => {
                let stat = unsafe { stat.assume_init() };
                Ok(Some((stat.st_dev, stat.st_ino)))
            }
            Err(err) if err.kind() == io::ErrorKind::NotFound => Ok(None),
            Err(err) => Err(err),
        }
    }

    fn remove_owned_dir(&self, name: &CStr, identity: Identity) -> io::Result<()> {
        // Unix has no inode-conditional rmdir. Check the marker in its pinned
        // parent; cooperating writers cannot replace it while it exists.
        if self.identity_at(name)? == Some(identity) {
            status(unsafe {
                libc::unlinkat(self.0.as_raw_fd(), name.as_ptr(), libc::AT_REMOVEDIR)
            })?;
        }
        Ok(())
    }

    pub fn read(&self, name: &CStr) -> io::Result<File> {
        self.open_at(name, libc::O_RDONLY | libc::O_NONBLOCK)
    }

    pub fn create_file(&self, name: &CStr) -> io::Result<File> {
        self.open_at(name, libc::O_WRONLY | libc::O_CREAT | libc::O_EXCL)
    }

    pub fn metadata(&self) -> io::Result<Metadata> {
        self.0.metadata()
    }

    pub fn file(&self) -> &File {
        &self.0
    }

    pub fn rename_to(&self, from: &CStr, directory: &Self, to: &CStr) -> io::Result<()> {
        status(unsafe {
            libc::renameat(
                self.0.as_raw_fd(),
                from.as_ptr(),
                directory.0.as_raw_fd(),
                to.as_ptr(),
            )
        })
    }

    pub fn link_to(&self, from: &CStr, directory: &Self, to: &CStr) -> io::Result<()> {
        status(unsafe {
            libc::linkat(
                self.0.as_raw_fd(),
                from.as_ptr(),
                directory.0.as_raw_fd(),
                to.as_ptr(),
                0,
            )
        })
    }

    pub fn remove_file(&self, name: &CStr) -> io::Result<()> {
        status(unsafe { libc::unlinkat(self.0.as_raw_fd(), name.as_ptr(), 0) })
    }
}

/// An empty directory marker, located relative to its original parent, not a path.
pub struct OwnedDir {
    parent: Arc<Directory>,
    name: CString,
    pub directory: Directory,
    identity: Option<Identity>,
}

impl OwnedDir {
    pub fn create(parent: Arc<Directory>, name: CString) -> io::Result<Self> {
        status(unsafe { libc::mkdirat(parent.0.as_raw_fd(), name.as_ptr(), 0o700) })?;
        let changed = || io::Error::other("new directory marker was replaced");
        let identity = parent.identity_at(&name)?.ok_or_else(changed)?;
        let pin = || -> io::Result<Directory> {
            let file = parent.open_at(&name, libc::O_RDONLY | libc::O_DIRECTORY)?;
            let metadata = file.metadata()?;
            if (metadata.dev() as libc::dev_t, metadata.ino() as libc::ino_t) != identity {
                return Err(changed());
            }
            Ok(Directory(file))
        };
        match pin() {
            Ok(directory) => Ok(Self {
                parent,
                name,
                directory,
                identity: Some(identity),
            }),
            Err(err) => {
                parent.remove_owned_dir(&name, identity)?;
                Err(err)
            }
        }
    }

    pub fn in_place(&self) -> io::Result<bool> {
        let Some(identity) = self.identity else {
            return Ok(false);
        };
        Ok(self.parent.identity_at(&self.name)? == Some(identity))
    }

    pub fn remove(&mut self) -> io::Result<()> {
        if let Some(identity) = self.identity {
            self.parent.remove_owned_dir(&self.name, identity)?;
            self.identity = None;
        }
        Ok(())
    }
}

impl Drop for OwnedDir {
    fn drop(&mut self) {
        let _ = self.remove();
    }
}
