use crate::state::{fields, finite, invalid, member, named, tick};
use crate::{Json, Node, RideState, StateError, Value, read_state};

#[derive(Debug)]
pub struct LegacyV1Document {
    pub state: RideState,
    pub spans: Vec<LegacySpan>,
}

#[derive(Debug)]
pub struct LegacySpan {
    pub start: f64,
    pub end: f64,
    pub normal: Vec<LegacyKey>,
    pub lateral: Vec<LegacyKey>,
    pub roll: Vec<LegacyKey>,
    pub target: Vec<LegacyKey>,
    pub accel: Vec<LegacyKey>,
}

#[derive(Debug)]
pub struct LegacyKey {
    pub tick: f64,
    pub value: f64,
    pub ease: KeyEase,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum KeyEase {
    Hold,
    Linear,
}

const BASE_FIELDS: &[&str] = &["version", "initial", "constants", "spans"];

/// Validate the v1 schema of a decoded envelope without evaluating motion.
pub fn read_legacy_v1_document(json: &Json) -> Result<LegacyV1Document, StateError> {
    let root = fields(json, Some(json.root()), "root", BASE_FIELDS, &[])?;
    if !matches!(
        json.get(member(root, "version").unwrap()),
        Value::Number(1.0)
    ) {
        return Err(invalid("version", "expected 1"));
    }
    let state = read_state(json)?;
    let spans = read_spans(json, member(root, "spans").unwrap())?;
    Ok(LegacyV1Document { state, spans })
}

fn read_spans(json: &Json, node: Node) -> Result<Vec<LegacySpan>, StateError> {
    let Value::Array(items) = json.get(node) else {
        return Err(invalid("spans", "expected at least one span"));
    };
    if items.is_empty() {
        return Err(invalid("spans", "expected at least one span"));
    }
    let mut next_start = 0.0;
    items
        .iter()
        .enumerate()
        .map(|(i, &node)| {
            let at = format!("spans[{i}]");
            let span = fields(
                json,
                Some(node),
                &at,
                &[
                    "start", "end", "normal", "lateral", "roll", "target", "accel",
                ],
                &[],
            )?;
            let get = |name| member(span, name).unwrap();
            let start = tick(json, get("start"), &format!("{at}.start"))?;
            let end = tick(json, get("end"), &format!("{at}.end"))?;
            if start != next_start {
                return Err(invalid(
                    &format!("{at}.start"),
                    &format!("expected {next_start}"),
                ));
            }
            if end <= start {
                return Err(invalid(&format!("{at}.end"), "expected end after start"));
            }
            next_start = end;
            let read = |name| {
                read_keys(
                    json,
                    get(name),
                    &format!("{at}.{name}"),
                    start,
                    end,
                    name == "accel",
                )
            };
            Ok(LegacySpan {
                start,
                end,
                normal: read("normal")?,
                lateral: read("lateral")?,
                roll: read("roll")?,
                target: read("target")?,
                accel: read("accel")?,
            })
        })
        .collect()
}

fn read_keys(
    json: &Json,
    node: Node,
    at: &str,
    start: f64,
    end: f64,
    accel: bool,
) -> Result<Vec<LegacyKey>, StateError> {
    let Value::Array(items) = json.get(node) else {
        return Err(invalid(at, "expected at least one key"));
    };
    if items.is_empty() {
        return Err(invalid(at, "expected at least one key"));
    }
    let mut previous = start - 1.0;
    items
        .iter()
        .enumerate()
        .map(|(i, &node)| {
            let at = format!("{at}[{i}]");
            let key = fields(json, Some(node), &at, &["tick", "value", "ease"], &[])?;
            let get = |name| member(key, name).unwrap();
            let tick_at = format!("{at}.tick");
            let time = tick(json, get("tick"), &tick_at)?;
            if i == 0 && time != start {
                return Err(invalid(&tick_at, "first key must be at the span start"));
            }
            // An end key can shape the preceding interval but owns no input tick.
            if time <= previous || time > end {
                return Err(invalid(
                    &tick_at,
                    "keys must increase through the span end at most",
                ));
            }
            previous = time;
            let value_at = format!("{at}.value");
            let value = finite(json, get("value"), &value_at)?;
            if accel && value < 0.0 {
                return Err(invalid(&value_at, "acceleration limit must be nonnegative"));
            }
            let ease = json.get(get("ease"));
            let ease = if named(ease, "hold") {
                KeyEase::Hold
            } else if named(ease, "linear") {
                KeyEase::Linear
            } else {
                return Err(invalid(&format!("{at}.ease"), "expected hold or linear"));
            };
            Ok(LegacyKey {
                tick: time,
                value,
                ease,
            })
        })
        .collect()
}
