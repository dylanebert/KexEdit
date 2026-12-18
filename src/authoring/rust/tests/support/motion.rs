use kexedit_trajectory_kernel::{
    motion::Evaluation,
    policy::Lane,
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
}
