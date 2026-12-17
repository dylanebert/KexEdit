use super::wire::{error, saved};
use kexedit_authoring::{
    FileRevision, MotionVersion, read_ride_envelope, read_sampled_document, save_sampled_document,
};

pub fn qualify(text: &str) -> Vec<u8> {
    let envelope = match read_ride_envelope(text) {
        Ok(envelope) => envelope,
        Err(err) => return error(err.diagnostic()),
    };
    assert_eq!(envelope.version, MotionVersion::V6);
    let doc = match read_sampled_document(&envelope.fields) {
        Ok(doc) => doc,
        Err(err) => return error(err.diagnostic()),
    };
    let kex = save_sampled_document(&doc, FileRevision::Stamped);
    let ride = save_sampled_document(&doc, FileRevision::Unmarked);
    saved(super::sampled_fields::encode(&doc), &kex, &ride)
}
