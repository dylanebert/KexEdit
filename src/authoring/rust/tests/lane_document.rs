#[path = "../../../../oracle/rust-core/envelope-target/src/lane_fields.rs"]
mod lane_fields;

use kexedit_authoring::{MotionVersion, read_lane_document, read_ride_envelope};
use serde_json::{Value, json};

const CASES: &str = include_str!("../../../../oracle/rust-core/lane-document-cases.jsonl");
const REFERENCE: &str = include_str!("../../../../oracle/rust-core/lane-document-reference.jsonl");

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
            Ok(doc) => json!(["ok", lane_fields::encode(&doc)]),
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
