use kexedit_trajectory_kernel::{
    motion::Evaluation,
    policy::{Energy, Intent, Lane, Shape},
    publication::{Row, Verdict},
};
use serde_json::{Value as Json, json};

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

pub fn compare_evaluation(name: &str, p: &Json, result: &Evaluation) {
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
        Verdict::Complete => ("complete", None),
        Verdict::Unsatisfiable(r) => ("unsatisfiable", Some(r)),
        Verdict::Stalled(r) => ("stalled", Some(r)),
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
            Some(r.need),
            expected["need"].as_f64(),
            "{name} refusal need"
        );
        assert_eq!(
            Some(r.have),
            expected["have"].as_f64(),
            "{name} refusal have"
        );
    }
    assert_eq!(
        result.execution.is_none(),
        p["path"].is_null(),
        "{name} path presence"
    );
    let Some(execution) = &result.execution else {
        return;
    };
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
        ["x", "y", "z", "w", "qx", "qy", "qz", "qw"],
        &format!("{name} path"),
    );
}
