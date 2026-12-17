use super::{legacy_fields, wire};
use kexedit_authoring::{
    FileRevision, MotionVersion, read_legacy_v1_document, read_legacy_v2_document,
    read_legacy_v3_document, read_legacy_v4_document, read_ride_envelope, save_legacy_v1_document,
    save_legacy_v2_document, save_legacy_v3_document, save_legacy_v4_document,
};

pub fn qualify(text: &str) -> Vec<u8> {
    let envelope = match read_ride_envelope(text) {
        Ok(envelope) => envelope,
        Err(err) => return wire::error(err.diagnostic()),
    };
    const FORMATS: [FileRevision; 2] = [FileRevision::Stamped, FileRevision::Unmarked];
    let result = match envelope.version {
        MotionVersion::V1 => read_legacy_v1_document(&envelope.fields).map(|doc| {
            (
                legacy_fields::encode_base(1.0, &doc.state, &doc.spans),
                FORMATS.map(|revision| save_legacy_v1_document(&doc, revision)),
            )
        }),
        MotionVersion::V2 => read_legacy_v2_document(&envelope.fields).map(|doc| {
            (
                legacy_fields::encode_v2(&doc),
                FORMATS.map(|revision| save_legacy_v2_document(&doc, revision)),
            )
        }),
        MotionVersion::V3 => read_legacy_v3_document(&envelope.fields).map(|doc| {
            (
                legacy_fields::encode_v3(&doc),
                FORMATS.map(|revision| save_legacy_v3_document(&doc, revision)),
            )
        }),
        MotionVersion::V4 => read_legacy_v4_document(&envelope.fields).map(|doc| {
            (
                legacy_fields::encode_v4(&doc),
                FORMATS.map(|revision| save_legacy_v4_document(&doc, revision)),
            )
        }),
        MotionVersion::V5 | MotionVersion::V6 => panic!("expected a v1–v4 document"),
    };
    match result {
        Ok((fields, [kex, ride])) => wire::saved(fields, &kex, &ride),
        Err(err) => wire::error(err.diagnostic()),
    }
}
