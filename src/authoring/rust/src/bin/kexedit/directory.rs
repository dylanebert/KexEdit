use std::{
    ffi::{CStr, CString, OsStr},
    fs::{File, Metadata, OpenOptions},
    io,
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

    pub fn remove_file(&self, name: &CStr) -> io::Result<()> {
        status(unsafe { libc::unlinkat(self.0.as_raw_fd(), name.as_ptr(), 0) })
    }
}

/// An empty directory marker, located relative to its original parent, not a path.
pub struct OwnedDir {
    parent: Arc<Directory>,
    name: CString,
    pub directory: Directory,
    owned: bool,
}

impl OwnedDir {
    pub fn create(parent: Arc<Directory>, name: CString) -> io::Result<Self> {
        status(unsafe { libc::mkdirat(parent.0.as_raw_fd(), name.as_ptr(), 0o700) })?;
        let directory = Directory(parent.open_at(&name, libc::O_RDONLY | libc::O_DIRECTORY)?);
        Ok(Self {
            parent,
            name,
            directory,
            owned: true,
        })
    }

    pub fn in_place(&self) -> io::Result<bool> {
        match self
            .parent
            .open_at(&self.name, libc::O_RDONLY | libc::O_DIRECTORY)
        {
            Ok(current) => Ok(same_file(&current.metadata()?, &self.directory.metadata()?)),
            Err(err)
                if matches!(
                    err.raw_os_error(),
                    Some(libc::ENOENT | libc::ENOTDIR | libc::ELOOP)
                ) =>
            {
                Ok(false)
            }
            Err(err) => Err(err),
        }
    }

    pub fn remove(&mut self) -> io::Result<()> {
        // Unix has no inode-conditional rmdir. Check the marker in its pinned
        // parent; cooperating writers cannot replace it while it exists.
        if self.owned && self.in_place()? {
            status(unsafe {
                libc::unlinkat(
                    self.parent.0.as_raw_fd(),
                    self.name.as_ptr(),
                    libc::AT_REMOVEDIR,
                )
            })?;
        }
        self.owned = false;
        Ok(())
    }
}

impl Drop for OwnedDir {
    fn drop(&mut self) {
        let _ = self.remove();
    }
}
