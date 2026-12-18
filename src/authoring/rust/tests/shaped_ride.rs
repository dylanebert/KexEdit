#![cfg(feature = "motion")]

use kexedit_authoring::{
    FileRevision, LaneDocument, SavedRide, Value, apply_lane_batch, open_saved_ride, read_edit_ops,
    read_shaped_prescriptions, save_lane_document, serialize_edit_inverse, solve_shaped_ride,
};
use kexedit_trajectory_kernel::{
    policy::{Energy, ForceQuantity, Lane},
    publication::Verdict,
    shaped_regions::AngularSamples,
};
use serde_json::{Value as Json, json};

#[path = "support/motion.rs"]
mod motion;
use motion::compare_evaluation;

const PIN: &str = include_str!("../../../../oracle/rust-core/v5-motion-reference.jsonl");

fn pin(name: &str) -> Json {
    PIN.lines()
        .map(|line| serde_json::from_str::<Json>(line).unwrap())
        .find(|row| row["name"] == name)
        .unwrap()
}

fn shaped(text: &str) -> LaneDocument {
    let SavedRide::Shaped(document) = open_saved_ride(text).unwrap() else {
        panic!("expected v5 document");
    };
    document
}

fn apply(document: &LaneDocument, text: &str) -> (LaneDocument, String) {
    let ops = read_edit_ops(text).unwrap();
    let Value::Array(components) = ops.get(ops.root()) else {
        unreachable!()
    };
    let (document, inverse) = apply_lane_batch(document, &ops, components).unwrap();
    (document, serialize_edit_inverse(&inverse))
}

pub(crate) fn compare(case: &str) {
    let p = pin(case);
    let name = format!("v5 {case}");
    let name = name.as_str();
    let raw = p["text"].as_str().unwrap();
    let original = shaped(raw);
    let (document, inverse) = if p["edit"].is_null() {
        (original, None)
    } else {
        let (document, inverse) = apply(&original, &p["edit"].to_string());
        (document, Some((original, inverse)))
    };
    let ride = SavedRide::Shaped(document);
    let result = ride.solve().unwrap();
    compare_evaluation(name, 5, &p, &result);
    let SavedRide::Shaped(document) = ride else {
        unreachable!()
    };

    if let Some((original, inverse)) = inverse {
        let pin = motion::release_pin(5, case);
        let canonical = |doc: &LaneDocument| save_lane_document(doc, FileRevision::Stamped);
        assert_eq!(
            canonical(&original),
            pin["before"],
            "{name} original canonical bytes"
        );
        assert_eq!(
            canonical(&document),
            pin["after"],
            "{name} edited canonical bytes"
        );
        assert_eq!(inverse, pin["inverse"], "{name} inverse bytes");
        let before = SavedRide::Shaped(original).solve().unwrap();
        let (restored, _) = apply(&document, &inverse);
        assert_eq!(
            canonical(&restored),
            pin["before"],
            "{name} restored canonical bytes"
        );
        let restored = SavedRide::Shaped(restored).solve().unwrap();
        for (stage, solved) in [("original", &before), ("restored", &restored)] {
            assert!(
                matches!(solved.prefix.trajectory.verdict, Verdict::Complete),
                "{name} {stage} verdict"
            );
            assert_eq!(
                solved.prefix.trajectory.end_tick(),
                solved.prefix.length,
                "{name} {stage} end tick"
            );
        }
        let before = motion::streams(&before);
        assert_ne!(
            before.0,
            motion::streams(&result).0,
            "{name} edit did not change motion"
        );
        assert_eq!(
            motion::streams(&restored),
            before,
            "{name} restored motion bytes"
        );
    }

    // Read prescriptions independently after evaluation, including the refused tail.
    let lanes = read_shaped_prescriptions(&document).unwrap();
    for (lane, quantity, actual) in lanes.angular() {
        let expected = p["lanes"][lane.label()].as_array().unwrap();
        assert_eq!(
            actual.len(),
            expected.len(),
            "{name} {} region count",
            lane.label()
        );
        for (region, expected) in actual.iter().zip(expected) {
            let label = format!("{name} {} tick {}", lane.label(), region.start);
            assert_eq!(json!(region.start), expected["start"], "{label} start");
            assert_eq!(json!(region.end), expected["end"], "{label} end");
            assert_eq!(quantity.label(), expected["quantity"], "{label} quantity");
            match &region.prescription {
                AngularSamples::Hold(value) => {
                    assert_eq!(*value, expected["value"].as_f64().unwrap(), "{label} hold")
                }
                AngularSamples::Transition(values) => {
                    let e = expected["values"].as_array().unwrap();
                    assert_eq!(values.len(), e.len(), "{label} sample count");
                    for (i, (value, expected)) in values.iter().zip(e).enumerate() {
                        assert_eq!(
                            *value,
                            expected.as_f64().unwrap(),
                            "{label} sample offset {i}"
                        );
                    }
                }
            }
        }
    }
    let speed = lanes.speed();
    let expected = &p["lanes"]["speed"][0];
    assert_eq!(json!(speed.start), expected["start"]);
    assert_eq!(json!(speed.end), expected["end"]);
    match speed.prescription {
        Energy::Free => assert_eq!(expected["quantity"], "free"),
        Energy::Driven { target, accel } => {
            assert_eq!(expected["quantity"], "speedMps");
            assert_eq!(Some(target), expected["value"].as_f64());
            assert_eq!(Some(accel), expected["accelerationLimit"].as_f64());
        }
    }
}

