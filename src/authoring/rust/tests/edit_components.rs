#[allow(dead_code)]
#[path = "../../../../oracle/rust-core/envelope-target/src/wire.rs"]
mod wire;

use kexedit_authoring::{Value, apply_components, parse_unique_json};
use serde_json::{Value as Wire, json, value::RawValue};
use std::collections::BTreeMap;

const CASES: &str = include_str!("../../../../oracle/rust-core/edit-component-cases.jsonl");
const REFERENCE: &str = include_str!("../../../../oracle/rust-core/edit-component-reference.jsonl");

fn compare(case: &str, expected: &str) {
    let fields: BTreeMap<&str, &RawValue> = serde_json::from_str(case).unwrap();
    let name: &str = serde_json::from_str(fields["name"].get()).unwrap();
    let doc = parse_unique_json(fields["document"].get()).unwrap();
    let ops = parse_unique_json(fields["ops"].get()).unwrap();
    let Value::Array(components) = ops.get(ops.root()) else {
        panic!("{name}: fixture must have an operation list");
    };
    let actual = match apply_components(doc, &ops, components) {
        Ok(Some(doc)) => json!({"name": name, "value": wire::encode(&doc, doc.root())}),
        Ok(None) => json!({"name": name, "absent": true}),
        Err(error) => json!({"name": name, "error": error}),
    };
    assert_eq!(
        actual,
        serde_json::from_str::<Wire>(expected).unwrap(),
        "{name}"
    );
}

#[test]
fn stale_signed_zero() {
    let expected = REFERENCE.lines().next().unwrap();
    assert!(expected.contains("stale signed zero"));
    compare(CASES.lines().next().unwrap(), expected);
}

#[test]
fn components_match_pin() {
    assert_eq!(CASES.lines().count(), REFERENCE.lines().count());
    for (case, expected) in CASES.lines().zip(REFERENCE.lines()) {
        compare(case, expected);
    }
}
