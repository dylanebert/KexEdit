use kexedit_authoring::{
    KeyEase, LegacyKey, LegacyV1Document, MotionVersion, read_legacy_v1_document,
    read_ride_envelope,
};
use serde_json::{Value, json};

const CASES: &str = include_str!("../../../../oracle/rust-core/legacy-v1-cases.jsonl");
const REFERENCE: &str = include_str!("../../../../oracle/rust-core/legacy-v1-reference.jsonl");

fn bits(n: f64) -> String {
    format!("{:016x}", n.to_bits())
}

fn encode(doc: &LegacyV1Document) -> Value {
    let i = &doc.state.initial;
    let c = &doc.state.constants;
    let mut constants = json!({
        "g": bits(c.g), "heartToCom": bits(c.heart_to_com), "mass": bits(c.mass),
        "friction": bits(c.friction), "drag": bits(c.drag),
    });
    if let Some(offset) = c.heart_to_rail {
        constants["heartToRail"] = json!(bits(offset));
    }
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
    let spans = doc.spans.iter().map(|span| json!({
        "start": bits(span.start), "end": bits(span.end), "normal": keys(&span.normal),
        "lateral": keys(&span.lateral), "roll": keys(&span.roll), "target": keys(&span.target),
        "accel": keys(&span.accel),
    })).collect::<Vec<_>>();
    json!({
        "version": bits(1.0), "initial": { "position": i.position.map(bits),
        "rotation": i.rotation.map(bits), "speed": bits(i.speed) }, "constants": constants,
        "spans": spans,
    })
}

fn printable(result: &Value) -> String {
    if result[0] == "error" {
        let units: Vec<u16> = serde_json::from_value(result[1].clone()).unwrap();
        String::from_utf16_lossy(&units)
    } else {
        result.to_string()
    }
}

fn compare(only: Option<&str>) {
    assert_eq!(CASES.lines().count(), REFERENCE.lines().count());
    let mut matched = 0;
    for (row, reference) in CASES.lines().zip(REFERENCE.lines()) {
        let (name, text): (String, String) = serde_json::from_str(row).unwrap();
        if only.is_some_and(|only| only != name) {
            continue;
        }
        matched += 1;
        let (expected_name, expected): (String, Value) = serde_json::from_str(reference).unwrap();
        assert_eq!(name, expected_name);
        let envelope = read_ride_envelope(&text).unwrap_or_else(|err| panic!("{name}: {err:?}"));
        assert_eq!(envelope.version, MotionVersion::V1, "{name}");
        let actual = match read_legacy_v1_document(&envelope.fields) {
            Ok(doc) => json!(["ok", encode(&doc)]),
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
    compare(Some("legal-end-key"));
}

#[test]
fn legacy_v1_matches_pin() {
    compare(None);
}
