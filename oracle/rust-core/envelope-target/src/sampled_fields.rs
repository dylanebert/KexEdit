use kexedit_authoring::{AccelerationLimit, Lane, RegionSamples, SampledDocument};
use serde_json::{Value, json};

fn bits(n: f64) -> String {
    format!("{:016x}", n.to_bits())
}

pub fn encode(doc: &SampledDocument) -> Value {
    let i = &doc.state.initial;
    let c = &doc.state.constants;
    let mut constants = json!({
        "g": bits(c.g), "heartToCom": bits(c.heart_to_com), "mass": bits(c.mass),
        "friction": bits(c.friction), "drag": bits(c.drag),
    });
    if let Some(offset) = c.heart_to_rail {
        constants["heartToRail"] = json!(bits(offset));
    }
    let values_bits = |values: &[f64]| values.iter().copied().map(bits).collect::<Vec<_>>();
    let lanes: serde_json::Map<_, _> = Lane::ALL
        .into_iter()
        .zip(&doc.lanes)
        .map(|(lane, regions)| {
            let regions = regions
                .iter()
                .map(|region| {
                    let mut fields = json!({"start": bits(region.start), "end": bits(region.end)});
                    match &region.samples {
                        RegionSamples::Free => fields["quantity"] = json!("free"),
                        RegionSamples::Values { quantity, values } => {
                            fields["quantity"] = json!(quantity);
                            fields["values"] = json!(values_bits(values));
                        }
                        RegionSamples::Driven {
                            values,
                            acceleration_limit,
                        } => {
                            fields["quantity"] = json!("speedMps");
                            fields["values"] = json!(values_bits(values));
                            fields["accelerationLimit"] = match acceleration_limit {
                                AccelerationLimit::Scalar(n) => json!(bits(*n)),
                                AccelerationLimit::PerTick(values) => json!(values_bits(values)),
                            };
                        }
                    }
                    fields
                })
                .collect();
            (lane.name().into(), Value::Array(regions))
        })
        .collect();
    json!({
        "version": bits(6.0), "initial": {"position": i.position.map(bits),
        "rotation": i.rotation.map(bits), "speed": bits(i.speed)}, "constants": constants,
        "length": bits(doc.length), "lanes": lanes,
    })
}
