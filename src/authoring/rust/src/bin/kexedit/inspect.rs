use kexedit_authoring::{
    FileRevision::Stamped, LegacyRide, SampledPrescription, SavedRide, save_lane_document,
    save_legacy_v1_document, save_legacy_v2_document, save_legacy_v3_document,
    save_legacy_v4_document, save_sampled_document,
};
use kexedit_trajectory_kernel::{
    observation::{Observation, Range, StationReader, extrema},
    policy::{ForceQuantity, Lane, Refusal},
    publication::Verdict,
};
use serde_json::{Value, json};

use super::{Failure, Read, input_error};

pub fn read(ride: &SavedRide, command: Read, json: bool) -> Result<String, Failure> {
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
        Read::Sample(tick) => {
            let lanes = ride.sample(tick).map_err(input_error)?;
            return Ok(sample(lanes, tick, json));
        }
        Read::Solve => None,
        Read::Observe { tick, offset } => Some((tick, offset)),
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
    let refusal_json = || {
        refusal.map(|r| {
            let mut value = json!({"reason": reason, "tick": r.tick, "need": r.need, "have": r.have,
            "lane": match r.lane { Lane::Energy => "energy", Lane::Forces(_) => "forces" }});
            if let Lane::Forces(quantity) = &r.lane {
                value["quantity"] = json!(quantity.label());
            }
            value
        })
    };
    if let Some((tick, offset)) = observe {
        let observation = StationReader::new(&t.rows, &t.verdict, t.constants.g, t.rate, offset)
            .map_err(|err| input_error(err.message()))?
            .read(tick as f64);
        return Ok(if json {
            line(
                json!({"length": length, "endReason": reason, "endTick": end_tick,
                "refusal": refusal_json(), "tick": tick, "offsetMeters": offset,
                "observation": observation.map(observation_json)}),
            )
        } else {
            observation_text(observation, tick, offset)
        });
    }
    let endpoint = &t.rows[end_tick];
    let extremes =
        extrema(&t.rows, t.constants.g).expect("a solved prefix retains the initial row");
    let ranges = [
        extremes.height,
        extremes.speed,
        extremes.normal,
        extremes.lateral,
    ];
    Ok(if json {
        let [height, speed, normal, lateral] = ranges.map(range_json);
        line(
            json!({"length": length, "endReason": reason, "endTick": end_tick,
            "endpoint": {"position": endpoint.position.map(f64::from), "rotation": endpoint.rotation.map(f64::from),
                "speed": f64::from(endpoint.speed), "distance": f64::from(endpoint.distance),
                "omega": endpoint.omega.map(f64::from), "a": f64::from(endpoint.a)},
            "refusal": refusal_json(), "extremes": {"height": height, "speed": speed, "normal": normal, "lateral": lateral}}),
        )
    } else if let Some(r) = refusal {
        refusal_text(reason, end_tick, length, r)
    } else {
        use std::fmt::Write;
        let mut out = format!(
            "Complete · {end_tick} ticks · {:.2} s · signed distance {:.2} m\n\n                   Min      Max\n",
            end_tick as f64 / t.rate,
            endpoint.distance
        );
        for ((label, unit), bounds) in [
            ("Height", "m"),
            ("Speed", "m/s"),
            ("Normal", "g"),
            ("Lateral", "g"),
        ]
        .into_iter()
        .zip(ranges)
        {
            writeln!(
                out,
                "{label:14}{:8.2} {:8.2}  {unit}",
                zero(bounds.min.value),
                zero(bounds.max.value)
            )
            .unwrap();
        }
        out
    })
}

fn line(value: Value) -> String {
    format!("{value}\n")
}

fn range_json(range: Range) -> Value {
    json!({"min": {"value": range.min.value, "tick": range.min.tick},
           "max": {"value": range.max.value, "tick": range.max.tick}})
}

