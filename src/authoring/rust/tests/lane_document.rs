use kexedit_authoring::{
    Energy, Lane, LaneDocument, MotionVersion, Shape, read_lane_document, read_ride_envelope,
};
use serde_json::{Value, json};

const CASES: &str = include_str!("../../../../oracle/rust-core/lane-document-cases.jsonl");
const REFERENCE: &str = include_str!("../../../../oracle/rust-core/lane-document-reference.jsonl");

fn bits(n: f64) -> String {
    format!("{:016x}", n.to_bits())
}

fn encode(doc: LaneDocument) -> Value {
    let i = doc.state.initial;
    let c = doc.state.constants;
    let mut constants = json!({
        "g": bits(c.g), "heartToCom": bits(c.heart_to_com), "mass": bits(c.mass),
        "friction": bits(c.friction), "drag": bits(c.drag),
    });
    if let Some(offset) = c.heart_to_rail {
        constants["heartToRail"] = json!(bits(offset));
    }
    let initial_lanes = Lane::ALL
        .into_iter()
        .zip(doc.initial_lanes)
        .filter_map(|(lane, seed)| {
            seed.map(|seed| {
                (
                    lane.name().into(),
                    json!({"quantity": seed.quantity, "value": bits(seed.value)}),
                )
            })
        })
        .collect::<serde_json::Map<_, _>>();
    let transitions: Vec<_> = doc.transitions.into_iter().map(|entry| {
        let shape = match entry.shape {
            Shape::Preset(id) => json!({"id": id, "params": null}),
            Shape::Bezier(params) => json!({"id": "bezier", "params": params.map(bits)}),
        };
        json!({"lane": entry.lane.name(), "quantity": entry.quantity, "start": bits(entry.start),
              "end": bits(entry.end), "to": bits(entry.to), "shape": shape})
    }).collect();
    let energy = match doc.energy {
        Energy::Free => json!({"kind": "free"}),
        Energy::Driven { target, accel } => {
            json!({"kind": "driven", "target": bits(target), "accel": bits(accel)})
        }
    };
    json!({
        "version": bits(5.0), "initial": {"position": i.position.map(bits),
        "rotation": i.rotation.map(bits), "speed": bits(i.speed)}, "constants": constants,
        "length": bits(doc.length), "initialLanes": initial_lanes, "transitions": transitions, "energy": energy,
    })
}

fn printable(value: &Value) -> String {
    if value[0] == "error" {
        let units: Vec<u16> = serde_json::from_value(value[1].clone()).unwrap();
        String::from_utf16_lossy(&units)
    } else {
        value.to_string()
    }
}

fn compare_pinned(only: Option<&str>) {
    assert_eq!(CASES.lines().count(), REFERENCE.lines().count());
    let mut matched = 0;
    for (case, reference) in CASES.lines().zip(REFERENCE.lines()) {
        let (name, text): (String, String) = serde_json::from_str(case).unwrap();
        if only.is_some_and(|only| only != name) {
            continue;
        }
        matched += 1;
        let (expected_name, expected): (String, Value) = serde_json::from_str(reference).unwrap();
        assert_eq!(name, expected_name);
        let envelope = read_ride_envelope(&text).unwrap_or_else(|err| panic!("{name}: {err:?}"));
        assert_eq!(envelope.version, MotionVersion::V5, "{name}");
        let actual = match read_lane_document(&envelope.fields) {
            Ok(doc) => json!(["ok", encode(doc)]),
            Err(err) => json!(["error", err.diagnostic()]),
        };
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
fn overlap_original_index() {
    compare_pinned(Some("overlap-original-index"));
}

#[test]
fn lane_document_matches_pin() {
    compare_pinned(None);
}
