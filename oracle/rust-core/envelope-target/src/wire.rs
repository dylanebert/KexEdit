use kexedit_authoring::{FileRevision, Json, MotionVersion, Node, Value, read_ride_envelope};
use serde_json::{Value as Wire, json};

pub fn encode(doc: &Json, node: Node) -> Wire {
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

pub fn envelope(text: &str) -> Wire {
    match read_ride_envelope(text) {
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
    }
}