fn refusal_text(reason: &str, end_tick: usize, length: usize, r: &Refusal) -> String {
    let title = if reason == "stalled" {
        "Stalled"
    } else {
        "Unsatisfiable"
    };
    let detail = match &r.lane {
        Lane::Forces(ForceQuantity::SpeedMagnitude) => format!(
            "Forces require a speed magnitude of at least {} m/s. Got {} m/s.",
            r.need, r.have
        ),
        Lane::Forces(ForceQuantity::NormalDiscriminant) => format!(
            "The normal discriminant must be at least {}. Got {}.",
            r.need, r.have
        ),
        Lane::Forces(ForceQuantity::LateralDenominator) => format!(
            "The lateral denominator × speed must exceed {}. Got {}.",
            r.need, r.have
        ),
        Lane::Energy => format!(
            "Free motion could not continue (speed check: {} m/s).",
            r.have
        ),
    };
    format!(
        "{title} at tick {} · {end_tick} of {length} steps solved\n{detail}\n",
        r.tick
    )
}

fn zero(value: f64) -> f64 {
    if value == 0.0 { 0.0 } else { value }
}

fn sample(lanes: [SampledPrescription; 4], tick: i64, structured: bool) -> String {
    use SampledPrescription::{Angular, Driven, Free};
    if structured {
        let [pitch, yaw, roll, speed] = lanes.map(|lane| match lane {
            Angular { quantity, value } => json!({"quantity": quantity, "value": value}),
            Driven { target, acceleration_limit } => json!({"quantity": "speedMps", "value": target, "accelerationLimit": acceleration_limit}),
            Free => json!({"quantity": "free"}),
        });
        return line(json!({"pitch": pitch, "yaw": yaw, "roll": roll, "speed": speed}));
    }
    use std::fmt::Write;
    let mut out = format!("Prescribed · tick {tick} · {:.2} s\n", tick as f64 / 100.0);
    for (lane, name) in lanes.into_iter().zip(["Pitch", "Yaw", "Roll", "Speed"]) {
        match lane {
            Angular { quantity, value } => {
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
                writeln!(out, "{name:8}{label:10}{:8.4} {unit}", zero(value)).unwrap();
            }
            Driven {
                target,
                acceleration_limit,
            } => writeln!(
                out,
                "{name:8}Target {target:.4} m/s · acceleration limit {acceleration_limit:.4} m/s²"
            )
            .unwrap(),
            Free => writeln!(out, "{name:8}Free").unwrap(),
        }
    }
    out
}

fn observation_json(o: Observation) -> Value {
    json!({"lateral": o.lateral, "normal": o.normal, "longitudinal": o.longitudinal,
        "rollRadPerSecond": o.roll_rad_per_second, "speedMps": o.speed_mps})
}

fn observation_text(observation: Option<Observation>, tick: i64, offset: f64) -> String {
    use std::fmt::Write;
    let Some(o) = observation else {
        return format!("Observation unavailable at tick {tick}.\n");
    };
    let mut out = format!("Realized · tick {tick} · {:.2} s", tick as f64 / 100.0);
    if offset != 0.0 {
        write!(out, " · offset {offset:+} m").unwrap();
    }
    out.push('\n');
    for (label, value, unit) in [
        ("Normal", o.normal, "g"),
        ("Lateral", o.lateral, "g"),
        ("Longitudinal", o.longitudinal, "g"),
        ("Roll rate", o.roll_rad_per_second, "rad/s"),
        ("Speed", o.speed_mps, "m/s"),
    ] {
        writeln!(out, "{label:13}{:8.4} {unit}", zero(value)).unwrap();
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn sample_text_rounds_but_json_retains_precision_and_signed_zero() {
        use SampledPrescription::{Angular, Free};
        let value = -0.24410337973945131;
        let lanes = [
            Angular {
                quantity: "normalG",
                value,
            },
            Angular {
                quantity: "lateralG",
                value: -0.0,
            },
            Angular {
                quantity: "rollRadPerSecond",
                value: 0.0,
            },
            Free,
        ];
        assert_eq!(
            sample(lanes, 325, false),
            "Prescribed · tick 325 · 3.25 s\nPitch   Normal     -0.2441 g\nYaw     Lateral     0.0000 g\nRoll    Roll rate   0.0000 rad/s\nSpeed   Free\n"
        );
        let parsed: Value = serde_json::from_str(&sample(lanes, 325, true)).unwrap();
        assert_eq!(parsed["pitch"]["value"].as_f64(), Some(value));
        assert!(parsed["yaw"]["value"].as_f64().unwrap().is_sign_negative());
        assert_eq!(parsed["speed"], json!({"quantity": "free"}));
    }
}
