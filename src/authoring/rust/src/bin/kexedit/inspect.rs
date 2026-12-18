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
pub fn present(output: String, read: Read, json: bool) -> Result<String, Failure> {
    if json || matches!(read, Read::Get) {
        return Ok(output);
    }
    serde_json::from_str(&output)
        .ok()
        .and_then(|value| match read {
            Read::Sample(tick) => sample_text(&value, tick),
            Read::Observe { tick, .. } => observation_text(&value, tick),
            Read::Solve => solve_text(&value),
            Read::Get => unreachable!(),
        })
        .ok_or_else(|| input_error("invalid inspection result"))
}

fn solve_text(result: &Value) -> Option<String> {
    let end_tick = result["endTick"].as_u64()?;
    match result["endReason"].as_str()? {
        reason @ ("stalled" | "unsatisfiable") => {
            return refusal_text(
                reason,
                end_tick,
                result["length"].as_u64()?,
                &result["refusal"],
            );
        }
        "complete" => (),
        _ => return None,
    }
    let mut out = format!(
        "Complete · {end_tick} ticks · {:.2} s · signed distance {:.2} m\n\n                   Min      Max\n",
        end_tick as f64 / 100.0,
        result["endpoint"]["distance"].as_f64()?,
    );
    for (key, label, unit) in [
        ("height", "Height", "m"),
        ("speed", "Speed", "m/s"),
        ("normal", "Normal", "g"),
        ("lateral", "Lateral", "g"),
    ] {
        let bounds = &result["extremes"][key];
        writeln!(
            out,
            "{label:14}{:8.2} {:8.2}  {unit}",
            zero(bounds["min"]["value"].as_f64()?),
            zero(bounds["max"]["value"].as_f64()?)
        )
        .unwrap();
    }
    Some(out)
}

fn refusal_text(reason: &str, end_tick: u64, length: u64, r: &Value) -> Option<String> {
    let title = if reason == "stalled" {
        "Stalled"
    } else {
        "Unsatisfiable"
    };
    let need = r["need"].as_f64()?;
    let have = r["have"].as_f64()?;
    let detail = match r["lane"].as_str()? {
        "energy" => format!("Free motion could not continue (speed check: {have} m/s)."),
        "forces" => match r["quantity"].as_str()? {
            "speed magnitude" => {
                format!("Forces require a speed magnitude of at least {need} m/s. Got {have} m/s.")
            }
            "normal discriminant" => {
                format!("The normal discriminant must be at least {need}. Got {have}.")
            }
            "lateral denominator × speed" => {
                format!("The lateral denominator × speed must exceed {need}. Got {have}.")
            }
            _ => return None,
        },
        _ => return None,
    };
    Some(format!(
        "{title} at tick {} · {end_tick} of {length} steps solved\n{detail}\n",
        r["tick"].as_u64()?
    ))
}

fn zero(value: f64) -> f64 {
    if value == 0.0 { 0.0 } else { value }
}

fn sample_text(lanes: &Value, tick: i64) -> Option<String> {
    let mut out = format!("Prescribed · tick {tick} · {:.2} s\n", tick as f64 / 100.0);
    for (key, name) in [
        ("pitch", "Pitch"),
        ("yaw", "Yaw"),
        ("roll", "Roll"),
        ("speed", "Speed"),
    ] {
        let lane = &lanes[key];
        match lane["quantity"].as_str()? {
            "free" => writeln!(out, "{name:8}Free").unwrap(),
            "speedMps" => writeln!(
                out,
                "{name:8}Target {:.4} m/s · acceleration limit {:.4} m/s²",
                lane["value"].as_f64()?,
                lane["accelerationLimit"].as_f64()?
            )
            .unwrap(),
            quantity => {
                let (label, unit) = match quantity {
                    "normalG" => ("Normal", "g"),
                    "lateralG" => ("Lateral", "g"),
                    "pitchRadPerSecond" => ("Pitch rate", "rad/s"),
                    "yawRadPerSecond" => ("Yaw rate", "rad/s"),
                    "rollRadPerSecond" => ("Roll rate", "rad/s"),
                    "pitchRadPerMeter" => ("Pitch", "rad/m"),
                    "yawRadPerMeter" => ("Yaw", "rad/m"),
                    "rollRadPerMeter" => ("Roll", "rad/m"),
                    _ => (quantity, ""),
                };
                writeln!(
                    out,
                    "{name:8}{label:10}{:8.4} {unit}",
                    zero(lane["value"].as_f64()?)
                )
                .unwrap();
            }
        }
    }
    Some(out)
}

fn observation_text(result: &Value, tick: i64) -> Option<String> {
    let o = result.get("observation")?;
    if o.is_null() {
        return Some(format!("Observation unavailable at tick {tick}.\n"));
    }
    let offset = result["offsetMeters"].as_f64()?;
    let mut out = format!("Realized · tick {tick} · {:.2} s", tick as f64 / 100.0);
    if offset != 0.0 {
        write!(out, " · offset {offset:+} m").unwrap();
    }
    out.push('\n');
    for (label, key, unit) in [
        ("Normal", "normal", "g"),
        ("Lateral", "lateral", "g"),
        ("Longitudinal", "longitudinal", "g"),
        ("Roll rate", "rollRadPerSecond", "rad/s"),
        ("Speed", "speedMps", "m/s"),
    ] {
        writeln!(out, "{label:13}{:8.4} {unit}", zero(o[key].as_f64()?)).unwrap();
    }
    Some(out)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn sample_text_rounds_but_json_retains_precision_and_signed_zero() {
        use SampledPrescription::{Angular, Free};
        let value = -0.24410337973945131;
        let output = sample([
            Angular {
                quantity: "normalG",
                value,
            },
            Angular {
                quantity: "lateralG",
                value: -0.0,
            },
            Free,
            Free,
        ]);
        assert_eq!(
            present(output.clone(), Read::Sample(325), false).unwrap(),
            "Prescribed · tick 325 · 3.25 s\nPitch   Normal     -0.2441 g\nYaw     Lateral     0.0000 g\nRoll    Free\nSpeed   Free\n"
        );
        let parsed: Value = serde_json::from_str(&output).unwrap();
        assert_eq!(parsed["pitch"]["value"].as_f64(), Some(value));
        assert!(parsed["yaw"]["value"].as_f64().unwrap().is_sign_negative());
        assert_eq!(parsed["speed"], json!({"quantity": "free"}));
    }
}
