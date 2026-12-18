use std::fmt::Write;

use kexedit_authoring::{
    FileRevision::Stamped, LegacyRide, SampledPrescription, SavedRide, save_lane_document,
    save_legacy_v1_document, save_legacy_v2_document, save_legacy_v3_document,
    save_legacy_v4_document, save_sampled_document,
};
use kexedit_trajectory_kernel::{
    observation::{Observation, Range, StationReader, extrema},
    policy::{Lane, Refusal},
    publication::Verdict,
};
use serde_json::{Value, json};

use super::{Failure, Read, input_error};

pub fn read(ride: &SavedRide, command: Read) -> Result<String, Failure> {
    let observe = match command {
        Read::Get => {
            return Ok(match ride {
                SavedRide::Legacy(LegacyRide::V1(doc)) => save_legacy_v1_document(doc, Stamped),
                SavedRide::Legacy(LegacyRide::V2(doc)) => save_legacy_v2_document(doc, Stamped),
                SavedRide::Legacy(LegacyRide::V3(doc)) => save_legacy_v3_document(doc, Stamped),
                SavedRide::Legacy(LegacyRide::V4(doc)) => save_legacy_v4_document(doc, Stamped),
                SavedRide::Shaped(doc) => save_lane_document(doc, Stamped),
                SavedRide::Sampled(doc) => save_sampled_document(doc, Stamped),
            });
        }
        Read::Sample(tick) => return Ok(sample(ride.sample(tick).map_err(input_error)?)),
        Read::Solve => None,
        Read::Observe { tick, offset } => Some((tick, offset.unwrap_or(0.0))),
    };
    let evaluation_error = |err| (2, format!("evaluation error: {err}"));
    let solved = ride.solve().map_err(evaluation_error)?.prefix;
    let length = solved.length;
    let t = &solved.trajectory;
    let end_tick = t.end_tick();
    let (reason, refusal) = match &t.verdict {
        Verdict::Complete => ("complete", None),
        Verdict::Stalled(refusal) => ("stalled", Some(refusal)),
        Verdict::Unsatisfiable(refusal) => ("unsatisfiable", Some(refusal)),
    };
    if let Some(error) = refusal.and_then(Refusal::evaluation_error) {
        return Err(evaluation_error(error.to_string()));
    }
    let refusal = refusal.map(|r| {
        let mut value = json!({"reason": reason, "tick": r.tick, "need": r.need, "have": r.have,
            "lane": match r.lane { Lane::Energy => "energy", Lane::Forces(_) => "forces" }});
        if let Lane::Forces(quantity) = &r.lane {
            value["quantity"] = json!(quantity.label());
        }
        value
    });
    if let Some((tick, offset)) = observe {
        let observation = StationReader::new(&t.rows, &t.verdict, t.constants.g, t.rate, offset)
            .map_err(|err| input_error(err.message()))?
            .read(tick as f64);
        return Ok(line(
            json!({"length": length, "endReason": reason, "endTick": end_tick,
            "refusal": refusal, "tick": tick, "offsetMeters": offset,
            "observation": observation.map(observation_json)}),
        ));
    }
    let endpoint = &t.rows[end_tick];
    let extremes =
        extrema(&t.rows, t.constants.g).expect("a solved prefix retains the initial row");
    let [height, speed, normal, lateral] = [
        extremes.height,
        extremes.speed,
        extremes.normal,
        extremes.lateral,
    ]
    .map(range_json);
    Ok(line(
        json!({"length": length, "endReason": reason, "endTick": end_tick,
        "endpoint": {"position": endpoint.position.map(f64::from), "rotation": endpoint.rotation.map(f64::from),
            "speed": f64::from(endpoint.speed), "distance": f64::from(endpoint.distance),
            "omega": endpoint.omega.map(f64::from), "a": f64::from(endpoint.a)},
        "refusal": refusal, "extremes": {"height": height, "speed": speed, "normal": normal, "lateral": lateral}}),
    ))
}

fn line(value: Value) -> String {
    format!("{value}\n")
}

