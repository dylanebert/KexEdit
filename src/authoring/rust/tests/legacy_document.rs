use kexedit_authoring::{
    Energy, HandoffParameters, KeyEase, LegacyKey, LegacySpan, LegacyV2Document, LegacyV3Document,
    LegacyV4Document, MotionVersion, RideState, TargetShape, read_legacy_v1_document,
    read_legacy_v2_document, read_legacy_v3_document, read_legacy_v4_document, read_ride_envelope,
};
use serde_json::{Value, json};

const CASES: &str = include_str!("../../../../oracle/rust-core/legacy-v1-cases.jsonl");
const REFERENCE: &str = include_str!("../../../../oracle/rust-core/legacy-v1-reference.jsonl");

fn bits(n: f64) -> String {
    format!("{:016x}", n.to_bits())
}

fn encode_state(version: f64, state: &RideState) -> Value {
    let i = &state.initial;
    let c = &state.constants;
    let mut constants = json!({
        "g": bits(c.g), "heartToCom": bits(c.heart_to_com), "mass": bits(c.mass),
        "friction": bits(c.friction), "drag": bits(c.drag),
    });
    if let Some(offset) = c.heart_to_rail {
        constants["heartToRail"] = json!(bits(offset));
    }
    json!({
        "version": bits(version), "initial": { "position": i.position.map(bits),
        "rotation": i.rotation.map(bits), "speed": bits(i.speed) }, "constants": constants,
    })
}

fn encode_base(version: f64, state: &RideState, spans: &[LegacySpan]) -> Value {
    let keys = |keys: &[LegacyKey]| {
        keys.iter()
            .map(|key| {
                json!({
                    "tick": bits(key.tick), "value": bits(key.value), "ease": match key.ease {
                        KeyEase::Hold => "hold", KeyEase::Linear => "linear",
                    },
                })
            })
            .collect::<Vec<_>>()
    };
    let spans = spans.iter().map(|span| json!({
        "start": bits(span.start), "end": bits(span.end), "normal": keys(&span.normal),
        "lateral": keys(&span.lateral), "roll": keys(&span.roll), "target": keys(&span.target),
        "accel": keys(&span.accel),
    })).collect::<Vec<_>>();
    let mut base = encode_state(version, state);
    base["spans"] = json!(spans);
    base
}

fn encode_v2(doc: &LegacyV2Document) -> Value {
    let mut base = encode_base(2.0, &doc.state, &doc.spans);
    base["targetTransitions"] = json!(doc.target_transitions.iter().map(|entry| {
        let mut value = json!({"start": bits(entry.start), "end": bits(entry.end), "destination": bits(entry.destination)});
        if let Some(shape) = entry.shape {
            value["shape"] = json!(match shape {
                TargetShape::Linear => "linear", TargetShape::Cubic => "cubic", TargetShape::Custom => "custom",
            });
        }
        if let Some(bias) = entry.bias {
            value["bias"] = json!(bits(bias));
        }
        if let Some(seed) = entry.seed {
            value["seed"] = json!(seed.map(bits));
        }
        if let Some(keys) = &entry.keys {
            value["keys"] = json!(keys.iter().map(|key| json!({"offset": bits(key.offset), "value": bits(key.value)})).collect::<Vec<_>>());
        }
        value
    }).collect::<Vec<_>>());
    if let Some(roll) = &doc.roll_transitions {
        base["rollTransitions"] = json!(roll.iter().map(|entry| json!({
            "start": bits(entry.start), "end": bits(entry.end), "destination": bits(entry.destination), "shape": "cubic",
        })).collect::<Vec<_>>());
    }
    base
}

fn encode_energy(energy: Energy) -> Value {
    match energy {
        Energy::Free => json!({"kind": "free"}),
        Energy::Driven { target, accel } => {
            json!({"kind": "driven", "target": bits(target), "accel": bits(accel)})
        }
    }
}

fn encode_v3(doc: LegacyV3Document) -> Value {
    let mut base = encode_state(3.0, &doc.state);
    let span = doc.span;
    base["span"] = json!({
        "definition": "body-rates", "start": bits(span.start), "end": bits(span.end),
        "parameters": {
            "pitchRadPerSecond": bits(span.pitch_rad_per_second),
            "yawRadPerSecond": bits(span.yaw_rad_per_second),
            "rollRadPerSecond": bits(span.roll_rad_per_second),
        },
    });
    base["energy"] = encode_energy(doc.energy);
    base
}

fn encode_v4(doc: LegacyV4Document) -> Value {
    let mut base = encode_state(4.0, &doc.state);
    base["spans"] = json!(doc.spans.into_iter().map(|span| {
        let (definition, parameters) = match span.parameters {
            HandoffParameters::Forces { normal_g, lateral_g, roll_rad_per_second } => (
                "forces", json!({"normalG": bits(normal_g), "lateralG": bits(lateral_g),
                    "rollRadPerSecond": bits(roll_rad_per_second)}),
            ),
            HandoffParameters::Geometry { pitch_rad_per_meter, yaw_rad_per_meter, roll_rad_per_meter } => (
                "geometry", json!({"pitchRadPerMeter": bits(pitch_rad_per_meter),
                    "yawRadPerMeter": bits(yaw_rad_per_meter), "rollRadPerMeter": bits(roll_rad_per_meter)}),
            ),
        };
        json!({"definition": definition, "start": bits(span.start), "end": bits(span.end), "parameters": parameters})
    }).collect::<Vec<_>>());
    base["energy"] = encode_energy(doc.energy);
    base
}