#[test]
fn first_drop() {
    compare("first-drop");
}
#[test]
fn driven() {
    compare("driven");
}
#[test]
fn edited() {
    compare("edited");
}
#[test]
fn refused() {
    compare("refused");
}

#[cfg_attr(test, test)]
pub(crate) fn saved_solve_capacity_precedes_tick_zero_refusal() {
    let raw = pin("driven");
    let mut raw: Json = serde_json::from_str(raw["text"].as_str().unwrap()).unwrap();
    raw["initial"]["speed"] = json!(0);
    raw["length"] = json!(1);
    let small = open_saved_ride(&raw.to_string()).expect("compact v5 opens at length 1");
    let solved = small
        .solve()
        .expect("compact v5 returns a physical verdict at length 1");
    let trajectory = &solved.prefix.trajectory;
    let Verdict::Unsatisfiable(refusal) = &trajectory.verdict else {
        panic!("compact v5 expected a force refusal at length 1");
    };
    assert!(matches!(
        refusal.lane,
        Lane::Forces(ForceQuantity::SpeedMagnitude)
    ));
    assert_eq!((refusal.tick, refusal.need, refusal.have), (0, 5.0, 0.0));
    assert_eq!(trajectory.end_tick(), 0);
    assert!(solved.execution.is_none());

    // The kernel's layout test checks exact fit and first excess arithmetically.
    // Do not solve at exact fit: that would materialize a large intent buffer.
    let first_unsupported = 2_472_960;
    raw["length"] = json!(first_unsupported);
    let oversized = open_saved_ride(&raw.to_string())
        .expect("compact v5 opens at the first unsupported solve length");
    assert!(matches!(&oversized, SavedRide::Shaped(doc) if doc.length == first_unsupported as f64));
    assert_eq!(
        oversized.solve().err().as_deref(),
        Some("ride intents: cannot materialize 2472960 ticks"),
        "compact v5 solve at the first unsupported length must report capacity, not a physical verdict"
    );
}

#[cfg_attr(test, test)]
pub(crate) fn expansion_is_separate_from_opening() {
    let raw = pin("driven");
    let mut raw: Json = serde_json::from_str(raw["text"].as_str().unwrap()).unwrap();
    raw["length"] = json!(9_007_199_254_740_991u64);
    let document = shaped(&raw.to_string());
    assert_eq!(document.length, 9_007_199_254_740_991.0);
    assert_eq!(
        solve_shaped_ride(&document).err().unwrap(),
        "ride intents: cannot materialize 9007199254740991 ticks"
    );
    assert_eq!(
        read_shaped_prescriptions(&document).err().unwrap(),
        "ride samples: authored length exceeds the target index range"
    );
    raw["length"] = json!(u32::MAX);
    let document = shaped(&raw.to_string());
    let regions = read_shaped_prescriptions(&document).expect("holds do not expand");
    assert_eq!(regions.speed().end, u32::MAX as usize);
    assert_eq!(
        regions.resolve().err().unwrap().to_string(),
        "ride intents: cannot materialize 4294967295 ticks"
    );
    raw["length"] = json!(20_000_000);
    raw["transitions"] = json!([{ "lane":"pitch", "quantity":"normalG", "start":0, "end":20000000, "to":2, "shape":{"id":"linear", "params":null} }]);
    let document = shaped(&raw.to_string());
    assert_eq!(
        read_shaped_prescriptions(&document).err().unwrap(),
        "ride samples: cannot materialize shaped transitions"
    );
}
