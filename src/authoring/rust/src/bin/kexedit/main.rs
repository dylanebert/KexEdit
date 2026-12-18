#[cfg(unix)]
mod capture;
#[cfg(unix)]
mod directory;
mod file_edit;
mod help;
mod inspect;
#[cfg(unix)]
mod live;
mod offset;
#[cfg(unix)]
mod presentation;
#[cfg(unix)]
mod viewer;

use std::{
    env, fs,
    io::{self, Write},
    path::Path,
    process::ExitCode,
};

use file_edit::{Edit, Ops};
use kexedit_authoring::open_saved_ride;

#[derive(Clone, Copy, Debug, PartialEq)]
enum Read {
    Get,
    Sample(i64),
    Solve,
    Observe { tick: i64, offset: Option<f64> },
}

#[derive(Clone, Copy, Debug, PartialEq)]
struct View {
    no_open: bool,
    offset: f64,
}

#[derive(Debug, PartialEq)]
enum Command<'a> {
    Help(&'static str),
    File {
        path: &'a str,
        read: Read,
        json: bool,
    },
    #[cfg(unix)]
    Capture {
        path: &'a str,
        capture: capture::Capture<'a>,
    },
    Edit {
        path: &'a str,
        edit: Edit,
        ops: Ops<'a>,
    },
    Host {
        path: &'a str,
        target: &'a str,
        view: Option<View>,
    },
    Live {
        target: &'a str,
        action: Live<'a>,
    },
}

#[derive(Debug, PartialEq)]
enum Live<'a> {
    Read(Read, bool),
    #[cfg(unix)]
    Capture(capture::Capture<'a>),
    Apply(Ops<'a>),
    Undo,
    Stop,
    Describe,
}

fn tick(verb: &str, text: Option<&str>) -> Result<i64, String> {
    text.filter(|s| !s.is_empty() && s.bytes().all(|b| b.is_ascii_digit()))
        .and_then(|s| s.parse().ok())
        .filter(|&tick| tick <= 9_007_199_254_740_991)
        .ok_or_else(|| format!("{verb} tick: expected a nonnegative integer"))
}

fn parse<'a>(args: &[&'a str]) -> Result<Command<'a>, String> {
    let (verb, args) = match args {
        [] | ["--help" | "-h" | "describe"] => return Ok(Command::Help(help::TOP)),
        [verb, args @ ..] => (*verb, args),
    };
    let usage = help::command(verb).ok_or_else(|| help::unknown(verb))?;
    if matches!(args, ["--help" | "-h"]) {
        return Ok(Command::Help(usage));
    }
    #[cfg(not(unix))]
    if verb == "capture" {
        return Err("capture: requires a Unix executable".into());
    }
    let invalid = || usage.trim_end().to_owned();
    let valid_path = |path: &str| !path.is_empty() && !path.starts_with("--");
    if verb == "host" {
        return match args {
            [path, "--target", target, options @ ..] if valid_path(path) && valid_path(target) => {
                let view = match options {
                    [] => None,
                    ["--view", options @ ..] => {
                        let (no_open, options) = match options {
                            ["--no-open", rest @ ..] => (true, rest),
                            _ => (false, options),
                        };
                        let offset = match options {
                            [] => 0.0,
                            ["--offset", value] => {
                                offset::parse(value).ok_or("offset: expected finite meters")?
                            }
                            _ => return Err(invalid()),
                        };
                        Some(View { no_open, offset })
                    }
                    _ => return Err(invalid()),
                };
                Ok(Command::Host { path, target, view })
            }
            _ => Err(invalid()),
        };
    }
    if let ["--target", target, args @ ..] = args {
        if !valid_path(target) {
            return Err(invalid());
        }
        let action = match verb {
            "undo" if args.is_empty() => Live::Undo,
            "stop" if args.is_empty() => Live::Stop,
            "describe" if args.is_empty() => Live::Describe,
            "apply" => Live::Apply(parse_ops(args).ok_or_else(invalid)?),
            #[cfg(unix)]
            "capture" => Live::Capture(capture::parse(args).ok_or_else(invalid)?),
            "get" | "sample" | "solve" | "observe" => {
                let (read, json) = parse_read(verb, args)?;
                Live::Read(read, json)
            }
            _ => return Err(invalid()),
        };
        return Ok(Command::Live { target, action });
    }
    let Some((&path, args)) = args.split_first() else {
        return Err(invalid());
    };
    if !valid_path(path) || matches!(verb, "stop" | "describe") {
        return Err(invalid());
    }
    if matches!(verb, "apply" | "undo") {
        let ops = parse_ops(args).ok_or_else(invalid)?;
        let edit = if verb == "apply" {
            Edit::Apply
        } else {
            Edit::Undo
        };
        return Ok(Command::Edit { path, edit, ops });
    }
    #[cfg(unix)]
    if verb == "capture" {
        return Ok(Command::Capture {
            path,
            capture: capture::parse(args).ok_or_else(invalid)?,
        });
    }
    let (read, json) = parse_read(verb, args)?;
    Ok(Command::File { path, read, json })
}

