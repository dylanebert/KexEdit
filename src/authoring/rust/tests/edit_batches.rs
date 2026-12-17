#[allow(dead_code)]
#[path = "../../../../oracle/rust-core/envelope-target/src/wire.rs"]
mod wire;

use kexedit_authoring::{
    FileRevision, Json, LaneDocument, Node, Value, apply_lane_batch, parse_unique_json,
    read_lane_document, read_ride_envelope, save_lane_document,
};
use serde_json::{Value as Wire, value::RawValue};
use std::collections::BTreeMap;

const RIDE: &str = include_str!("../../../../oracle/rust-core/edit-batch-ride.kex");
const CASES: &str = include_str!("../../../../oracle/rust-core/edit-batch-cases.jsonl");
const REFERENCE: &str = include_str!("../../../../oracle/rust-core/edit-batch-reference.jsonl");

fn open(bytes: &str) -> LaneDocument {
    read_lane_document(&read_ride_envelope(bytes).unwrap().fields).unwrap()
}

fn save(doc: &LaneDocument) -> String {
    save_lane_document(doc, FileRevision::Stamped)
}

fn components(ops: &Json) -> &[Node] {
    let Value::Array(components) = ops.get(ops.root()) else {
        panic!("expected an operation list");
    };
    components
}

fn compare(case: &str, expected: &str) {
    let fields: BTreeMap<&str, &RawValue> = serde_json::from_str(case).unwrap();
    let name: &str = serde_json::from_str(fields["name"].get()).unwrap();
    // Keep expected diagnostics raw: serde strings cannot represent lone surrogates.
    let expected: BTreeMap<&str, &RawValue> = serde_json::from_str(expected).unwrap();
    assert_eq!(
        name,
        serde_json::from_str::<&str>(expected["name"].get()).unwrap()
    );
    let source = open(RIDE);
    let original = save(&source);
    let ops = parse_unique_json(fields["ops"].get()).unwrap();
    let result = apply_lane_batch(&source, &ops, components(&ops));
    assert_eq!(save(&source), original, "{name}: mutated source");
    if let Some(error) = expected.get("error") {
        let error = parse_unique_json(error.get()).unwrap();
        let Value::String(units) = error.get(error.root()) else {
            panic!("{name}: expected a diagnostic")
        };
        assert_eq!(
            &result.expect_err(name),
            units,
            "{name}: refusal diagnostic"
        );
        assert_eq!(
            original,
            serde_json::from_str::<String>(expected["unchanged"].get()).unwrap(),
            "{name}: unchanged bytes"
        );
        return;
    }
    let (edited, inverse) =
        result.unwrap_or_else(|error| panic!("{name}: {}", String::from_utf16_lossy(&error)));
    let edited = save(&edited);
    assert_eq!(
        edited,
        serde_json::from_str::<String>(expected["edited"].get()).unwrap(),
        "{name}: edited bytes"
    );
    let (restored, _) = apply_lane_batch(&open(&edited), &inverse, components(&inverse))
        .unwrap_or_else(|error| panic!("{name}: undo: {}", String::from_utf16_lossy(&error)));
    assert_eq!(
        wire::encode(&inverse, inverse.root()),
        serde_json::from_str::<Wire>(expected["inverse"].get()).unwrap(),
        "{name}: inverse values"
    );
    assert_eq!(
        save(&restored),
        serde_json::from_str::<String>(expected["restored"].get()).unwrap(),
        "{name}: restored bytes"
    );
    assert_eq!(
        save(&restored),
        original,
        "{name}: undo did not restore source"
    );
}

#[test]
fn dependent_replacements() {
    compare(
        CASES.lines().next().unwrap(),
        REFERENCE.lines().next().unwrap(),
    );
}

#[test]
fn batches_match_pin() {
    assert_eq!(CASES.lines().count(), REFERENCE.lines().count());
    for (case, expected) in CASES.lines().zip(REFERENCE.lines()) {
        compare(case, expected);
    }
}