fn printable(result: &Value) -> String {
    if result[0] == "error" {
        let units: Vec<u16> = serde_json::from_value(result[1].clone()).unwrap();
        String::from_utf16_lossy(&units)
    } else {
        result.to_string()
    }
}

fn compare(version: MotionVersion, only: Option<&str>) {
    let (cases, reference) = match version {
        MotionVersion::V1 => (CASES, REFERENCE),
        MotionVersion::V2 => (
            include_str!("../../../../oracle/rust-core/legacy-v2-cases.jsonl"),
            include_str!("../../../../oracle/rust-core/legacy-v2-reference.jsonl"),
        ),
        MotionVersion::V3 | MotionVersion::V4 => (
            include_str!("../../../../oracle/rust-core/legacy-v3-v4-cases.jsonl"),
            include_str!("../../../../oracle/rust-core/legacy-v3-v4-reference.jsonl"),
        ),
        _ => unreachable!(),
    };
    assert_eq!(cases.lines().count(), reference.lines().count());
    let mut matched = 0;
    for (row, reference) in cases.lines().zip(reference.lines()) {
        let (name, text): (String, String) = serde_json::from_str(row).unwrap();
        if only.is_some_and(|only| only != name)
            || (version == MotionVersion::V3 && !name.starts_with("v3-"))
            || (version == MotionVersion::V4 && !name.starts_with("v4-"))
        {
            continue;
        }
        matched += 1;
        let (expected_name, expected): (String, Value) = serde_json::from_str(reference).unwrap();
        assert_eq!(name, expected_name);
        let envelope = read_ride_envelope(&text).unwrap_or_else(|err| panic!("{name}: {err:?}"));
        assert_eq!(envelope.version, version, "{name}");
        let result = match version {
            MotionVersion::V1 => read_legacy_v1_document(&envelope.fields)
                .map(|doc| encode_base(1.0, &doc.state, &doc.spans)),
            MotionVersion::V2 => {
                read_legacy_v2_document(&envelope.fields).map(|doc| encode_v2(&doc))
            }
            MotionVersion::V3 => read_legacy_v3_document(&envelope.fields).map(encode_v3),
            MotionVersion::V4 => read_legacy_v4_document(&envelope.fields).map(encode_v4),
            _ => unreachable!(),
        };
        let actual = match result {
            Ok(fields) => json!(["ok", fields]),
            Err(err) => json!(["error", err.diagnostic()]),
        };
        if name == "legal-end-key" {
            let path = "/1/spans/0/normal/1";
            assert_eq!(
                actual.pointer(path),
                Some(expected.pointer(path).unwrap()),
                "{name}: spans[0].normal[1] must be preserved; got {}",
                printable(&actual)
            );
            for channel in ["normal", "lateral", "roll", "target", "accel"] {
                let path = format!("/1/spans/0/{channel}");
                assert_eq!(
                    actual.pointer(&path),
                    Some(expected.pointer(&path).unwrap()),
                    "{name}: spans[0].{channel} keys must be preserved"
                );
            }
        }
        if name == "v4-handoffs" {
            for (i, span) in expected[1]["spans"].as_array().unwrap().iter().enumerate() {
                let want = span["definition"].as_str().unwrap();
                let got = actual[1]["spans"][i]["definition"].as_str();
                assert!(
                    got == Some(want),
                    "{name}: spans[{i}].definition: expected {want}, got {}",
                    got.map(str::to_owned).unwrap_or_else(|| printable(&actual))
                );
            }
        }
        if name.ends_with("-driven-distinct-target") {
            for field in ["target", "accel"] {
                let path = format!("/1/energy/{field}");
                assert_eq!(
                    actual.pointer(&path),
                    Some(expected.pointer(&path).unwrap()),
                    "{name}: energy.{field} binary64 bits"
                );
            }
        }
        assert!(
            actual == expected,
            "{name}: expected {}, got {}",
            printable(&expected),
            printable(&actual)
        );
    }
    assert!(matched > 0);
}

#[test]
fn preserves_legal_end_key() {
    compare(MotionVersion::V1, Some("legal-end-key"));
}

#[test]
fn legacy_v1_matches_pin() {
    compare(MotionVersion::V1, None);
}

#[test]
fn rejects_shared_transition_endpoint() {
    compare(MotionVersion::V2, Some("shared-target-endpoint"));
}

#[test]
fn legacy_v2_matches_pin() {
    compare(MotionVersion::V2, None);
}

#[test]
fn preserves_handoff_definitions() {
    compare(MotionVersion::V4, Some("v4-handoffs"));
}

#[test]
fn preserves_v3_driven_energy() {
    compare(MotionVersion::V3, Some("v3-driven-distinct-target"));
}

#[test]
fn preserves_v4_driven_energy() {
    compare(MotionVersion::V4, Some("v4-driven-distinct-target"));
}

#[test]
fn legacy_v3_v4_match_pin() {
    compare(MotionVersion::V3, None);
    compare(MotionVersion::V4, None);
}
