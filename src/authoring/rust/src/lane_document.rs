use crate::state::{fields, finite, invalid, member, object, tuple};
use crate::{Json, Node, RideState, StateError, Value, read_state};

#[derive(Debug)]
pub struct LaneDocument {
    pub state: RideState,
    /// Authored ticks are safe integers; keep binary64 to preserve signed zero.
    pub length: f64,
    /// Indexed by `Lane` in canonical order.
    pub initial_lanes: [Option<LaneSeed>; 4],
    pub transitions: Vec<Transition>,
    pub energy: Energy,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord)]
pub enum Lane {
    Pitch,
    Yaw,
    Roll,
    Speed,
}

impl Lane {
    pub const ALL: [Self; 4] = [Self::Pitch, Self::Yaw, Self::Roll, Self::Speed];
    const NAMES: [&str; 4] = ["pitch", "yaw", "roll", "speed"];

    pub fn name(self) -> &'static str {
        Self::NAMES[self as usize]
    }

    fn quantities(self) -> &'static [&'static str] {
        match self {
            Self::Pitch => &["normalG", "pitchRadPerSecond", "pitchRad"],
            Self::Yaw => &["lateralG", "yawRadPerSecond", "yawRad"],
            Self::Roll => &["rollRadPerSecond", "rollRad"],
            Self::Speed => &["accelerationMps2", "speedMps"],
        }
    }
}

#[derive(Debug)]
pub struct LaneSeed {
    pub quantity: &'static str,
    pub value: f64,
}

#[derive(Debug)]
pub struct Transition {
    pub lane: Lane,
    pub quantity: &'static str,
    pub start: f64,
    pub end: f64,
    pub to: f64,
    pub shape: Shape,
}

#[derive(Debug)]
pub enum Shape {
    Preset(&'static str),
    Bezier([f64; 2]),
}

#[derive(Debug)]
pub enum Energy {
    Free,
    Driven { target: f64, accel: f64 },
}

fn named(value: &Value, name: &str) -> bool {
    matches!(value, Value::String(units) if units.iter().copied().eq(name.encode_utf16()))
}

fn tick(json: &Json, node: Node, at: &str) -> Result<f64, StateError> {
    let n = finite(json, node, at)?;
    if !(0.0..=9_007_199_254_740_991.0).contains(&n) || n.fract() != 0.0 {
        return Err(invalid(at, "expected a nonnegative safe integer tick"));
    }
    Ok(n)
}

fn quantity(json: &Json, node: Node, lane: Lane, at: &str) -> Result<&'static str, StateError> {
    lane.quantities()
        .iter()
        .copied()
        .find(|name| named(json.get(node), name))
        .ok_or_else(|| invalid(at, &format!("expected {}", lane.quantities().join(", "))))
}

fn read_shape(json: &Json, node: Node, at: &str) -> Result<Shape, StateError> {
    const PRESETS: [&str; 6] = [
        "linear",
        "smoothstep",
        "sineInOut",
        "quadIn",
        "quadOut",
        "smootherstep",
    ];
    let entry = fields(json, Some(node), at, &["id", "params"], &[])?;
    let id = json.get(member(entry, "id").unwrap());
    let params = member(entry, "params").unwrap();
    if named(id, "bezier") {
        return Ok(Shape::Bezier(tuple(json, params, &format!("{at}.params"))?));
    }
    let name = PRESETS
        .into_iter()
        .find(|name| named(id, name))
        .ok_or_else(|| invalid(&format!("{at}.id"), "expected a built-in shape"))?;
    if !matches!(json.get(params), Value::Null) {
        return Err(invalid(
            &format!("{at}.params"),
            &format!("expected null for {name}"),
        ));
    }
    Ok(Shape::Preset(name))
}

fn read_transition(
    json: &Json,
    node: Node,
    i: usize,
    length: f64,
    seeds: &[Option<LaneSeed>; 4],
) -> Result<Transition, StateError> {
    let at = format!("transitions[{i}]");
    let entry = fields(
        json,
        Some(node),
        &at,
        &["lane", "quantity", "start", "end", "to", "shape"],
        &[],
    )?;
    let get = |name| member(entry, name).unwrap();
    let lane = Lane::ALL
        .into_iter()
        .find(|lane| named(json.get(get("lane")), lane.name()))
        .ok_or_else(|| invalid(&format!("{at}.lane"), "expected pitch, yaw, roll, speed"))?;
    let q_at = format!("{at}.quantity");
    let quantity = quantity(json, get("quantity"), lane, &q_at)?;
    let seed = seeds[lane as usize].as_ref().ok_or_else(|| {
        invalid(
            &format!("{at}.lane"),
            &format!("missing initial value for {}", lane.name()),
        )
    })?;
    if quantity != seed.quantity {
        return Err(invalid(
            &q_at,
            &format!("unsupported handoff from {} to {quantity}", seed.quantity),
        ));
    }
    let start = tick(json, get("start"), &format!("{at}.start"))?;
    let end_at = format!("{at}.end");
    let end = tick(json, get("end"), &end_at)?;
    if end <= start || end > length {
        return Err(invalid(
            &end_at,
            "expected end after start and at most length",
        ));
    }
    let to = finite(json, get("to"), &format!("{at}.to"))?;
    let shape = read_shape(json, get("shape"), &format!("{at}.shape"))?;
    Ok(Transition {
        lane,
        quantity,
        start,
        end,
        to,
        shape,
    })
}

