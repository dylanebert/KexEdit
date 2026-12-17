use kexedit_authoring::{
    FileRevision, MotionVersion, read_lane_document, read_ride_envelope, save_lane_document,
};
use serde_json::json;

pub fn qualify(text: &str) -> Vec<u8> {
    let envelope = match read_ride_envelope(text) {
        Ok(envelope) => envelope,
        Err(err) => return error(err.diagnostic()),
    };
    assert_eq!(envelope.version, MotionVersion::V5);
    let doc = match read_lane_document(&envelope.fields) {
        Ok(doc) => doc,
        Err(err) => return error(err.diagnostic()),
    };
    let kex = save_lane_document(&doc, FileRevision::Stamped);
    let ride = save_lane_document(&doc, FileRevision::Unmarked);
    // Frame the metadata on one line; append the writer's bytes unchanged.
    let mut reply = serde_json::to_vec(&json!([
        "ok",
        super::lane_fields::encode(&doc),
        kex.len(),
        ride.len()
    ]))
    .unwrap();
    reply.push(b'\n');
    reply.extend_from_slice(kex.as_bytes());
    reply.extend_from_slice(ride.as_bytes());
    reply
}

fn error(units: impl AsRef<[u16]>) -> Vec<u8> {
    let mut reply = serde_json::to_vec(&json!(["error", units.as_ref()])).unwrap();
    reply.push(b'\n');
    reply
}
