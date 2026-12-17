use crate::{Json, Node, Value};

#[derive(Debug)]
pub struct RideState {
    pub initial: InitialState,
    pub constants: RideConstants,
}

#[derive(Debug)]
pub struct InitialState {
    pub position: [f64; 3],
    pub rotation: [f64; 4],
    pub speed: f64,
}

#[derive(Debug)]
pub struct RideConstants {
    pub g: f64,
    pub heart_to_com: f64,
    pub mass: f64,
    pub friction: f64,
    pub drag: f64,
    pub heart_to_rail: Option<f64>,
}

#[derive(Debug, PartialEq, Eq)]
pub struct StateError {
    diagnostic: Vec<u16>,
}

impl StateError {
    /// The reference diagnostic, including any lone surrogates in member names.
    pub fn diagnostic(&self) -> &[u16] {
        &self.diagnostic
    }
}

pub(crate) fn invalid(field: &str, message: &str) -> StateError {
    diagnostic(field, None, message)
}

fn diagnostic(field: &str, member: Option<&[u16]>, message: &str) -> StateError {
    StateError {
        diagnostic: "ride document "
            .encode_utf16()
            .chain(field.encode_utf16())
            .chain(
                member
                    .into_iter()
                    .flat_map(|key| std::iter::once(u16::from(b'.')).chain(key.iter().copied())),
            )
            .chain(": ".encode_utf16())
            .chain(message.encode_utf16())
            .collect(),
    }
}

pub(crate) type Record = [(Vec<u16>, Node)];

pub(crate) fn object<'a>(
    json: &'a Json,
    node: Option<Node>,
    at: &str,
) -> Result<&'a Record, StateError> {
    match node.map(|node| json.get(node)) {
        Some(Value::Object(entries)) => Ok(entries),
        _ => Err(invalid(at, "expected an object")),
    }
}

pub(crate) fn member(record: &Record, name: &str) -> Option<Node> {
    record
        .iter()
        .find(|(key, _)| key.iter().copied().eq(name.encode_utf16()))
        .map(|(_, node)| *node)
}

fn array_index(key: &[u16]) -> Option<u32> {
    // Object.keys lists canonical array indices first, excluding 2^32 - 1.
    if key.is_empty() || (key.len() > 1 && key[0] == u16::from(b'0')) {
        return None;
    }
    let index = key.iter().try_fold(0_u32, |index, &unit| {
        let digit = unit.checked_sub(u16::from(b'0')).filter(|&d| d < 10)?;
        index.checked_mul(10)?.checked_add(u32::from(digit))
    })?;
    (index != u32::MAX).then_some(index)
}

pub(crate) fn fields<'a>(
    json: &'a Json,
    node: Option<Node>,
    at: &str,
    required: &[&str],
    optional: &[&str],
) -> Result<&'a Record, StateError> {
    let record = object(json, node, at)?;
    if let Some((key, _)) = record
        .iter()
        .filter(|(key, _)| {
            !required
                .iter()
                .chain(optional)
                .any(|name| key.iter().copied().eq(name.encode_utf16()))
        })
        .min_by_key(|(key, _)| array_index(key).unwrap_or(u32::MAX))
    {
        return Err(diagnostic(at, Some(key), "unknown member"));
    }
    for &name in required {
        if member(record, name).is_none() {
            return Err(invalid(&format!("{at}.{name}"), "missing member"));
        }
    }
    Ok(record)
}

pub(crate) fn finite(json: &Json, node: Node, at: &str) -> Result<f64, StateError> {
    match json.get(node) {
        Value::Number(n) if n.is_finite() => Ok(*n),
        _ => Err(invalid(at, "expected a finite number")),
    }
}

pub(crate) fn named(value: &Value, name: &str) -> bool {
    matches!(value, Value::String(units) if units.iter().copied().eq(name.encode_utf16()))
}

