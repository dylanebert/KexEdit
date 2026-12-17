use kexedit_authoring::{
    FileRevision, MotionVersion, Value, apply_lane_batch, read_edit_ops, read_lane_document,
    read_legacy_v1_document, read_legacy_v2_document, read_legacy_v3_document,
    read_legacy_v4_document, read_ride_envelope, read_sampled_document, save_lane_document,
    serialize_edit_inverse,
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
    // The verb opens the selected schema before checking whether it is editable.
    let fields = &envelope.fields;
    let opened = match envelope.version {
        MotionVersion::V1 => read_legacy_v1_document(fields).map(|_| None),
        MotionVersion::V2 => read_legacy_v2_document(fields).map(|_| None),
        MotionVersion::V3 => read_legacy_v3_document(fields).map(|_| None),
        MotionVersion::V4 => read_legacy_v4_document(fields).map(|_| None),
        MotionVersion::V5 => read_lane_document(fields).map(Some),
        MotionVersion::V6 => read_sampled_document(fields).map(|_| None),
    };
    let document = match opened {
        Ok(Some(document)) => document,
        Ok(None) => {
            return failure(
                format!("{verb} requires a version 5 ride")
                    .encode_utf16()
                    .collect(),
            );
        }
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
