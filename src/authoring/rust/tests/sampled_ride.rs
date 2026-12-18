#![cfg(feature = "motion")]

use kexedit_authoring::{
    AccelerationLimit, Lane, RegionSamples, SampledDocument, SampledPrescription, SavedRide,
    open_saved_ride, resolve_sampled_ride, solve_sampled_ride,
};
use kexedit_trajectory_kernel::{observation::StationReader, policy::Shape};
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
    let SavedRide::Sampled(doc) = open_saved_ride(p["text"].as_str().unwrap()).unwrap() else {
        panic!("expected v6 document");
    };
    doc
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
    motion::compare_intents(name, &resolve_sampled_ride(doc).unwrap(), &p["intents"]);
}

#[cfg_attr(test, test)]
pub(crate) fn seams() {
    let p = pin("seams");
    let doc = open(&p);
    samples("v6 seams", &doc, &p);
    resolved("v6 seams", &doc, &p);
    motion::compare_evaluation("v6 seams", 6, &p, &SavedRide::Sampled(doc).solve().unwrap());
}

#[cfg_attr(test, test)]
pub(crate) fn incompatible() {
    let p = pin("incompatible");
    let doc = open(&p);
    let error = p["resolutionError"].as_str().unwrap();
    assert_eq!(
        resolve_sampled_ride(&doc).err().unwrap().to_string(),
        error,
        "v6 incompatible resolution"
    );
    let ride = SavedRide::Sampled(doc);
    assert_eq!(ride.solve().err().unwrap(), error, "v6 incompatible solve");
    let SavedRide::Sampled(doc) = ride else {
        unreachable!()
    };
    samples("v6 incompatible", &doc, &p);
}

#[cfg_attr(test, test)]
pub(crate) fn refused() {
    let p = pin("refused");
    let doc = open(&p);
    resolved("v6 refused", &doc, &p);
    let ride = SavedRide::Sampled(doc);
    let solved = ride.solve().unwrap();
    let t = &solved.prefix.trajectory;
    // From station zero at 6 m/s, the drive is limited to 1.25 m/s² for
    // three ticks and 2 m/s² for one. Integrate each constant-acceleration
    // interval in closed form, then apply the trajectory's f32 packing.
    let v3 = 6.0 + 1.25 * 0.03;
    let distance =
        6.0 * 0.03 + 0.5 * 1.25 * 0.03_f64.powi(2) + v3 * 0.01 + 0.5 * 2.0 * 0.01_f64.powi(2);
    let knot = f64::from(distance as f32);
    let knot_speed = f64::from((v3 + 2.0 * 0.01) as f32);
    let observe = |offset| {
        StationReader::new(&t.rows, &t.verdict, t.constants.g, t.rate, offset)
            .unwrap()
            .read(0.0)
    };
    let at_knot = observe(knot)
        .expect("v6 refused: tick 0 displaced to last good knot (tick 4) must be covered");
    // The ending interval owns the knot. Rebase its packed roll to tick 0's
    // speed, not the refused command's roll.
    assert_eq!(at_knot.speed_mps, 6.0, "v6 refused displaced speed");
    assert_eq!(
        at_knot.roll_rad_per_second,
        f64::from(0.4_f32) * (6.0 / knot_speed),
        "v6 refused displaced roll at the last good knot"
    );
    assert!(
        observe(knot.next_up()).is_none(),
        "v6 refused: immediately beyond the last good knot must be uncovered"
    );
    // Querying neither changes the retained prefix nor the exact refusal.
    motion::compare_evaluation("v6 refused", 6, &p, &solved);
    let SavedRide::Sampled(doc) = ride else {
        unreachable!()
    };
    samples("v6 refused", &doc, &p);
}

#[cfg_attr(test, test)]
pub(crate) fn geometric_quantities_preserve_stored_values() {
    let mut raw: Json = serde_json::from_str(pin("seams")["text"].as_str().unwrap()).unwrap();
    raw["length"] = json!(1);
    raw["lanes"] = json!({
        "pitch": [{"start":0,"end":1,"quantity":"pitchRadPerMeter","values":[0.01]}],
        "yaw": [{"start":0,"end":1,"quantity":"yawRadPerMeter","values":[-0.02]}],
        "roll": [{"start":0,"end":1,"quantity":"rollRadPerMeter","values":[-0.0]}],
        "speed": [{"start":0,"end":1,"quantity":"speedMps","values":[6],"accelerationLimit":-0.0}]
    });
    let SavedRide::Sampled(doc) = open_saved_ride(&raw.to_string()).unwrap() else {
        panic!("expected v6 document");
    };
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

#[cfg_attr(test, test)]
pub(crate) fn oversized() {
    let p = pin("oversized");
    let diagnostic = open_saved_ride(p["text"].as_str().unwrap()).unwrap_err();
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
