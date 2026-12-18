#![cfg(feature = "motion")]

use kexedit_authoring::{SavedRide, open_saved_ride};
use kexedit_trajectory_kernel::prescriptions::{Lanes, Speed};
use serde_json::{Value as Json, json};

#[path = "support/motion.rs"]
mod motion;

const PIN: &str = include_str!("../../../../oracle/rust-core/v1-v4-motion-reference.jsonl");

fn fixtures() -> impl Iterator<Item = Json> {
    PIN.lines().map(|line| serde_json::from_str(line).unwrap())
}

fn compare_samples(name: &str, length: usize, lanes: Lanes<'_>, p: &Json) {
    assert_eq!(json!(length), p["length"], "{name} length");
    for (tick, expected) in p["samples"].as_array().unwrap().iter().enumerate() {
        let owns_tick = |start, end| (start..end).contains(&tick);
        for (i, (lane, regions)) in [
            ("pitch", lanes.pitch),
            ("yaw", lanes.yaw),
            ("roll", lanes.roll),
        ]
        .into_iter()
        .enumerate()
        {
            let label = format!("{name} {lane} sample tick {tick}");
            let region = regions
                .iter()
                .find(|r| owns_tick(r.start, r.end))
                .expect(&label);
            let (quantity, values) = region.prescription;
            assert_eq!(quantity.label(), expected[i][0], "{label} quantity");
            assert_eq!(
                Some(values.at(tick - region.start)),
                expected[i][1].as_f64(),
                "{label} value"
            );
        }
        let label = format!("{name} speed sample tick {tick}");
        let region = lanes
            .speed
            .iter()
            .find(|r| owns_tick(r.start, r.end))
            .expect(&label);
        let offset = tick - region.start;
        match region.prescription {
            Speed::Free => assert_eq!(expected[3], json!(["free"]), "{label} quantity"),
            Speed::Driven { target, accel } => {
                assert_eq!("speedMps", expected[3][0], "{label} quantity");
                assert_eq!(
                    Some(target.at(offset)),
                    expected[3][1].as_f64(),
                    "{label} target"
                );
                assert_eq!(
                    Some(accel.at(offset)),
                    expected[3][2].as_f64(),
                    "{label} limit"
                );
            }
        }
    }
    for (name, bounds) in [
        ("pitch", lanes.pitch.last().map(|r| r.end)),
        ("yaw", lanes.yaw.last().map(|r| r.end)),
        ("roll", lanes.roll.last().map(|r| r.end)),
        ("speed", lanes.speed.last().map(|r| r.end)),
    ] {
        assert_eq!(bounds, Some(length), "{name} exclusive end");
    }
}

fn compare(p: &Json) {
    let raw = p["text"].as_str().unwrap();
    // Fixture label only: some invalid inputs cannot be decoded as JSON numbers.
    let version = raw.split_once("\"version\":").unwrap().1.as_bytes()[0] - b'0';
    let name = format!("v{version} {}", p["name"].as_str().unwrap());
    let name = name.as_str();
    let opened = open_saved_ride(raw);
    if let Some(expected) = p["openError"].as_str() {
        assert_eq!(
            String::from_utf16(&opened.unwrap_err()).unwrap(),
            expected,
            "{name} opening"
        );
        return;
    }
    let opened =
        opened.unwrap_or_else(|error| panic!("{name}: {}", String::from_utf16_lossy(&error)));
    let SavedRide::Legacy(ride) = &opened else {
        panic!("{name}: expected legacy document")
    };
    let regions = ride.read_prescriptions();
    if let Some(expected) = p["sampleError"].as_str() {
        assert_eq!(regions.err().unwrap(), expected, "{name} sampling");
        assert_eq!(
            opened.solve().err().unwrap(),
            expected,
            "{name} solve ordering"
        );
        return;
    }
    let regions = regions.unwrap_or_else(|error| panic!("{name}: {error}"));
    let sample = || regions.with_lanes(|length, lanes| compare_samples(name, length, lanes, p));
    sample();
    motion::compare_intents(name, &regions.resolve().unwrap(), &p["intents"]);
    let solved = opened.solve();
    if let Some(expected) = p["evaluationError"].as_str() {
        assert_eq!(solved.err().unwrap(), expected, "{name} evaluation");
    } else {
        motion::compare_evaluation(
            name,
            u64::from(version),
            p,
            &solved.unwrap_or_else(|error| panic!("{name}: {error}")),
        );
    }
    sample();
}

#[cfg_attr(test, test)]
pub(crate) fn handoffs() {
    compare(&fixtures().find(|p| p["name"] == "v4-handoffs").unwrap());
}

#[cfg_attr(test, test)]
pub(crate) fn pinned_legacy_rides() {
    for p in fixtures().filter(|p| p["name"] != "v4-handoffs") {
        compare(&p);
    }
}

#[cfg_attr(test, test)]
pub(crate) fn opening_does_not_expand() {
    let max = 9_007_199_254_740_991u64;
    for (name, span) in [
        ("endpoint", "spans"),
        ("transitions", "spans"),
        ("stalled", "span"),
        ("v4-handoffs", "spans"),
    ] {
        let p = fixtures().find(|p| p["name"] == name).unwrap();
        let mut raw: Json = serde_json::from_str(p["text"].as_str().unwrap()).unwrap();
        let last = match &mut raw[span] {
            Json::Array(spans) => spans.last_mut().unwrap(),
            span => span,
        };
        last["end"] = json!(max);
        let opened =
            open_saved_ride(&raw.to_string()).expect("opening does not use execution limits");
        let SavedRide::Legacy(ride) = &opened else {
            unreachable!()
        };
        let intent_error = format!("ride intents: cannot materialize {max} ticks");
        assert_eq!(opened.solve().err().unwrap(), intent_error, "{name} solve");
        let sample_error = if raw["version"].as_u64().unwrap() <= 2 {
            &intent_error
        } else {
            "ride samples: authored length exceeds the target index range"
        };
        assert_eq!(
            ride.read_prescriptions().err().unwrap(),
            sample_error,
            "{name} samples"
        );
    }
}
