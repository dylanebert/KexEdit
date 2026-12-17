use crate::lane_document::read_energy;
use crate::state::{Record, fields, finite, invalid, member, named, tick};
use crate::{Energy, Json, Node, RideState, StateError, Value, read_state};

#[derive(Debug)]
pub struct LegacyV1Document {
    pub state: RideState,
    pub spans: Vec<LegacySpan>,
}

#[derive(Debug)]
pub struct LegacyV2Document {
    pub state: RideState,
    pub spans: Vec<LegacySpan>,
    pub target_transitions: Vec<LegacyTargetTransition>,
    pub roll_transitions: Option<Vec<LegacyRollTransition>>,
}

#[derive(Debug)]
pub struct LegacyTargetTransition {
    pub start: f64,
    pub end: f64,
    pub destination: f64,
    pub shape: Option<TargetShape>,
    pub bias: Option<f64>,
    pub seed: Option<[f64; 5]>,
    pub keys: Option<Vec<LegacyTargetKey>>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum TargetShape {
    Linear,
    Cubic,
    Custom,
}

#[derive(Debug)]
pub struct LegacyTargetKey {
    pub offset: f64,
    pub value: f64,
}

/// Roll transitions are always explicitly cubic in v2.
#[derive(Debug)]
pub struct LegacyRollTransition {
    pub start: f64,
    pub end: f64,
    pub destination: f64,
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

#[derive(Debug)]
pub struct LegacyV3Document {
    pub state: RideState,
    pub span: BodyRateSpan,
    pub energy: Energy,
}

#[derive(Debug)]
pub struct BodyRateSpan {
    pub start: f64,
    pub end: f64,
    pub pitch_rad_per_second: f64,
    pub yaw_rad_per_second: f64,
    pub roll_rad_per_second: f64,
}

#[derive(Debug)]
pub struct LegacyV4Document {
    pub state: RideState,
    pub spans: Vec<HandoffSpan>,
    pub energy: Energy,
}

#[derive(Debug)]
pub struct HandoffSpan {
    pub start: f64,
    pub end: f64,
    pub parameters: HandoffParameters,
}

#[derive(Debug)]
pub enum HandoffParameters {
    Forces {
        normal_g: f64,
        lateral_g: f64,
        roll_rad_per_second: f64,
    },
    Geometry {
        pitch_rad_per_meter: f64,
        yaw_rad_per_meter: f64,
        roll_rad_per_meter: f64,
    },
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

/// Validate the v2 schema of a decoded envelope without evaluating motion.
pub fn read_legacy_v2_document(json: &Json) -> Result<LegacyV2Document, StateError> {
    let root = fields(
        json,
        Some(json.root()),
        "root",
        &[
            "version",
            "initial",
            "constants",
            "spans",
            "targetTransitions",
        ],
        &["rollTransitions"],
    )?;
    if !matches!(
        json.get(member(root, "version").unwrap()),
        Value::Number(2.0)
    ) {
        return Err(invalid("version", "expected 2"));
    }
    let state = read_state(json)?;
    let spans = read_spans(json, member(root, "spans").unwrap())?;
    let target_transitions = read_transitions(
        json,
        member(root, "targetTransitions").unwrap(),
        &spans,
        "target",
        read_target_transition,
        |entry| (entry.start, entry.end),
        |span| &span.target,
    )?;
    let roll_transitions = member(root, "rollTransitions")
        .map(|node| {
            read_transitions(
                json,
                node,
                &spans,
                "roll",
                read_roll_transition,
                |entry| (entry.start, entry.end),
                |span| &span.roll,
            )
        })
        .transpose()?;
    Ok(LegacyV2Document {
        state,
        spans,
        target_transitions,
        roll_transitions,
    })
}

const SPAN_FIELDS: &[&str] = &["definition", "start", "end", "parameters"];

/// Validate the v3 schema of a decoded envelope without evaluating motion.
pub fn read_legacy_v3_document(json: &Json) -> Result<LegacyV3Document, StateError> {
    let root = fields(
        json,
        Some(json.root()),
        "root",
        &["version", "initial", "constants", "span", "energy"],
        &[],
    )?;
    if !matches!(
        json.get(member(root, "version").unwrap()),
        Value::Number(3.0)
    ) {
        return Err(invalid("version", "expected 3"));
    }
    let state = read_state(json)?;
    let span = fields(json, member(root, "span"), "span", SPAN_FIELDS, &[])?;
    if !named(json.get(member(span, "definition").unwrap()), "body-rates") {
        return Err(invalid("span.definition", "expected body-rates"));
    }
    // This schema tests equality with zero, not tick validity, and retains -0.
    let Value::Number(start @ 0.0) = *json.get(member(span, "start").unwrap()) else {
        return Err(invalid("span.start", "expected tick 0"));
    };
    let end = tick(json, member(span, "end").unwrap(), "span.end")?;
    if end == 0.0 {
        return Err(invalid("span.end", "expected end after start"));
    }
    let [
        pitch_rad_per_second,
        yaw_rad_per_second,
        roll_rad_per_second,
    ] = read_parameters(
        json,
        span,
        "span",
        ["pitchRadPerSecond", "yawRadPerSecond", "rollRadPerSecond"],
    )?;
    let energy = read_energy(json, member(root, "energy").unwrap())?;
    Ok(LegacyV3Document {
        state,
        span: BodyRateSpan {
            start,
            end,
            pitch_rad_per_second,
            yaw_rad_per_second,
            roll_rad_per_second,
        },
        energy,
    })
}

/// Validate the v4 schema of a decoded envelope without evaluating handoffs.
pub fn read_legacy_v4_document(json: &Json) -> Result<LegacyV4Document, StateError> {
    let root = fields(
        json,
        Some(json.root()),
        "root",
        &["version", "initial", "constants", "spans", "energy"],
        &[],
    )?;
    if !matches!(
        json.get(member(root, "version").unwrap()),
        Value::Number(4.0)
    ) {
        return Err(invalid("version", "expected 4"));
    }
    let state = read_state(json)?;
    let Value::Array(items) = json.get(member(root, "spans").unwrap()) else {
        return Err(invalid("spans", "expected at least one span"));
    };
    if items.is_empty() {
        return Err(invalid("spans", "expected at least one span"));
    }
    let mut spans = Vec::with_capacity(items.len());
    let mut next_start = 0.0;
    for (i, &item) in items.iter().enumerate() {
        let at = format!("spans[{i}]");
        let span = fields(json, Some(item), &at, SPAN_FIELDS, &[])?;
        let start = tick(json, member(span, "start").unwrap(), &format!("{at}.start"))?;
        let end = tick(json, member(span, "end").unwrap(), &format!("{at}.end"))?;
        if start != next_start {
            return Err(invalid(
                &format!("{at}.start"),
                &format!("expected {next_start}"),
            ));
        }
        if end <= start {
            return Err(invalid(&format!("{at}.end"), "expected end after start"));
        }
        let definition = json.get(member(span, "definition").unwrap());
        let parameters = if named(definition, "forces") {
            let [normal_g, lateral_g, roll_rad_per_second] =
                read_parameters(json, span, &at, ["normalG", "lateralG", "rollRadPerSecond"])?;
            HandoffParameters::Forces {
                normal_g,
                lateral_g,
                roll_rad_per_second,
            }
        } else if named(definition, "geometry") {
            let [pitch_rad_per_meter, yaw_rad_per_meter, roll_rad_per_meter] = read_parameters(
                json,
                span,
                &at,
                ["pitchRadPerMeter", "yawRadPerMeter", "rollRadPerMeter"],
            )?;
            HandoffParameters::Geometry {
                pitch_rad_per_meter,
                yaw_rad_per_meter,
                roll_rad_per_meter,
            }
        } else {
            return Err(invalid(
                &format!("{at}.definition"),
                "expected forces or geometry",
            ));
        };
        spans.push(HandoffSpan {
            start,
            end,
            parameters,
        });
        next_start = end;
    }
    let energy = read_energy(json, member(root, "energy").unwrap())?;
    Ok(LegacyV4Document {
        state,
        spans,
        energy,
    })
}

fn read_parameters(
    json: &Json,
    span: &Record,
    at: &str,
    names: [&str; 3],
) -> Result<[f64; 3], StateError> {
    let path = format!("{at}.parameters");
    let record = fields(json, member(span, "parameters"), &path, &names, &[])?;
    let mut values = [0.0; 3];
    for (slot, name) in values.iter_mut().zip(names) {
        *slot = finite(
            json,
            member(record, name).unwrap(),
            &format!("{path}.{name}"),
        )?;
    }
    Ok(values)
}

fn read_transitions<T>(
    json: &Json,
    node: Node,
    spans: &[LegacySpan],
    property: &str,
    read: fn(&Json, Node, &str) -> Result<T, StateError>,
    bounds: fn(&T) -> (f64, f64),
    keys: fn(&LegacySpan) -> &[LegacyKey],
) -> Result<Vec<T>, StateError> {
    let field = format!("{property}Transitions");
    let Value::Array(items) = json.get(node) else {
        return Err(invalid(&field, "expected an array"));
    };
    let mut previous_end = -1.0;
    items
        .iter()
        .enumerate()
        .map(|(i, &node)| {
            let at = format!("{field}[{i}]");
            let entry = read(json, node, &at)?;
            let (start, end) = bounds(&entry);
            let span = spans
                .iter()
                .find(|span| span.start < start && end < span.end)
                .ok_or_else(|| invalid(&at, "start and end must be inside one span"))?;
            if start <= previous_end {
                return Err(invalid(
                    &at,
                    "transitions must be ordered and cannot share ticks",
                ));
            }
            let keys = keys(span);
            let next = keys.partition_point(|key| key.tick < start);
            if let Some(key) = keys.get(next) {
                if key.tick <= end {
                    return Err(invalid(&at, &format!("conflicts with a {property} key")));
                }
                // The first key is at the span start, strictly before this transition.
                if keys[next - 1].ease == KeyEase::Linear {
                    return Err(invalid(
                        &at,
                        &format!("conflicts with {property} interpolation"),
                    ));
                }
            }
            previous_end = end;
            Ok(entry)
        })
        .collect()
}

fn transition_bounds(json: &Json, entry: &Record, at: &str) -> Result<(f64, f64), StateError> {
    let start = tick(
        json,
        member(entry, "start").unwrap(),
        &format!("{at}.start"),
    )?;
    let end = tick(json, member(entry, "end").unwrap(), &format!("{at}.end"))?;
    if end <= start {
        return Err(invalid(at, "expected end after start"));
    }
    Ok((start, end))
}

fn read_roll_transition(
    json: &Json,
    node: Node,
    at: &str,
) -> Result<LegacyRollTransition, StateError> {
    let entry = fields(
        json,
        Some(node),
        at,
        &["start", "end", "destination", "shape"],
        &[],
    )?;
    let (start, end) = transition_bounds(json, entry, at)?;
    if !named(json.get(member(entry, "shape").unwrap()), "cubic") {
        return Err(invalid(&format!("{at}.shape"), "expected cubic"));
    }
    let destination = finite(
        json,
        member(entry, "destination").unwrap(),
        &format!("{at}.destination"),
    )?;
    Ok(LegacyRollTransition {
        start,
        end,
        destination,
    })
}

fn read_target_transition(
    json: &Json,
    node: Node,
    at: &str,
) -> Result<LegacyTargetTransition, StateError> {
    let entry = fields(
        json,
        Some(node),
        at,
        &["start", "end", "destination"],
        &["shape", "bias", "seed", "keys"],
    )?;
    let shape = member(entry, "shape")
        .map(|node| {
            let value = json.get(node);
            if named(value, "linear") {
                Ok(TargetShape::Linear)
            } else if named(value, "cubic") {
                Ok(TargetShape::Cubic)
            } else if named(value, "custom") {
                Ok(TargetShape::Custom)
            } else {
                Err(invalid(
                    &format!("{at}.shape"),
                    "expected linear, cubic or custom",
                ))
            }
        })
        .transpose()?;
    let seed_node = member(entry, "seed");
    let seed = if shape == Some(TargetShape::Custom) {
        Some(
            seed_node
                .and_then(|node| read_seed(json, node))
                .ok_or_else(|| {
                    invalid(
                        &format!("{at}.seed"),
                        "expected [0, a, b, c, 1] with controls in [0, 1]",
                    )
                })?,
        )
    } else if seed_node.is_some() {
        return Err(invalid(&format!("{at}.seed"), "requires custom shape"));
    } else {
        None
    };
    let bias = member(entry, "bias")
        .map(|node| {
            let path = format!("{at}.bias");
            if shape != Some(TargetShape::Cubic) {
                return Err(invalid(&path, "requires explicit cubic shape"));
            }
            match json.get(node) {
                Value::Number(n) if (-1.0..=1.0).contains(n) => Ok(*n),
                _ => Err(invalid(&path, "expected a finite number in [-1, 1]")),
            }
        })
        .transpose()?;
    let (start, end) = transition_bounds(json, entry, at)?;
    let keys = member(entry, "keys")
        .map(|node| {
            if shape == Some(TargetShape::Custom)
                && let Some(keys) = read_pins(json, node, end - start)
            {
                return Ok(keys);
            }
            Err(invalid(
                &format!("{at}.keys"),
                "expected custom shape with ordered interior integer offsets and finite values",
            ))
        })
        .transpose()?;
    let destination = finite(
        json,
        member(entry, "destination").unwrap(),
        &format!("{at}.destination"),
    )?;
    Ok(LegacyTargetTransition {
        start,
        end,
        destination,
        shape,
        bias,
        seed,
        keys,
    })
}

fn read_seed(json: &Json, node: Node) -> Option<[f64; 5]> {
    let controls = crate::state::tuple::<5>(json, node, "").ok()?;
    (controls[0] == 0.0
        && controls[4] == 1.0
        && controls[1..4].iter().all(|n| (0.0..=1.0).contains(n)))
    .then_some(controls)
}

fn read_pins(json: &Json, node: Node, duration: f64) -> Option<Vec<LegacyTargetKey>> {
    let Value::Array(items) = json.get(node) else {
        return None;
    };
    if items.is_empty() {
        return None;
    }
    let mut previous = 0.0;
    items
        .iter()
        .map(|&node| {
            let key = fields(json, Some(node), "", &["offset", "value"], &[]).ok()?;
            let offset = tick(json, member(key, "offset")?, "").ok()?;
            if offset <= previous || offset >= duration {
                return None;
            }
            previous = offset;
            let value = finite(json, member(key, "value")?, "").ok()?;
            Some(LegacyTargetKey { offset, value })
        })
        .collect()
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