fn range_json(range: Range) -> Value {
    json!({"min": {"value": range.min.value, "tick": range.min.tick},
           "max": {"value": range.max.value, "tick": range.max.tick}})
}

fn observation_json(o: Observation) -> Value {
    json!({"lateral": o.lateral, "normal": o.normal, "longitudinal": o.longitudinal,
        "rollRadPerSecond": o.roll_rad_per_second, "speedMps": o.speed_mps})
}

fn sample(lanes: [SampledPrescription; 4]) -> String {
    use SampledPrescription::{Angular, Driven, Free};
    let [pitch, yaw, roll, speed] = lanes.map(|lane| match lane {
        Angular { quantity, value } => json!({"quantity": quantity, "value": value}),
        Driven { target, acceleration_limit } => json!({"quantity": "speedMps", "value": target, "accelerationLimit": acceleration_limit}),
        Free => json!({"quantity": "free"}),
    });
    line(json!({"pitch": pitch, "yaw": yaw, "roll": roll, "speed": speed}))
}

// File and socket readers return the same structured data. Only the CLI renders it.
pub fn present(output: String, read: Read) -> Result<String, Failure> {
    if matches!(read, Read::Get) {
        return Ok(output);
    }
    serde_json::from_str(&output)
        .ok()
        .and_then(|value| match read {
            Read::Sample(tick) => sample_text(&value, tick),
            Read::Observe { .. } => observation_text(&value),
            Read::Solve => solve_text(&value),
            Read::Get => unreachable!(),
        })
        .ok_or_else(|| input_error("invalid inspection result"))
}

fn number(value: &Value) -> Option<String> {
    // The wire's float parser round-trips f64, including negative zero.
    let text = value.as_number()?.to_string();
    Some(match text.strip_suffix(".0") {
        Some(integer) => integer.to_owned(),
        None => text,
    })
}

fn field(out: &mut String, label: &str, unit: &str, value: &Value) -> Option<()> {
    writeln!(out, "{label} [{unit}]: {}", number(value)?).unwrap();
    Some(())
}

fn verdict(result: &Value) -> Option<String> {
    let reason = result["endReason"].as_str()?;
    let mut out = format!("Verdict: {reason}\n");
    writeln!(
        out,
        "Ticks: {} of {}",
        result["endTick"].as_u64()?,
        result["length"].as_u64()?
    )
    .unwrap();
    let refusal = result.get("refusal")?;
    if !refusal.is_null() {
        writeln!(out, "Refusal tick: {}", refusal["tick"].as_u64()?).unwrap();
        let lane = refusal["lane"].as_str()?;
        writeln!(out, "Refusal lane: {lane}").unwrap();
        let (unit, comparison) = match lane {
            "energy" => ("m/s", ""),
            "forces" => {
                let quantity = refusal["quantity"].as_str()?;
                writeln!(out, "Refusal quantity: {quantity}").unwrap();
                match quantity {
                    "speed magnitude" => ("m/s", ">= "),
                    "normal discriminant" => ("m²/s²", ">= "),
                    "lateral denominator × speed" => ("m²/s²", "> "),
                    _ => return None,
                }
            }
            _ => return None,
        };
        writeln!(
            out,
            "Need [{unit}]: {comparison}{}",
            number(&refusal["need"])?
        )
        .unwrap();
        field(&mut out, "Have", unit, &refusal["have"])?;
    }
    Some(out)
}

