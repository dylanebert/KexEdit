mod file_edit;
mod help;
mod inspect;
mod offset;

use std::{
    env, fs,
    io::{self, Write},
    process::ExitCode,
};

use file_edit::{Edit, Ops};
use kexedit_authoring::open_saved_ride;

#[derive(Debug, PartialEq)]
enum Read {
    Get,
    Sample(i64),
    Solve,
    Observe { tick: i64, offset: f64 },
}

#[derive(Debug, PartialEq)]
enum Command<'a> {
    Help(&'static str),
    File {
        path: &'a str,
        read: Read,
        json: bool,
    },
    Edit {
        path: &'a str,
        edit: Edit,
        ops: Ops<'a>,
    },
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
    if !matches!(
        verb,
        "get" | "sample" | "solve" | "observe" | "apply" | "undo"
    ) {
        return Err(format!("{verb}: not available in this executable"));
    }
    let Some((&path, args)) = args.split_first() else {
        return Err(usage.trim_end().into());
    };
    if path == "--target" {
        return Err("Live targets are not available in this executable.".into());
    }
    if path.is_empty() || path.starts_with("--") {
        return Err(usage.trim_end().into());
    }
    if matches!(verb, "apply" | "undo") {
        let ops = match args {
            ["--ops-file", file] if !file.is_empty() && !file.starts_with("--") => Ops::File(file),
            [text] if !text.starts_with("--") => Ops::Inline(text),
            _ => return Err(usage.trim_end().into()),
        };
        let edit = if verb == "apply" {
            Edit::Apply
        } else {
            Edit::Undo
        };
        return Ok(Command::Edit { path, edit, ops });
    }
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
        ("observe", Some(tick)) => Read::Observe {
            tick,
            offset: offset.unwrap_or(0.0),
        },
        _ => unreachable!(),
    };
    Ok(Command::File { path, read, json })
}

type Failure = (u8, String);

fn input_error(message: impl Into<String>) -> Failure {
    (1, message.into())
}

fn run(args: &[&str]) -> Result<String, Failure> {
    match parse(args).map_err(input_error)? {
        Command::Help(text) => Ok(text.into()),
        Command::Edit { path, edit, ops } => {
            file_edit::commit(path, edit, ops).map_err(input_error)
        }
        Command::File { path, read, json } => {
            let text =
                fs::read_to_string(path).map_err(|err| input_error(format!("{path}: {err}")))?;
            let ride = open_saved_ride(&text)
                .map_err(|err| input_error(String::from_utf16_lossy(&err)))?;
            inspect::read(&ride, read, json)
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
            (&["get", "--target", "ride.sock"], "Live targets"),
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
                    offset: -0.125
                },
                json: true
            })
        );
    }
}
