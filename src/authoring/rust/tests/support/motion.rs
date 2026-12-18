use kexedit_trajectory_kernel::{
    execution::EndReason,
    motion::Evaluation,
    observation::{at_tick, extrema},
    policy::{Energy, Intent, Lane, Shape},
    publication::{Publication, Row, Verdict},
};
use serde_json::{Value as Json, json};

const PIN: &str =
    include_str!("../../../../../oracle/rust-core/saved-ride-release-reference.jsonl");

pub fn release_pin(version: u64, name: &str) -> Json {
    PIN.lines()
        .map(|line| serde_json::from_str::<Json>(line).unwrap())
        .find(|p| p["version"] == version && p["name"] == name)
        .unwrap_or_else(|| panic!("v{version} {name}: missing release pin"))
}

const ROW_FIELDS: [&str; 16] = [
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
];

fn packed<const N: usize>(
    rows: impl Iterator<Item = [f32; N]>,
    expected: &Json,
    differences: &Json,
    fields: [&str; N],
    label: &str,
) {
    let mut expected: Vec<_> = expected
        .as_array()
        .unwrap()
        .iter()
        .map(|x| x.as_f64().unwrap() as f32)
        .collect();
    for change in differences.as_array().unwrap() {
        expected[change[0].as_u64().unwrap() as usize] = if change[1] == "-0" {
            -0.0
        } else {
            change[1].as_f64().unwrap() as f32
        };
    }
    let rows: Vec<_> = rows.collect();
    assert_eq!(rows.len() * N, expected.len(), "{label}: lane count");
    for (row, (actual, expected)) in rows.iter().zip(expected.chunks_exact(N)).enumerate() {
        for ((value, expected), field) in actual.iter().zip(expected).zip(fields) {
            assert!(
                value.to_bits() == expected.to_bits(),
                "{label} row {row} {field}: expected {expected:?} ({:08x}), got {value:?} ({:08x})",
                expected.to_bits(),
                value.to_bits()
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

#[allow(dead_code)] // Shaped fixtures pin the regions instead of resolved intents.
pub fn compare_intents(name: &str, actual: &[Intent], expected: &Json) {
    let expected = expected.as_array().unwrap();
    assert_eq!(actual.len(), expected.len(), "{name} intent count");
    for (tick, (actual, expected)) in actual.iter().zip(expected).enumerate() {
        let label = format!("{name} resolved tick {tick}");
        let shape = &expected["shape"];
        let (kind, values, expected_values) = match actual.shape {
            Shape::Rates(values) => (
                "rates",
                values,
                [0, 1, 2].map(|i| shape["omega"][i].as_f64()),
            ),
            Shape::Geometry(values) => (
                "geometry",
                values,
                [0, 1, 2].map(|i| shape["radiansPerMeter"][i].as_f64()),
            ),
            Shape::Forces {
                normal,
                lateral,
                roll,
            } => (
                "forces",
                [normal, lateral, roll],
                ["normal", "lateral", "roll"].map(|key| shape[key].as_f64()),
            ),
        };
        assert_eq!(kind, shape["kind"], "{label} shape kind");
        assert_eq!(values.map(Some), expected_values, "{label} shape values");
        let energy = &expected["energy"];
        match actual.energy {
            Energy::Free => assert_eq!(energy, &json!({"kind":"free"}), "{label} energy"),
            Energy::Driven { target, accel } => {
                assert_eq!("driven", energy["kind"], "{label} energy");
                assert_eq!(
                    Some(target),
                    energy["target"].as_f64(),
                    "{label} speed target"
                );
                assert_eq!(
                    Some(accel),
                    energy["accel"].as_f64(),
                    "{label} speed acceleration limit"
                );
            }
        }
    }
}

#[allow(dead_code)] // Only v5 edits have an undo.
pub fn streams(result: &Evaluation) -> (Vec<u32>, Vec<u32>, Vec<u32>) {
    let ticks = |rows: &[Row]| {
        rows.iter()
            .flat_map(|row| row_lanes(row).map(f32::to_bits))
            .collect()
    };
    let execution = result.execution.as_ref().unwrap();
    (
        ticks(&result.prefix.trajectory.rows),
        ticks(execution.execution().ticks()),
        execution
            .path()
            .unwrap()
            .poses
            .iter()
            .flat_map(|pose| pose.map(f32::to_bits))
            .collect(),
    )
}

pub fn compare_evaluation(name: &str, version: u64, p: &Json, result: &Evaluation) {
    let pin = release_pin(version, p["name"].as_str().unwrap());
    let t = &result.prefix.trajectory;
    let h = &p["header"];
    let label = format!("{name} trajectory");
    // Compare motion before comparing the echoed constants.
    packed(
        t.rows.iter().map(row_lanes),
        &p["rows"],
        &pin["policy"],
        ROW_FIELDS,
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
    let (reason, end_reason, refusal) = match &t.verdict {
        Verdict::Complete => ("complete", EndReason::Complete, None),
        Verdict::Unsatisfiable(r) => ("unsatisfiable", EndReason::Unsatisfiable, Some(r)),
        Verdict::Stalled(r) => ("stalled", EndReason::Stalled, Some(r)),
    };
    assert_eq!(reason, h["endReason"], "{name} verdict");
    let expected = &p["refusal"];
    assert_eq!(
        refusal.is_some(),
        !expected.is_null(),
        "{name} refusal presence"
    );
    if let Some(r) = refusal {
        let (lane, quantity) = match &r.lane {
            Lane::Forces(quantity) => ("forces", Some(quantity.label())),
            Lane::Energy => ("energy", None),
        };
        assert_eq!(reason, expected["reason"], "{name} refusal reason");
        assert_eq!(json!(r.tick), expected["tick"], "{name} refusal tick");
        assert_eq!(lane, expected["lane"], "{name} refusal lane");
        assert_eq!(
            quantity,
            expected["quantity"].as_str(),
            "{name} refusal quantity"
        );
        assert_eq!(
            r.need.to_bits(),
            expected["need"].as_f64().unwrap().to_bits(),
            "{name} refusal need"
        );
        assert_eq!(
            r.have.to_bits(),
            expected["have"].as_f64().unwrap().to_bits(),
            "{name} refusal have"
        );
    }
    compare_queries(name, t, &pin);
    assert_eq!(
        result.execution.is_none(),
        p["path"].is_null(),
        "{name} path presence"
    );
    let Some(execution) = &result.execution else {
        return;
    };
    let march = execution.execution();
    assert_eq!(march.end_reason(), end_reason, "{name} execution verdict");
    assert_eq!(march.end_tick(), t.end_tick(), "{name} execution end tick");
    packed(
        march.ticks().iter().map(row_lanes),
        &p["rows"],
        &pin["execution"],
        ROW_FIELDS,
        &format!("{name} execution"),
    );
    let path = execution.path().unwrap();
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
        &pin["path"],
        ["x", "y", "z", "w", "qx", "qy", "qz", "qw"],
        &format!("{name} path"),
    );
}

fn compare_queries(name: &str, t: &Publication, pin: &Json) {
    let g = t.constants.g;
    let value = |tick: usize, field: &str, actual: f64, expected: &Json, force: bool| {
        let expected = expected.as_f64().unwrap();
        let label = format!("{name} tick {tick} {field}");
        if !force {
            assert_eq!(actual, expected, "{label}");
            return;
        }
        // Both use the bit-matched packed inputs. In g units the gravity
        // projection terms have absolute sum < 16 (unit quaternion, one
        // nonzero axis). Bounding the < 32 rounded operations on each side
        // by a binary64 epsilon times the absolute-term sum allows 64 eps.
        let row = &t.rows[tick];
        let scale = 16.0
            + (f64::from(row.a).abs()
                + f64::from(row.speed).abs()
                    * (f64::from(row.omega[0]).abs() + f64::from(row.omega[1]).abs()))
                / g;
        assert!(
            (actual - expected).abs() <= 64.0 * f64::EPSILON * scale,
            "{label}: expected {expected}, got {actual}"
        );
    };
    for query in pin["observations"].as_array().unwrap() {
        let tick = query["tick"].as_u64().unwrap() as usize;
        let expected = &query["value"];
        let actual = at_tick(&t.rows, &t.verdict, g, tick as f64);
        assert_eq!(
            actual.is_none(),
            expected.is_null(),
            "{name} tick {tick} observation presence"
        );
        if let Some(o) = actual {
            for (field, actual, force) in [
                ("normal", o.normal, true),
                ("lateral", o.lateral, true),
                ("longitudinal", o.longitudinal, true),
                ("rollRadPerSecond", o.roll_rad_per_second, false),
                ("speedMps", o.speed_mps, false),
            ] {
                value(tick, field, actual, &expected[field], force);
            }
        }
    }
    let e = extrema(&t.rows, g).unwrap();
    for (field, range, force) in [
        ("height", e.height, false),
        ("speed", e.speed, false),
        ("normal", e.normal, true),
        ("lateral", e.lateral, true),
    ] {
        for (bound, sample) in [("min", range.min), ("max", range.max)] {
            let expected = &pin["extremes"][field][bound];
            let label = format!("{field} {bound} extremum");
            assert_eq!(json!(sample.tick), expected["tick"], "{name} {label} tick");
            value(sample.tick, &label, sample.value, &expected["value"], force);
        }
    }
}