fn solve_text(result: &Value) -> Option<String> {
    let mut out = verdict(result)?;
    let endpoint = &result["endpoint"];
    field(&mut out, "Signed distance", "m", &endpoint["distance"])?;
    for (key, label, unit) in [
        ("height", "Height", "m"),
        ("speed", "Speed", "m/s"),
        ("normal", "Normal", "g"),
        ("lateral", "Lateral", "g"),
    ] {
        let bounds = &result["extremes"][key];
        write!(out, "{label} [{unit}]:").unwrap();
        for bound in ["min", "max"] {
            let point = &bounds[bound];
            write!(
                out,
                " {bound} {} @{}",
                number(&point["value"])?,
                point["tick"].as_u64()?
            )
            .unwrap();
        }
        out.push('\n');
    }
    for (key, label, unit) in [
        ("position", "Position", "m"),
        ("rotation", "Rotation", "xyzw"),
        ("omega", "Omega", "rad/s"),
    ] {
        write!(out, "{label} [{unit}]:").unwrap();
        for component in endpoint[key].as_array()? {
            write!(out, " {}", number(component)?).unwrap();
        }
        out.push('\n');
    }
    field(&mut out, "End speed", "m/s", &endpoint["speed"])?;
    field(&mut out, "End acceleration", "m/s²", &endpoint["a"])?;
    Some(out)
}

fn sample_text(lanes: &Value, tick: i64) -> Option<String> {
    let mut out = format!("Input step: {tick} (starts at tick {tick})\n");
    for (key, label) in [
        ("pitch", "Pitch"),
        ("yaw", "Yaw"),
        ("roll", "Roll"),
        ("speed", "Speed"),
    ] {
        let lane = &lanes[key];
        let quantity = lane["quantity"].as_str()?;
        write!(out, "{label}: {quantity}").unwrap();
        let unit = match quantity {
            "free" => {
                out.push('\n');
                continue;
            }
            "speedMps" => "m/s",
            "normalG" | "lateralG" => "g",
            "pitchRadPerSecond" | "yawRadPerSecond" | "rollRadPerSecond" => "rad/s",
            "pitchRadPerMeter" | "yawRadPerMeter" | "rollRadPerMeter" => "rad/m",
            _ => return None,
        };
        write!(out, " {} {unit}", number(&lane["value"])?).unwrap();
        if quantity == "speedMps" {
            write!(
                out,
                "; accel limit {} m/s²",
                number(&lane["accelerationLimit"])?
            )
            .unwrap();
        }
        out.push('\n');
    }
    Some(out)
}

fn observation_text(result: &Value) -> Option<String> {
    let mut out = verdict(result)?;
    let observation = result.get("observation")?;
    let availability = if observation.is_null() {
        "unavailable"
    } else {
        "realized"
    };
    writeln!(out, "Observation: {availability}").unwrap();
    writeln!(out, "Observation tick: {}", result["tick"].as_u64()?).unwrap();
    field(&mut out, "Offset", "m", &result["offsetMeters"])?;
    if !observation.is_null() {
        for (key, label, unit) in [
            ("normal", "Normal", "g"),
            ("lateral", "Lateral", "g"),
            ("longitudinal", "Longitudinal", "g"),
            ("rollRadPerSecond", "Roll rate", "rad/s"),
            ("speedMps", "Speed", "m/s"),
        ] {
            field(&mut out, label, unit, &observation[key])?;
        }
    }
    Some(out)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn force_thresholds_distinguish_inclusive_and_strict_zero() {
        for (quantity, comparator) in [
            ("normal discriminant", ">="),
            ("lateral denominator × speed", ">"),
        ] {
            let result = json!({"endReason": "unsatisfiable", "endTick": 2, "length": 4,
                "refusal": {"lane": "forces", "quantity": quantity, "tick": 2, "need": 0.0, "have": -0.0}});
            assert_eq!(
                verdict(&result).unwrap(),
                format!(
                    "Verdict: unsatisfiable\nTicks: 2 of 4\nRefusal tick: 2\nRefusal lane: forces\nRefusal quantity: {quantity}\nNeed [m²/s²]: {comparator} 0\nHave [m²/s²]: -0\n"
                )
            );
        }
    }

    #[test]
    fn finite_wire_numbers_round_trip_in_text() {
        for (value, expected) in [(-0.0, "-0"), (f64::from_bits(1), "5e-324"), (1.0, "1")] {
            let wire: Value = serde_json::from_str(&line(json!(value))).unwrap();
            let text = number(&wire).unwrap();
            assert_eq!(text, expected);
            assert_eq!(text.parse::<f64>().unwrap().to_bits(), value.to_bits());
        }
    }
}
