use crate::state::{fields, finite, invalid, member, named, object, tick};
use crate::{Json, Lane, Node, RideState, StateError, Value, read_state};

#[derive(Debug)]
pub struct SampledDocument {
    pub state: RideState,
    pub length: f64,
    /// Indexed by `Lane`; each lane retains source region order.
    pub lanes: [Vec<SampledRegion>; 4],
}

#[derive(Debug)]
pub struct SampledRegion {
    /// Authored ticks are safe integers stored as binary64 to preserve -0.
    pub start: f64,
    pub end: f64,
    pub samples: RegionSamples,
}

#[derive(Debug)]
pub enum RegionSamples {
    Free,
    Values {
        quantity: &'static str,
        values: Vec<f64>,
    },
    Driven {
        values: Vec<f64>,
        acceleration_limit: AccelerationLimit,
    },
}

#[derive(Debug)]
pub enum AccelerationLimit {
    Scalar(f64),
    PerTick(Vec<f64>),
}

fn quantities(lane: Lane) -> &'static [&'static str] {
    match lane {
        Lane::Pitch => &["normalG", "pitchRadPerSecond", "pitchRadPerMeter"],
        Lane::Yaw => &["lateralG", "yawRadPerSecond", "yawRadPerMeter"],
        Lane::Roll => &["rollRadPerSecond", "rollRadPerMeter"],
        Lane::Speed => &["speedMps", "free"],
    }
}

fn samples(json: &Json, node: Node, count: u64, at: &str) -> Result<Vec<f64>, StateError> {
    // Compare with the input array before allocating; the declared span may
    // exceed usize on wasm32 even though both bounds are safe integers.
    match json.get(node) {
        Value::Array(items) if items.len() as u64 == count => items
            .iter()
            .enumerate()
            .map(|(i, &node)| finite(json, node, &format!("{at}[{i}]")))
            .collect(),
        _ => Err(invalid(at, &format!("expected {count} components"))),
    }
}

fn read_limit(
    json: &Json,
    node: Node,
    count: u64,
    at: &str,
) -> Result<AccelerationLimit, StateError> {
    const MESSAGE: &str = "acceleration limit must be nonnegative";
    if matches!(json.get(node), Value::Array(_)) {
        // The reference checks length and every finite value before negativity.
        let limits = samples(json, node, count, at)?;
        if let Some(i) = limits.iter().position(|&n| n < 0.0) {
            return Err(invalid(&format!("{at}[{i}]"), MESSAGE));
        }
        Ok(AccelerationLimit::PerTick(limits))
    } else {
        let limit = finite(json, node, at)?;
        if limit < 0.0 {
            return Err(invalid(at, MESSAGE));
        }
        Ok(AccelerationLimit::Scalar(limit))
    }
}

fn read_lane(
    json: &Json,
    node: Node,
    lane: Lane,
    length: f64,
) -> Result<Vec<SampledRegion>, StateError> {
    let at = format!("lanes.{}", lane.name());
    let Value::Array(items) = json.get(node) else {
        return Err(invalid(&at, "expected an array"));
    };
    let mut cursor = 0.0;
    let mut regions = Vec::new();
    for (i, &item) in items.iter().enumerate() {
        let path = format!("{at}[{i}]");
        let entry = object(json, Some(item), &path)?;
        let names = quantities(lane);
        let quantity = member(entry, "quantity")
            .and_then(|node| names.iter().copied().find(|q| named(json.get(node), q)))
            .ok_or_else(|| {
                invalid(
                    &format!("{path}.quantity"),
                    &format!("expected {}", names.join(", ")),
                )
            })?;
        let required: &[_] = match quantity {
            "free" => &["start", "end", "quantity"],
            "speedMps" => &["start", "end", "quantity", "values", "accelerationLimit"],
            _ => &["start", "end", "quantity", "values"],
        };
        let entry = fields(json, Some(item), &path, required, &[])?;
        let get = |name| member(entry, name).unwrap();
        let start_at = format!("{path}.start");
        let end_at = format!("{path}.end");
        let start = tick(json, get("start"), &start_at)?;
        let end = tick(json, get("end"), &end_at)?;
        if start != cursor {
            return Err(invalid(
                &start_at,
                &format!("expected contiguous coverage starting at tick {cursor}"),
            ));
        }
        if end <= start || end > length {
            return Err(invalid(
                &end_at,
                "expected end after start and at most length",
            ));
        }
        cursor = end;
        let samples = if quantity == "free" {
            RegionSamples::Free
        } else {
            let count = (end - start) as u64;
            let values = samples(json, get("values"), count, &format!("{path}.values"))?;
            if quantity == "speedMps" {
                let acceleration_limit = read_limit(
                    json,
                    get("accelerationLimit"),
                    count,
                    &format!("{path}.accelerationLimit"),
                )?;
                RegionSamples::Driven {
                    values,
                    acceleration_limit,
                }
            } else {
                RegionSamples::Values { quantity, values }
            }
        };
        regions.push(SampledRegion {
            start,
            end,
            samples,
        });
    }
    if cursor != length {
        return Err(invalid(&at, &format!("missing coverage at tick {cursor}")));
    }
    Ok(regions)
}

/// Validate the envelope's `fields` as a v6 document. Lane compatibility and
/// solvability are not part of document validation.
pub fn read_sampled_document(json: &Json) -> Result<SampledDocument, StateError> {
    let root = fields(
        json,
        Some(json.root()),
        "root",
        &["version", "initial", "constants", "length", "lanes"],
        &[],
    )?;
    let get = |name| member(root, name).unwrap();
    if !matches!(json.get(get("version")), Value::Number(6.0)) {
        return Err(invalid("version", "expected 6"));
    }
    let state = read_state(json)?;
    let length = tick(json, get("length"), "length")?;
    if length == 0.0 {
        return Err(invalid("length", "expected a positive tick length"));
    }
    let source = fields(json, Some(get("lanes")), "lanes", &Lane::NAMES, &[])?;
    let mut lanes = [const { Vec::new() }; 4];
    for (lane, out) in Lane::ALL.into_iter().zip(&mut lanes) {
        *out = read_lane(json, member(source, lane.name()).unwrap(), lane, length)?;
    }
    Ok(SampledDocument {
        state,
        length,
        lanes,
    })
}
