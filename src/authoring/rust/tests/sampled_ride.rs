#![cfg(feature = "motion")]

use kexedit_authoring::{
    AccelerationLimit, Lane, RegionSamples, SampledDocument, SampledPrescription,
    open_sampled_ride, resolve_sampled_ride, solve_sampled_ride,
};
use kexedit_trajectory_kernel::policy::{Energy, Shape};
use serde_json::{Value as Json, json};

#[path = "support/motion.rs"]
mod motion;

const PIN: &str = include_str!("../../../../oracle/rust-core/v6-motion-reference.jsonl");

fn pin(name: &str) -> Json {
    PIN.lines()
        .map(|line| serde_json::from_str::<Json>(line).unwrap())
        .find(|row| row["name"] == name)
        .unwrap()
}

fn open(p: &Json) -> SampledDocument {
    open_sampled_ride(p["text"].as_str().unwrap()).unwrap()
}

fn samples(name: &str, doc: &SampledDocument, p: &Json) {
    let expected = p["samples"].as_array().unwrap();
    assert_eq!(doc.length, expected.len() as f64, "{name} length");
    for (tick, expected) in expected.iter().enumerate() {
        for lane in Lane::ALL {
            let (quantity, value, limit) = match doc.sample(lane, tick as u64).unwrap() {
                SampledPrescription::Free => ("free", None, None),
                SampledPrescription::Angular { quantity, value } => (quantity, Some(value), None),
                SampledPrescription::Driven {
                    target,
                    acceleration_limit,
                } => ("speedMps", Some(target), Some(acceleration_limit)),
            };
            let e = &expected[lane as usize];
            let label = format!("{name} {} sample tick {tick}", lane.name());
            assert_eq!(quantity, e[0], "{label} quantity");
            assert_eq!(value, e[1].as_f64(), "{label} value");
            assert_eq!(limit, e[2].as_f64(), "{label} acceleration limit");
        }
    }
    for lane in Lane::ALL {
        assert_eq!(
            doc.sample(lane, doc.length as u64),
            None,
            "{name} exclusive end"
        );
        assert_eq!(doc.sample(lane, u64::MAX), None, "{name} far outside ride");
    }
    let speed = &doc.lanes[Lane::Speed as usize];
    assert!(matches!(
        speed[0].samples,
        RegionSamples::Driven {
            acceleration_limit: AccelerationLimit::Scalar(_),
            ..
        }
    ));
    assert!(
        matches!(&speed[1].samples, RegionSamples::Driven { acceleration_limit: AccelerationLimit::PerTick(values), .. } if values.len() == 3)
    );
}

fn resolved(name: &str, doc: &SampledDocument, p: &Json) {
    let intents = resolve_sampled_ride(doc).unwrap();
    let expected = p["intents"].as_array().unwrap();
    assert_eq!(intents.len(), expected.len(), "{name} intent count");
    for (tick, (actual, expected)) in intents.iter().zip(expected).enumerate() {
        let s = &expected["shape"];
        let (kind, actual_values, expected_values) = match actual.shape {
            Shape::Rates(omega) => ("rates", omega, [0, 1, 2].map(|i| s["omega"][i].as_f64())),
            Shape::Forces {
                normal,
                lateral,
                roll,
            } => (
                "forces",
                [normal, lateral, roll],
                ["normal", "lateral", "roll"].map(|key| s[key].as_f64()),
            ),
            Shape::Geometry(curvature) => {
                panic!("{name} resolved tick {tick}: unexpected geometry {curvature:?}")
            }
        };
        assert_eq!(kind, s["kind"], "{name} resolved tick {tick} shape kind");
        assert_eq!(
            actual_values.map(Some),
            expected_values,
            "{name} resolved tick {tick} shape values"
        );
        let e = &expected["energy"];
        match actual.energy {
            Energy::Free => assert_eq!(
                e,
                &json!({"kind":"free"}),
                "{name} resolved tick {tick} energy"
            ),
            Energy::Driven { target, accel } => {
                assert_eq!("driven", e["kind"], "{name} resolved tick {tick} energy");
                assert_eq!(
                    Some(target),
                    e["target"].as_f64(),
                    "{name} resolved tick {tick} speed target"
                );
                assert_eq!(
                    Some(accel),
                    e["accel"].as_f64(),
                    "{name} resolved tick {tick} speed acceleration limit"
                );
            }
        }
    }
}

#[test]
fn seams() {
    let p = pin("seams");
    let doc = open(&p);
    samples("seams", &doc, &p);
    resolved("seams", &doc, &p);
    motion::compare_evaluation("seams", &p, &solve_sampled_ride(&doc).unwrap());
}

#[test]
fn incompatible() {
    let p = pin("incompatible");
    let doc = open(&p);
    let error = p["resolutionError"].as_str().unwrap();
    assert_eq!(resolve_sampled_ride(&doc).err().unwrap().to_string(), error);
    assert_eq!(solve_sampled_ride(&doc).err().unwrap(), error);
    samples("incompatible", &doc, &p);
}

#[test]
fn refused() {
    let p = pin("refused");
    let doc = open(&p);
    resolved("refused", &doc, &p);
    motion::compare_evaluation("refused", &p, &solve_sampled_ride(&doc).unwrap());
    samples("refused", &doc, &p);
}

#[test]
fn geometric_quantities_preserve_stored_values() {
    let mut raw: Json = serde_json::from_str(pin("seams")["text"].as_str().unwrap()).unwrap();
    raw["length"] = json!(1);
    raw["lanes"] = json!({
        "pitch": [{"start":0,"end":1,"quantity":"pitchRadPerMeter","values":[0.01]}],
        "yaw": [{"start":0,"end":1,"quantity":"yawRadPerMeter","values":[-0.02]}],
        "roll": [{"start":0,"end":1,"quantity":"rollRadPerMeter","values":[-0.0]}],
        "speed": [{"start":0,"end":1,"quantity":"speedMps","values":[6],"accelerationLimit":-0.0}]
    });
    let doc = open_sampled_ride(&raw.to_string()).unwrap();
    let Some(SampledPrescription::Driven {
        acceleration_limit, ..
    }) = doc.sample(Lane::Speed, 0)
    else {
        panic!("expected driven speed sample");
    };
    assert_eq!(acceleration_limit.to_bits(), (-0.0f64).to_bits());
    let intents = resolve_sampled_ride(&doc).unwrap();
    let Shape::Geometry(values) = intents[0].shape else {
        panic!("expected geometric intent");
    };
    assert_eq!(
        values.map(f64::to_bits),
        [0.01, -0.02, -0.0].map(f64::to_bits)
    );
}

#[test]
fn oversized() {
    let p = pin("oversized");
    let diagnostic = open_sampled_ride(p["text"].as_str().unwrap()).unwrap_err();
    assert_eq!(String::from_utf16(&diagnostic).unwrap(), p["openError"]);

    // A tiny v6 file cannot validate as a huge ride: angular values must
    // already be present. Probe the separate materialization guard without
    // constructing huge per-tick arrays in either implementation.
    let mut doc = open(&pin("seams"));
    doc.length = 9_007_199_254_740_991.0;
    assert_eq!(
        solve_sampled_ride(&doc).err().unwrap(),
        "ride intents: cannot materialize 9007199254740991 ticks"
    );
}