pub(crate) fn tick(json: &Json, node: Node, at: &str) -> Result<f64, StateError> {
    let n = finite(json, node, at)?;
    if !(0.0..=9_007_199_254_740_991.0).contains(&n) || n.fract() != 0.0 {
        return Err(invalid(at, "expected a nonnegative safe integer tick"));
    }
    Ok(n)
}

pub(crate) fn tuple<const N: usize>(
    json: &Json,
    node: Node,
    at: &str,
) -> Result<[f64; N], StateError> {
    let Value::Array(items) = json.get(node) else {
        return Err(invalid(at, &format!("expected {N} components")));
    };
    if items.len() != N {
        return Err(invalid(at, &format!("expected {N} components")));
    }
    let mut values = [0.0; N];
    for (i, &node) in items.iter().enumerate() {
        values[i] = finite(json, node, &format!("{at}[{i}]"))?;
    }
    Ok(values)
}

fn unit(rotation: [f64; 4]) -> bool {
    // Match the captured Bun/JavaScriptCore four-argument Math.hypot at
    // the tolerance boundary: scale as the running maximum changes, with FMA.
    let (mut max, mut sum) = (0.0_f64, 0.0_f64);
    for component in rotation.map(f64::abs) {
        if component > max {
            let scaled = max / component;
            sum = sum.mul_add(scaled * scaled, 1.0);
            max = component;
        } else if max != 0.0 {
            let scaled = component / max;
            sum = scaled.mul_add(scaled, sum);
        }
    }
    (sum.sqrt() * max - 1.0).abs() <= 1e-4
}

/// Validate only the common initial state and constants of a decoded ride.
/// Pass the envelope's `fields`; schema-specific root checks belong to the caller.
pub fn read_state(json: &Json) -> Result<RideState, StateError> {
    let root = object(json, Some(json.root()), "root")?;
    let init = fields(
        json,
        member(root, "initial"),
        "initial",
        &["position", "rotation", "speed"],
        &[],
    )?;
    let position = tuple(json, member(init, "position").unwrap(), "initial.position")?;
    let rotation = tuple(json, member(init, "rotation").unwrap(), "initial.rotation")?;
    if !unit(rotation) {
        return Err(invalid("initial.rotation", "expected a unit quaternion"));
    }
    let speed = finite(json, member(init, "speed").unwrap(), "initial.speed")?;
    if !position.iter().all(|&n| (n as f32).is_finite()) {
        return Err(invalid(
            "initial.position",
            "expected finite Float32 components",
        ));
    }
    if !(speed as f32).is_finite() {
        return Err(invalid("initial.speed", "expected a finite Float32 value"));
    }
    if !unit(rotation.map(|n| f64::from(n as f32))) {
        return Err(invalid(
            "initial.rotation",
            "expected a unit quaternion after Float32 packing",
        ));
    }

    let constants = fields(
        json,
        member(root, "constants"),
        "constants",
        &["g", "heartToCom", "mass", "friction", "drag"],
        &["heartToRail"],
    )?;
    let read = |name, path| finite(json, member(constants, name).unwrap(), path);
    let constants = RideConstants {
        g: read("g", "constants.g")?,
        heart_to_com: read("heartToCom", "constants.heartToCom")?,
        mass: read("mass", "constants.mass")?,
        friction: read("friction", "constants.friction")?,
        drag: read("drag", "constants.drag")?,
        heart_to_rail: member(constants, "heartToRail")
            .map(|node| finite(json, node, "constants.heartToRail"))
            .transpose()?,
    };
    for (at, value) in [
        ("constants.g", constants.g),
        ("constants.mass", constants.mass),
    ] {
        if value <= 0.0 {
            return Err(invalid(at, "expected a positive number"));
        }
    }
    for (at, value) in [
        ("constants.friction", constants.friction),
        ("constants.drag", constants.drag),
    ] {
        if value < 0.0 {
            return Err(invalid(at, "expected a nonnegative number"));
        }
    }
    Ok(RideState {
        initial: InitialState {
            position,
            rotation,
            speed,
        },
        constants,
    })
}
