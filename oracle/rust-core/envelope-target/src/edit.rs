use kexedit_authoring::{
    FileRevision, MotionVersion, Value, apply_lane_batch, read_edit_ops, read_lane_document,
    read_ride_envelope, save_lane_document, serialize_edit_inverse,
};
use serde_json::{Value as Reply, json};

pub fn qualify(input: &[u8]) -> Vec<u8> {
    // The outer tuple frames the two JSON texts; neither is decoded by the host.
    let (verb, ride, ops): (String, String, String) = serde_json::from_slice(input).unwrap();
    serde_json::to_vec(&edit(&verb, &ride, &ops)).unwrap()
}

fn edit(verb: &str, ride: &str, ops: &str) -> Reply {
    let failure = |error: Vec<u16>| json!({"error": error});
    let envelope = match read_ride_envelope(ride) {
        Ok(envelope) => envelope,
        Err(error) => return failure(error.diagnostic()),
    };
    if envelope.version != MotionVersion::V5 {
        return failure(
            format!("{verb} requires a version 5 ride")
                .encode_utf16()
                .collect(),
        );
    }
    let document = match read_lane_document(&envelope.fields) {
        Ok(document) => document,
        Err(error) => return failure(error.diagnostic().to_vec()),
    };
    let result = read_edit_ops(ops)
        .map_err(|error| error.encode_utf16().collect())
        .and_then(|ops| {
            let Value::Array(components) = ops.get(ops.root()) else {
                unreachable!()
            };
            apply_lane_batch(&document, &ops, components)
        });
    let save = |document| save_lane_document(document, FileRevision::Stamped);
    match result {
        Ok((edited, inverse)) if verb == "apply" => {
            json!({"edited": save(&edited), "inverse": serialize_edit_inverse(&inverse)})
        }
        Ok((edited, _)) => json!({"edited": save(&edited)}),
        Err(error) => json!({"error": error, "unchanged": save(&document)}),
    }
}
