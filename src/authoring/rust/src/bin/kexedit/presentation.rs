use std::{env, fs, io, path::PathBuf, process::Command};

pub fn command() -> io::Result<Command> {
    let configured = |key| {
        env::var_os(key)
            .map(PathBuf::from)
            .filter(|path| path.is_absolute())
            .ok_or_else(|| io::Error::other(format!("set {key} to an absolute path")))
    };
    let bun = configured("KEXEDIT_PRESENTATION_BUN")?;
    let entry = fs::canonicalize(configured("KEXEDIT_PRESENTATION_COMPANION")?)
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