fn read_energy(json: &Json, node: Node) -> Result<Energy, StateError> {
    let record = object(json, Some(node), "energy")?;
    let kind = member(record, "kind").map(|node| json.get(node));
    if kind.is_some_and(|kind| named(kind, "free")) {
        fields(json, Some(node), "energy", &["kind"], &[])?;
        Ok(Energy::Free)
    } else if kind.is_some_and(|kind| named(kind, "driven")) {
        let energy = fields(
            json,
            Some(node),
            "energy",
            &["kind", "target", "accel"],
            &[],
        )?;
        let target = finite(json, member(energy, "target").unwrap(), "energy.target")?;
        let accel = finite(json, member(energy, "accel").unwrap(), "energy.accel")?;
        if accel < 0.0 {
            return Err(invalid(
                "energy.accel",
                "acceleration limit must be nonnegative",
            ));
        }
        Ok(Energy::Driven { target, accel })
    } else {
        Err(invalid("energy.kind", "expected driven or free"))
    }
}

/// Validate the envelope's `fields` as an editable v5 document, without
/// resolving motion prescriptions or requiring that the ride be solvable.
pub fn read_lane_document(json: &Json) -> Result<LaneDocument, StateError> {
    let root = fields(
        json,
        Some(json.root()),
        "root",
        &[
            "version",
            "initial",
            "constants",
            "length",
            "initialLanes",
            "transitions",
            "energy",
        ],
        &[],
    )?;
    let get = |name| member(root, name).unwrap();
    if !matches!(json.get(get("version")), Value::Number(5.0)) {
        return Err(invalid("version", "expected 5"));
    }
    let state = read_state(json)?;
    let length = tick(json, get("length"), "length")?;
    if length == 0.0 {
        return Err(invalid("length", "expected a positive tick length"));
    }
    let seeds = fields(
        json,
        Some(get("initialLanes")),
        "initialLanes",
        &[],
        &Lane::NAMES,
    )?;
    let mut initial_lanes = [const { None }; 4];
    for lane in Lane::ALL {
        if let Some(node) = member(seeds, lane.name()) {
            let at = format!("initialLanes.{}", lane.name());
            let seed = fields(json, Some(node), &at, &["quantity", "value"], &[])?;
            let quantity = quantity(
                json,
                member(seed, "quantity").unwrap(),
                lane,
                &format!("{at}.quantity"),
            )?;
            let value = finite(json, member(seed, "value").unwrap(), &format!("{at}.value"))?;
            initial_lanes[lane as usize] = Some(LaneSeed { quantity, value });
        }
    }
    let Value::Array(items) = json.get(get("transitions")) else {
        return Err(invalid("transitions", "expected an array"));
    };
    let mut ordered = items
        .iter()
        .enumerate()
        .map(|(i, &node)| {
            read_transition(json, node, i, length, &initial_lanes).map(|transition| (i, transition))
        })
        .collect::<Result<Vec<_>, _>>()?;
    // Validate every entry in input order first. Stable sorting preserves ties,
    // including -0 and +0, and the authored index survives for overlap errors.
    ordered.sort_by(|(_, a), (_, b)| {
        a.start
            .partial_cmp(&b.start)
            .unwrap()
            .then(a.lane.cmp(&b.lane))
    });
    let mut ends = [0.0; 4];
    for (i, entry) in &ordered {
        let end = &mut ends[entry.lane as usize];
        if entry.start < *end {
            return Err(invalid(
                &format!("transitions[{i}].start"),
                "overlapping transitions in the same lane",
            ));
        }
        *end = entry.end;
    }
    let energy = read_energy(json, get("energy"))?;
    Ok(LaneDocument {
        state,
        length,
        initial_lanes,
        transitions: ordered.into_iter().map(|(_, entry)| entry).collect(),
        energy,
    })
}
