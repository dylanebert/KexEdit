use kexedit_authoring::{MotionVersion, read_ride_envelope, read_state};
use serde_json::{Value, json};

const CASES: &str = include_str!("../../../../oracle/rust-core/ride-state-cases.jsonl");
const REFERENCE: &str = include_str!("../../../../oracle/rust-core/ride-state-reference.jsonl");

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
        let bits = |n: f64| format!("{:016x}", n.to_bits());
        let actual = match read_state(&envelope.fields) {
            Ok(state) => {
                let i = state.initial;
                let c = state.constants;
                let initial = json!({
                    "position": i.position.map(bits), "rotation": i.rotation.map(bits),
                    "speed": bits(i.speed),
                });
                let mut constants = json!({
                    "g": bits(c.g), "heartToCom": bits(c.heart_to_com), "mass": bits(c.mass),
                    "friction": bits(c.friction), "drag": bits(c.drag),
                });
                if let Some(offset) = c.heart_to_rail {
                    constants["heartToRail"] = json!(bits(offset));
                }
                json!(["ok", initial, constants])
            }
            Err(err) => json!(["error", err.diagnostic()]),
        };
        let printable = |value: &Value| {
            if value[0] == "error" {
                let units: Vec<u16> = serde_json::from_value(value[1].clone()).unwrap();
                format!("{} ({value})", String::from_utf16_lossy(&units))
            } else {
                value.to_string()
            }
        };
        assert!(
            actual == expected,
            "{name}: expected {}, got {}",
            printable(&expected),
            printable(&actual),
        );
    }
    assert!(matched > 0);
}

#[test]
fn position_float32_overflow() {
    compare_pinned(Some("position-float32-overflow"));
}

#[test]
fn ride_state_matches_pin() {
    compare_pinned(None);
}
