use kexedit_authoring::{Energy, Lane, LaneDocument, Shape};
use serde_json::{Value, json};

fn bits(n: f64) -> String {
    format!("{:016x}", n.to_bits())
}

pub fn encode(doc: &LaneDocument) -> Value {
    let i = &doc.state.initial;
    let c = &doc.state.constants;
    let mut constants = json!({
        "g": bits(c.g), "heartToCom": bits(c.heart_to_com), "mass": bits(c.mass),
        "friction": bits(c.friction), "drag": bits(c.drag),
    });
    if let Some(offset) = c.heart_to_rail {
        constants["heartToRail"] = json!(bits(offset));
    }
    let initial_lanes = Lane::ALL
        .into_iter()
        .zip(&doc.initial_lanes)
        .filter_map(|(lane, seed)| {
            seed.as_ref().map(|seed| {
                (
                    lane.name().into(),
                    json!({"quantity": seed.quantity, "value": bits(seed.value)}),
                )
            })
        })
        .collect::<serde_json::Map<_, _>>();
    let transitions: Vec<_> = doc.transitions.iter().map(|entry| {
        let shape = match entry.shape {
            Shape::Preset(id) => json!({"id": id, "params": null}),
            Shape::Bezier(params) => json!({"id": "bezier", "params": params.map(bits)}),
        };
        json!({"lane": entry.lane.name(), "quantity": entry.quantity, "start": bits(entry.start),
              "end": bits(entry.end), "to": bits(entry.to), "shape": shape})
    }).collect();
    let energy = match doc.energy {
        Energy::Free => json!({"kind": "free"}),
        Energy::Driven { target, accel } => {
            json!({"kind": "driven", "target": bits(target), "accel": bits(accel)})
        }
    };
    json!({
        "version": bits(5.0), "initial": {"position": i.position.map(bits),
        "rotation": i.rotation.map(bits), "speed": bits(i.speed)}, "constants": constants,
        "length": bits(doc.length), "initialLanes": initial_lanes, "transitions": transitions, "energy": energy,
    })
}
