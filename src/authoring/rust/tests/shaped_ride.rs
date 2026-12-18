#![cfg(feature = "motion")]

use kexedit_authoring::{
    Value, apply_lane_batch, open_shaped_ride, read_edit_ops, read_shaped_prescriptions,
    solve_shaped_ride,
};
use kexedit_trajectory_kernel::{
    policy::{Energy, Lane},
    publication::{Row, Verdict},
    shaped_regions::AngularSamples,
};
use serde_json::{Value as Json, json};

const PIN: &str = include_str!("../../../../oracle/rust-core/v5-motion-reference.jsonl");

fn pin(name: &str) -> Json {
    PIN.lines()
        .map(|line| serde_json::from_str::<Json>(line).unwrap())
        .find(|row| row["name"] == name)
        .unwrap()
}

fn packed<const N: usize>(
    rows: impl Iterator<Item = [f32; N]>,
    expected: &Json,
    fields: [&str; N],
    label: &str,
) {
    let expected = expected.as_array().unwrap();
    let rows: Vec<_> = rows.collect();
    assert_eq!(rows.len() * N, expected.len(), "{label}: lane count");
    for (row, (actual, expected)) in rows.iter().zip(expected.chunks_exact(N)).enumerate() {
        for ((value, expected), field) in actual.iter().zip(expected).zip(fields) {
            assert_eq!(
                *value,
                expected.as_f64().unwrap() as f32,
                "{label} row {row} {field}"
            );
        }
    }
}

fn row_lanes(r: &Row) -> [f32; 16] {
    let [x, y, z] = r.position;
    let [qx, qy, qz, qw] = r.rotation;
    let [pitch, yaw, roll] = r.omega;
    [
        x,
        y,
        z,
        r.w,
        qx,
        qy,
        qz,
        qw,
        r.speed,
        r.distance,
        pitch,
        yaw,
        roll,
        r.a,
        r.reserved[0],
        r.reserved[1],
    ]
}

fn compare(name: &str) {
    let p = pin(name);
    let document = open_shaped_ride(p["text"].as_str().unwrap()).unwrap();
    let document = if p["edit"].is_null() {
        document
    } else {
        let ops = read_edit_ops(&p["edit"].to_string()).unwrap();
        let Value::Array(components) = ops.get(ops.root()) else {
            unreachable!()
        };
        apply_lane_batch(&document, &ops, components).unwrap().0
    };
    let result = solve_shaped_ride(&document).unwrap();
    let t = &result.prefix.trajectory;
    let h = &p["header"];
    let label = format!("{name} trajectory");
    // Compare motion before comparing the echoed constants.
    packed(
        t.rows.iter().map(row_lanes),
        &p["rows"],
        [
            "x",
            "y",
            "z",
            "w",
            "qx",
            "qy",
            "qz",
            "qw",
            "speed",
            "distance",
            "pitch",
            "yaw",
            "roll",
            "acceleration",
            "reserved0",
            "reserved1",
        ],
        &label,
    );
    assert_eq!(json!(result.prefix.length), p["length"], "{name} length");
    assert_eq!(json!(t.end_tick()), h["endTick"], "{name} end tick");
    assert_eq!(json!(t.rows.len()), h["count"], "{name} count");
    assert_eq!(t.rate, h["rate"].as_f64().unwrap(), "{name} rate");
    let c = t.constants;
    let mut constants = json!({"g":c.g, "heartToCom":c.heart_to_com, "mass":c.mass, "friction":c.friction, "drag":c.drag});
    if let Some(rail) = c.heart_to_rail {
        constants["heartToRail"] = json!(rail);
    }
    for (key, value) in constants.as_object().unwrap() {
        assert_eq!(
            value.as_f64(),
            h["constants"][key].as_f64(),
            "{name} constant {key}"
        );
    }
    assert_eq!(
        c.heart_to_rail,
        h["constants"]["heartToRail"].as_f64(),
        "{name} rail"
    );
    let (reason, refusal) = match &t.verdict {
        Verdict::Complete => ("complete", false),
        Verdict::Unsatisfiable(r) => {
            let Lane::Forces(quantity) = &r.lane else {
                panic!("{name}: expected force refusal")
            };
            assert_eq!(
                r.need,
                p["refusal"]["need"].as_f64().unwrap(),
                "{name} refusal need"
            );
            assert_eq!(
                r.have,
                p["refusal"]["have"].as_f64().unwrap(),
                "{name} refusal have"
            );
            assert_eq!(json!(r.tick), p["refusal"]["tick"], "{name} refusal tick");
            assert_eq!("forces", p["refusal"]["lane"], "{name} refusal lane");
            assert_eq!(
                quantity.label(),
                p["refusal"]["quantity"],
                "{name} refusal quantity"
            );
            assert_eq!(
                "unsatisfiable", p["refusal"]["reason"],
                "{name} refusal reason"
            );
            ("unsatisfiable", true)
        }
        Verdict::Stalled(_) => panic!("{name}: unexpected stall"),
    };
    assert_eq!(reason, h["endReason"], "{name} verdict");
    assert_eq!(refusal, !p["refusal"].is_null(), "{name} refusal presence");
    let path = result.execution.as_ref().unwrap().path().unwrap();
    let ph = &p["path"]["header"];
    assert_eq!(
        json!(path.header.version),
        ph["version"],
        "{name} path version"
    );
    assert_eq!(json!(path.header.count), ph["count"], "{name} path count");
    assert_eq!(
        path.header.length,
        ph["length"].as_f64().unwrap(),
        "{name} path length"
    );
    assert_eq!(
        path.header.spacing,
        ph["spacing"].as_f64().unwrap(),
        "{name} path spacing"
    );
    packed(
        path.poses.iter().copied(),
        &p["path"]["poses"],
        ["x", "y", "z", "w", "qx", "qy", "qz", "qw"],
        &format!("{name} path"),
    );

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

#[test]
fn expansion_is_separate_from_opening() {
    let raw = pin("driven");
    let mut raw: Json = serde_json::from_str(raw["text"].as_str().unwrap()).unwrap();
    raw["length"] = json!(9_007_199_254_740_991u64);
    let document = open_shaped_ride(&raw.to_string()).unwrap();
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
    let document = open_shaped_ride(&raw.to_string()).unwrap();
    let regions = read_shaped_prescriptions(&document).expect("holds do not expand");
    assert_eq!(regions.speed().end, u32::MAX as usize);
    assert_eq!(
        regions.resolve().err().unwrap().to_string(),
        "ride intents: cannot materialize 4294967295 ticks"
    );
    raw["length"] = json!(20_000_000);
    raw["transitions"] = json!([{ "lane":"pitch", "quantity":"normalG", "start":0, "end":20000000, "to":2, "shape":{"id":"linear", "params":null} }]);
    let document = open_shaped_ride(&raw.to_string()).unwrap();
    assert_eq!(
        read_shaped_prescriptions(&document).err().unwrap(),
        "ride samples: cannot materialize shaped transitions"
    );
}
