#[path = "../../../../oracle/rust-core/envelope-target/src/lane_fields.rs"]
mod lane_fields;

use serde_json::Value;
type Reference = (String, String, String, String, Value);

use kexedit_authoring::{
    FileRevision, LaneDocument, MotionVersion, read_lane_document, read_ride_envelope,
    save_lane_document,
};

const REFERENCE: &str = include_str!("../../../../oracle/rust-core/v5-save-reference.jsonl");

fn assert_bytes(case: &str, expected: &str, actual: &str) {
    if expected != actual {
        let offset = expected
            .bytes()
            .zip(actual.bytes())
            .position(|(a, b)| a != b)
            .unwrap_or(expected.len().min(actual.len()));
        panic!(
            "{case}: first differing byte at offset {offset}: expected {:?}, got {:?}",
            expected.as_bytes().get(offset).copied().map(char::from),
            actual.as_bytes().get(offset).copied().map(char::from),
        );
    }
}

fn read(case: &str, text: &str) -> (FileRevision, LaneDocument) {
    let envelope = read_ride_envelope(text).unwrap_or_else(|err| panic!("{case}: {err:?}"));
    assert_eq!(envelope.version, MotionVersion::V5, "{case}");
    let doc = read_lane_document(&envelope.fields).unwrap_or_else(|err| panic!("{case}: {err:?}"));
    (envelope.revision, doc)
}

#[test]
fn signed_zero_bytes() {
    let (name, text, kex, _, _): Reference =
        serde_json::from_str(REFERENCE.lines().next().unwrap()).unwrap();
    assert_bytes(
        &name,
        &kex,
        &save_lane_document(&read(&name, &text).1, FileRevision::Stamped),
    );
}

#[test]
fn canonical_v5_matches_pin_and_reopens() {
    for line in REFERENCE.lines() {
        let (name, text, kex, ride, original): Reference = serde_json::from_str(line).unwrap();
        let (_, doc) = read(&name, &text);
        assert_eq!(lane_fields::encode(&doc), original, "{name}: fields");
        let formats = [
            (FileRevision::Stamped, &kex),
            (FileRevision::Unmarked, &ride),
        ];
        for (revision, expected) in formats {
            let case = format!("{name} {revision:?}");
            let output = save_lane_document(&doc, revision);
            assert_bytes(&case, expected, &output);
            let (stamp, reopened) = read(&case, &output);
            assert_eq!(stamp, revision, "{case}: reopened revision");
            assert_eq!(
                lane_fields::encode(&reopened),
                original,
                "{case}: reopened fields"
            );
            for (target, expected) in formats {
                assert_bytes(
                    &format!("{case} reopened as {target:?}"),
                    expected,
                    &save_lane_document(&reopened, target),
                );
            }
        }
    }
}
