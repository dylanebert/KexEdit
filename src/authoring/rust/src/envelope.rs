use crate::{Json, ReadError, Value, parse_unique_json};

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum FileRevision {
    Unmarked,
    Stamped,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[repr(u8)]
pub enum MotionVersion {
    V1 = 1,
    V2,
    V3,
    V4,
    V5,
    V6,
}

#[derive(Debug)]
pub struct RideEnvelope {
    pub revision: FileRevision,
    pub version: MotionVersion,
    /// The decoded object with only the root `kex` stamp removed.
    pub fields: Json,
}

#[derive(Debug, PartialEq, Eq)]
pub enum EnvelopeError {
    Json(ReadError),
    Root,
    Kex2D,
    Revision,
    Version,
}

impl EnvelopeError {
    /// The reference diagnostic, in UTF-16 to retain lone surrogates in paths.
    pub fn diagnostic(&self) -> Vec<u16> {
        let message = match self {
            Self::Json(ReadError::Malformed { .. }) => "JSON: malformed JSON text",
            Self::Json(ReadError::Duplicate { path, .. }) => {
                return "ride document "
                    .encode_utf16()
                    .chain(path.iter().copied())
                    .chain(": duplicate JSON member".encode_utf16())
                    .collect();
            }
            Self::Root => "root: expected an object",
            Self::Kex2D => "root.track: Kex2D documents are not KexEdit rides",
            Self::Revision => "kex: unsupported file revision; expected 1",
            Self::Version => "version: unsupported version; expected 1, 2, 3, 4, 5 or 6",
        };
        "ride document "
            .encode_utf16()
            .chain(message.encode_utf16())
            .collect()
    }
}

/// Decode the file envelope and select the motion schema without validating it.
pub fn read_ride_envelope(text: &str) -> Result<RideEnvelope, EnvelopeError> {
    let mut fields = parse_unique_json(text).map_err(EnvelopeError::Json)?;
    let Value::Object(entries) = fields.get(fields.root()) else {
        return Err(EnvelopeError::Root);
    };
    let member = |name: &str| {
        entries
            .iter()
            .position(|(key, _)| key.iter().copied().eq(name.encode_utf16()))
    };
    if member("track").is_some() {
        return Err(EnvelopeError::Kex2D);
    }
    let stamp = member("kex");
    let revision = match stamp.map(|index| fields.get(entries[index].1)) {
        None => FileRevision::Unmarked,
        Some(Value::Number(1.0)) => FileRevision::Stamped,
        _ => return Err(EnvelopeError::Revision),
    };
    let version = match member("version").map(|index| fields.get(entries[index].1)) {
        Some(Value::Number(1.0)) => MotionVersion::V1,
        Some(Value::Number(2.0)) => MotionVersion::V2,
        Some(Value::Number(3.0)) => MotionVersion::V3,
        Some(Value::Number(4.0)) => MotionVersion::V4,
        Some(Value::Number(5.0)) => MotionVersion::V5,
        Some(Value::Number(6.0)) => MotionVersion::V6,
        _ => return Err(EnvelopeError::Version),
    };
    if let Some(index) = stamp {
        let Value::Object(entries) = fields.root_mut() else {
            unreachable!()
        };
        entries.remove(index);
    }
    Ok(RideEnvelope {
        revision,
        version,
        fields,
    })
}
