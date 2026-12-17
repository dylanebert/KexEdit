use super::wire::{error, saved};
use kexedit_authoring::{
    FileRevision, MotionVersion, read_lane_document, read_ride_envelope, save_lane_document,
};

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
    saved(super::lane_fields::encode(&doc), &kex, &ride)
}
