use kexedit_authoring::{Json, Node, ReadError, Value, parse_unique_json};
use serde_json::{Value as Wire, json};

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

#[test]
fn matches_pinned_reader() {
    assert_eq!(CASES.lines().count(), REFERENCE.lines().count());
    assert!(!CASES.is_empty());
    for (case, expected) in CASES.lines().zip(REFERENCE.lines()) {
        let (name, text): (String, String) = serde_json::from_str(case).unwrap();
        let result = match parse_unique_json(&text) {
            Ok(doc) => json!(["ok", encode(&doc, doc.root())]),
            Err(ReadError::Malformed) => json!(["malformed"]),
            Err(ReadError::Duplicate { path, name }) => json!(["duplicate", path, name]),
        };
        assert_eq!(
            json!([name, result]),
            serde_json::from_str::<Wire>(expected).unwrap(),
            "{name}: {text:?}"
        );
    }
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