fn parse_ops<'a>(args: &[&'a str]) -> Option<Ops<'a>> {
    match args {
        ["--ops-file", file] if !file.is_empty() && !file.starts_with("--") => {
            Some(Ops::File(file))
        }
        [text] if !text.starts_with("--") => Some(Ops::Inline(text)),
        _ => None,
    }
}

fn parse_read(verb: &str, args: &[&str]) -> Result<(Read, bool), String> {
    let mut args = args.iter().copied();
    let tick = if matches!(verb, "sample" | "observe") {
        Some(tick(verb, args.next())?)
    } else {
        None
    };
    let mut json = false;
    let mut offset = None;
    while let Some(arg) = args.next() {
        match arg {
            "--json" if verb != "get" && !json => json = true,
            "--offset" if verb == "observe" && offset.is_none() => {
                offset = Some(
                    args.next()
                        .and_then(offset::parse)
                        .ok_or("offset: expected finite meters")?,
                );
            }
            _ => return Err(format!("{verb}: unexpected argument '{arg}'")),
        }
    }
    let read = match (verb, tick) {
        ("get", _) => Read::Get,
        ("solve", _) => Read::Solve,
        ("sample", Some(tick)) => Read::Sample(tick),
        ("observe", Some(tick)) => Read::Observe { tick, offset },
        _ => unreachable!(),
    };
    Ok((read, json))
}

type Failure = (u8, String);

fn input_error(message: impl Into<String>) -> Failure {
    (1, message.into())
}

fn load(path: &Path) -> Result<kexedit_authoring::SavedRide, String> {
    let text = fs::read_to_string(path).map_err(|err| format!("{}: {err}", path.display()))?;
    open_saved_ride(&text).map_err(|err| String::from_utf16_lossy(&err))
}

fn run(args: &[&str]) -> Result<String, Failure> {
    match parse(args).map_err(input_error)? {
        Command::Help(text) => Ok(text.into()),
        Command::Edit { path, edit, ops } => {
            file_edit::commit(path, edit, ops).map_err(input_error)
        }
        Command::File { path, read, json } => {
            let ride = load(Path::new(path)).map_err(input_error)?;
            inspect::present(inspect::read(&ride, read)?, read, json)
        }
        #[cfg(unix)]
        Command::Capture { path, capture } => capture::file(path, capture),
        #[cfg(unix)]
        Command::Host { path, target, view } => live::host(path, target, view),
        #[cfg(unix)]
        Command::Live { target, action } => live::client(target, action),
        #[cfg(not(unix))]
        Command::Host { .. } | Command::Live { .. } => {
            Err(input_error("Live targets require Unix sockets."))
        }
    }
}

fn main() -> ExitCode {
    let result = env::args_os()
        .skip(1)
        .map(|arg| arg.into_string())
        .collect::<Result<Vec<_>, _>>()
        .map_err(|_| input_error("Arguments must be UTF-8."))
        .and_then(|args| run(&args.iter().map(String::as_str).collect::<Vec<_>>()))
        .and_then(|output| {
            io::stdout()
                .lock()
                .write_all(output.as_bytes())
                .map_err(|err| input_error(format!("stdout: {err}")))
        });
    match result {
        Ok(()) => ExitCode::SUCCESS,
        Err((code, message)) => {
            eprintln!("{message}");
            ExitCode::from(code)
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn malformed_operands_are_input_errors_before_opening_the_file() {
        for (args, diagnostic) in [
            (&["sample", "missing", "-1"][..], "sample tick"),
            (&["sample", "missing", "1e2"], "sample tick"),
            (&["observe", "missing", "9007199254740992"], "observe tick"),
            (&["observe", "missing", "0", "--offset"], "finite meters"),
            (
                &["observe", "missing", "0", "--offset", "0b2"],
                "finite meters",
            ),
            (
                &["observe", "missing", "0", "--offset", "NaN"],
                "finite meters",
            ),
            (
                &["observe", "missing", "0", "--offset", "1e999"],
                "finite meters",
            ),
            (
                &["solve", "missing", "--json", "--json"],
                "unexpected argument",
            ),
            (&["get", "missing", "--json"], "unexpected argument"),
            (
                &["get", "--target", "ride.sock", "--json"],
                "unexpected argument",
            ),
            (&["undo", "--target", "ride.sock", "[]"], "Usage:"),
        ] {
            let (code, message) = run(args).unwrap_err();
            assert_eq!(code, 1, "{args:?}");
            assert!(message.contains(diagnostic), "{args:?}: {message}");
        }
    }

    #[test]
    fn observe_parses_signed_offset_and_json() {
        assert_eq!(
            parse(&[
                "observe", "drop.kex", "0325", "--json", "--offset", "-0.125"
            ]),
            Ok(Command::File {
                path: "drop.kex",
                read: Read::Observe {
                    tick: 325,
                    offset: Some(-0.125)
                },
                json: true
            })
        );
    }
}
