// Qualification metadata only. Encode the typed fields, not the saved text.
use kexedit_authoring::{
    Energy, HandoffParameters, KeyEase, LegacyKey, LegacySpan, LegacyV2Document, LegacyV3Document,
    LegacyV4Document, RideState, TargetShape,
};
use serde_json::{Value, json};

fn bits(n: f64) -> String {
    format!("{:016x}", n.to_bits())
}

fn encode_state(version: f64, state: &RideState) -> Value {
    let i = &state.initial;
    let c = &state.constants;
    let mut constants = json!({
        "g": bits(c.g), "heartToCom": bits(c.heart_to_com), "mass": bits(c.mass),
        "friction": bits(c.friction), "drag": bits(c.drag),
    });
    if let Some(offset) = c.heart_to_rail {
        constants["heartToRail"] = json!(bits(offset));
    }
    json!({
        "version": bits(version), "initial": { "position": i.position.map(bits),
        "rotation": i.rotation.map(bits), "speed": bits(i.speed) }, "constants": constants,
    })
}

pub fn encode_base(version: f64, state: &RideState, spans: &[LegacySpan]) -> Value {
    let keys = |keys: &[LegacyKey]| {
        keys.iter()
            .map(|key| {
                json!({
                    "tick": bits(key.tick), "value": bits(key.value), "ease": match key.ease {
                        KeyEase::Hold => "hold", KeyEase::Linear => "linear",
                    },
                })
            })
            .collect::<Vec<_>>()
    };
    let spans = spans.iter().map(|span| json!({
        "start": bits(span.start), "end": bits(span.end), "normal": keys(&span.normal),
        "lateral": keys(&span.lateral), "roll": keys(&span.roll), "target": keys(&span.target),
        "accel": keys(&span.accel),
    })).collect::<Vec<_>>();
    let mut base = encode_state(version, state);
    base["spans"] = json!(spans);
    base
}

pub fn encode_v2(doc: &LegacyV2Document) -> Value {
    let mut base = encode_base(2.0, &doc.state, &doc.spans);
    base["targetTransitions"] = json!(doc.target_transitions.iter().map(|entry| {
        let mut value = json!({"start": bits(entry.start), "end": bits(entry.end), "destination": bits(entry.destination)});
        if let Some(shape) = entry.shape {
            value["shape"] = json!(match shape {
                TargetShape::Linear => "linear", TargetShape::Cubic => "cubic", TargetShape::Custom => "custom",
            });
        }
        if let Some(bias) = entry.bias {
            value["bias"] = json!(bits(bias));
        }
        if let Some(seed) = entry.seed {
            value["seed"] = json!(seed.map(bits));
        }
        if let Some(keys) = &entry.keys {
            value["keys"] = json!(keys.iter().map(|key| json!({"offset": bits(key.offset), "value": bits(key.value)})).collect::<Vec<_>>());
        }
        value
    }).collect::<Vec<_>>());
    if let Some(roll) = &doc.roll_transitions {
        base["rollTransitions"] = json!(roll.iter().map(|entry| json!({
            "start": bits(entry.start), "end": bits(entry.end), "destination": bits(entry.destination), "shape": "cubic",
        })).collect::<Vec<_>>());
    }
    base
}

fn encode_energy(energy: &Energy) -> Value {
    match energy {
        Energy::Free => json!({"kind": "free"}),
        Energy::Driven { target, accel } => {
            json!({"kind": "driven", "target": bits(*target), "accel": bits(*accel)})
        }
    }
}

pub fn encode_v3(doc: &LegacyV3Document) -> Value {
    let mut base = encode_state(3.0, &doc.state);
    let span = &doc.span;
    base["span"] = json!({
        "definition": "body-rates", "start": bits(span.start), "end": bits(span.end),
        "parameters": {
            "pitchRadPerSecond": bits(span.pitch_rad_per_second),
            "yawRadPerSecond": bits(span.yaw_rad_per_second),
            "rollRadPerSecond": bits(span.roll_rad_per_second),
        },
    });
    base["energy"] = encode_energy(&doc.energy);
    base
}

pub fn encode_v4(doc: &LegacyV4Document) -> Value {
    let mut base = encode_state(4.0, &doc.state);
    base["spans"] = json!(doc.spans.iter().map(|span| {
        let (definition, parameters) = match span.parameters {
            HandoffParameters::Forces { normal_g, lateral_g, roll_rad_per_second } => (
                "forces", json!({"normalG": bits(normal_g), "lateralG": bits(lateral_g),
                    "rollRadPerSecond": bits(roll_rad_per_second)}),
            ),
            HandoffParameters::Geometry { pitch_rad_per_meter, yaw_rad_per_meter, roll_rad_per_meter } => (
                "geometry", json!({"pitchRadPerMeter": bits(pitch_rad_per_meter),
                    "yawRadPerMeter": bits(yaw_rad_per_meter), "rollRadPerMeter": bits(roll_rad_per_meter)}),
            ),
        };
        json!({"definition": definition, "start": bits(span.start), "end": bits(span.end), "parameters": parameters})
    }).collect::<Vec<_>>());
    base["energy"] = encode_energy(&doc.energy);
    base
}
