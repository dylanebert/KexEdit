use kexedit_authoring::{
    FileRevision, Json, MotionVersion, Node, ReadError, Value, parse_unique_json,
    read_ride_envelope,
};
use serde_json::{Value as Wire, json};
use std::path::Path;

fn encode(doc: &Json, node: Node) -> Wire {
    match doc.get(node) {
        Value::Null => Wire::Null,
        Value::Bool(value) => json!(value),
        Value::Number(value) => json!(["number", format!("{:016x}", value.to_bits())]),
        Value::String(units) => json!(["string", units]),
        Value::Array(items) => json!([
            "array",
            items
                .iter()
                .map(|&node| encode(doc, node))
                .collect::<Vec<_>>()
        ]),
        Value::Object(entries) => {
            let mut entries: Vec<_> = entries.iter().collect();
            entries.sort_by(|(a, _), (b, _)| a.cmp(b));
            json!([
                "object",
                entries
                    .iter()
                    .map(|(key, node)| json!([key, encode(doc, *node)]))
                    .collect::<Vec<_>>()
            ])
        }
    }
}

const CASES: &str = include_str!("../../../../oracle/rust-core/json-envelope-cases.jsonl");
const REFERENCE: &str = include_str!("../../../../oracle/rust-core/json-envelope-reference.jsonl");

fn compare_pinned(generated: bool) {
    assert_eq!(CASES.lines().count(), REFERENCE.lines().count());
    let mut matched = 0;
    let mut mismatches = Vec::new();
    for (case, expected) in CASES.lines().zip(REFERENCE.lines()) {
        let (name, input): (String, Wire) = serde_json::from_str(case).unwrap();
        let text = match input {
            Wire::String(text) if !generated => text,
            Wire::Array(_) if generated => {
                let (prefix, count, suffix): (String, usize, String) =
                    serde_json::from_value(input).unwrap();
                format!("{prefix}{}{suffix}", "0".repeat(count))
            }
            Wire::String(_) | Wire::Array(_) => continue,
            _ => panic!("{name}: expected text or a zero-run recipe"),
        };
        matched += 1;
        let result = match parse_unique_json(&text) {
            Ok(doc) => json!(["ok", encode(&doc, doc.root())]),
            Err(ReadError::Malformed) => json!(["malformed"]),
            Err(ReadError::Duplicate { path, name }) => json!(["duplicate", path, name]),
        };
        let actual = json!([name, result]);
        if actual != serde_json::from_str::<Wire>(expected).unwrap() {
            mismatches.push(format!("expected {expected}, got {actual}"));
        }
    }
    assert!(matched > 0);
    assert!(mismatches.is_empty(), "{}", mismatches.join("\n"));
}

#[test]
fn matches_pinned_reader() {
    compare_pinned(false);
}

#[test]
fn long_significands_match_pin() {
    compare_pinned(true);
}

fn compare_file_envelopes(only: Option<&str>) {
    let root = Path::new(env!("CARGO_MANIFEST_DIR")).join("../../..");
    let cases = include_str!("../../../../oracle/rust-core/file-envelope-cases.jsonl");
    let reference = include_str!("../../../../oracle/rust-core/file-envelope-reference.jsonl");
    assert_eq!(cases.lines().count(), reference.lines().count());
    let mut matched = 0;
    for (case, expected) in cases.lines().zip(reference.lines()) {
        let (name, input): (String, Wire) = serde_json::from_str(case).unwrap();
        if only.is_some_and(|only| only != name) {
            continue;
        }
        matched += 1;
        let text = match input {
            Wire::String(text) => text,
            _ => {
                let file = input["file"].as_str().unwrap();
                std::fs::read_to_string(root.join(file))
                    .unwrap_or_else(|err| panic!("{file}: {err}"))
            }
        };
        let result = match read_ride_envelope(&text) {
            Ok(ride) => {
                let revision = match ride.revision {
                    FileRevision::Unmarked => 0,
                    FileRevision::Stamped => 1,
                };
                let version = match ride.version {
                    MotionVersion::V1 => 1,
                    MotionVersion::V2 => 2,
                    MotionVersion::V3 => 3,
                    MotionVersion::V4 => 4,
                    MotionVersion::V5 => 5,
                    MotionVersion::V6 => 6,
                };
                json!([
                    "ok",
                    revision,
                    version,
                    encode(&ride.fields, ride.fields.root())
                ])
            }
            Err(err) => json!(["error", err.diagnostic()]),
        };
        let (expected_name, expected): (String, Wire) = serde_json::from_str(expected).unwrap();
        assert_eq!(name, expected_name);
        let printable = |value: &Wire| {
            if value[0] == "error" {
                let units: Vec<u16> = serde_json::from_value(value[1].clone()).unwrap();
                format!("{} ({value})", String::from_utf16_lossy(&units))
            } else {
                value.to_string()
            }
        };
        assert!(
            result == expected,
            "{name}: expected {}, got {}",
            printable(&expected),
            printable(&result)
        );
    }
    assert!(matched > 0);
}

#[test]
fn file_envelope_precedence() {
    compare_file_envelopes(Some("track-before-revision-and-version"));
}

#[test]
fn file_envelope_matches_pin() {
    compare_file_envelopes(None);
}

#[test]
fn file_envelope_removes_stamp_without_reordering() {
    let ride = read_ride_envelope(r#"{"z":null,"kex":1,"2":false,"version":6,"1":true}"#).unwrap();
    let Value::Object(entries) = ride.fields.get(ride.fields.root()) else {
        panic!("expected an object");
    };
    let keys: Vec<_> = entries
        .iter()
        .map(|(key, _)| String::from_utf16(key).unwrap())
        .collect();
    assert_eq!(keys, ["z", "2", "version", "1"]);
}

#[test]
fn entries_retain_source_order() {
    let doc = parse_unique_json(r#"{"2":false,"1":true,"z":null,"a":[]}"#).unwrap();
    let Value::Object(entries) = doc.get(doc.root()) else {
        panic!("expected an object");
    };
    assert_eq!(
        entries.iter().map(|(key, _)| key[0]).collect::<Vec<_>>(),
        [50, 49, 122, 97]
    );
}
