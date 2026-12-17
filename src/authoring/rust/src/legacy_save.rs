use crate::FileRevision;
use crate::legacy_document::{
    HandoffParameters, KeyEase, LegacySpan, LegacyV1Document, LegacyV2Document, LegacyV3Document,
    LegacyV4Document, TargetShape,
};
use crate::save::{Writer, save_document, save_energy};

/// Emit canonical v1 JSON from a validated document in the requested file revision.
pub fn save_legacy_v1_document(doc: &LegacyV1Document, revision: FileRevision) -> String {
    save_document(revision, 1.0, &doc.state, |w| save_key_spans(w, &doc.spans))
}

/// Emit canonical v2 JSON, retaining the presence of optional transition fields.
pub fn save_legacy_v2_document(doc: &LegacyV2Document, revision: FileRevision) -> String {
    save_document(revision, 2.0, &doc.state, |w| {
        save_key_spans(w, &doc.spans);
        w.objects_field("targetTransitions", &doc.target_transitions, |w, entry| {
            w.number_field("start", entry.start);
            w.number_field("end", entry.end);
            w.number_field("destination", entry.destination);
            if let Some(shape) = entry.shape {
                w.enum_field(
                    "shape",
                    match shape {
                        TargetShape::Linear => "linear",
                        TargetShape::Cubic => "cubic",
                        TargetShape::Custom => "custom",
                    },
                );
            }
            if let Some(bias) = entry.bias {
                w.number_field("bias", bias);
            }
            if let Some(seed) = &entry.seed {
                w.field("seed");
                w.numbers(seed);
            }
            if let Some(keys) = &entry.keys {
                w.objects_field("keys", keys, |w, key| {
                    w.number_field("offset", key.offset);
                    w.number_field("value", key.value);
                });
            }
        });
        if let Some(roll) = &doc.roll_transitions {
            w.objects_field("rollTransitions", roll, |w, entry| {
                w.number_field("start", entry.start);
                w.number_field("end", entry.end);
                w.number_field("destination", entry.destination);
                w.enum_field("shape", "cubic");
            });
        }
    })
}

/// Emit canonical v3 JSON without converting the body-rate span or energy.
pub fn save_legacy_v3_document(doc: &LegacyV3Document, revision: FileRevision) -> String {
    save_document(revision, 3.0, &doc.state, |w| {
        let span = &doc.span;
        w.field("span");
        w.object(|w| {
            w.enum_field("definition", "body-rates");
            w.number_field("start", span.start);
            w.number_field("end", span.end);
            w.field("parameters");
            w.object(|w| {
                w.number_field("pitchRadPerSecond", span.pitch_rad_per_second);
                w.number_field("yawRadPerSecond", span.yaw_rad_per_second);
                w.number_field("rollRadPerSecond", span.roll_rad_per_second);
            });
        });
        save_energy(w, &doc.energy);
    })
}

/// Emit canonical v4 JSON in authored span order and units.
pub fn save_legacy_v4_document(doc: &LegacyV4Document, revision: FileRevision) -> String {
    save_document(revision, 4.0, &doc.state, |w| {
        w.objects_field("spans", &doc.spans, |w, span| {
            w.enum_field(
                "definition",
                match span.parameters {
                    HandoffParameters::Forces { .. } => "forces",
                    HandoffParameters::Geometry { .. } => "geometry",
                },
            );
            w.number_field("start", span.start);
            w.number_field("end", span.end);
            w.field("parameters");
            w.object(|w| match span.parameters {
                HandoffParameters::Forces {
                    normal_g,
                    lateral_g,
                    roll_rad_per_second,
                } => {
                    w.number_field("normalG", normal_g);
                    w.number_field("lateralG", lateral_g);
                    w.number_field("rollRadPerSecond", roll_rad_per_second);
                }
                HandoffParameters::Geometry {
                    pitch_rad_per_meter,
                    yaw_rad_per_meter,
                    roll_rad_per_meter,
                } => {
                    w.number_field("pitchRadPerMeter", pitch_rad_per_meter);
                    w.number_field("yawRadPerMeter", yaw_rad_per_meter);
                    w.number_field("rollRadPerMeter", roll_rad_per_meter);
                }
            });
        });
        save_energy(w, &doc.energy);
    })
}

fn save_key_spans(w: &mut Writer, spans: &[LegacySpan]) {
    w.objects_field("spans", spans, |w, span| {
        w.number_field("start", span.start);
        w.number_field("end", span.end);
        for (channel, keys) in [
            ("normal", &span.normal),
            ("lateral", &span.lateral),
            ("roll", &span.roll),
            ("target", &span.target),
            ("accel", &span.accel),
        ] {
            w.objects_field(channel, keys, |w, key| {
                w.number_field("tick", key.tick);
                w.number_field("value", key.value);
                w.enum_field(
                    "ease",
                    match key.ease {
                        KeyEase::Hold => "hold",
                        KeyEase::Linear => "linear",
                    },
                );
            });
        }
    });
}
