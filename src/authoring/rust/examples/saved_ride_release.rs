//! The same assertions execute inside both release artifacts. The host only
//! invokes WASM and retrieves a panic message if an assertion traps.
#[path = "../tests/legacy_ride.rs"]
mod legacy_ride;
#[path = "../tests/sampled_ride.rs"]
mod sampled_ride;
#[path = "../tests/support/saved_samples.rs"]
mod saved_samples;
#[path = "../tests/shaped_ride.rs"]
mod shaped_ride;

use kexedit_authoring::open_saved_ride;
use kexedit_trajectory_kernel::{
    observation::{StationReader, at_tick, extrema},
    placement::{TickStations, place_asset},
    publication::Verdict,
};

// At 100 Hz, 6.25 m/s gives exactly 1/16 m per tick after packing.
const STRAIGHT: &str = r#"{
    "kex":1,"version":6,"length":10,
    "initial":{"position":[0,2,0],"rotation":[0,0,0,1],"speed":6.25},
    "constants":{"g":8,"heartToCom":0,"mass":500,"friction":0,"drag":0},
    "lanes":{
        "pitch":[{"start":0,"end":10,"quantity":"pitchRadPerSecond","values":[0,0,0,0,0,0,0,0,0,0]}],
        "yaw":[{"start":0,"end":10,"quantity":"yawRadPerSecond","values":[0,0,0,0,0,0,0,0,0,0]}],
        "roll":[{"start":0,"end":10,"quantity":"rollRadPerSecond","values":[0,0,0,0,0,0,0,0,0,0]}],
        "speed":[{"start":0,"end":10,"quantity":"speedMps","values":[6.25,6.25,6.25,6.25,6.25,6.25,6.25,6.25,6.25,6.25],"accelerationLimit":1}]
    }
}"#;

fn roll_frame(roll: f64) -> [f64; 4] {
    let (sin, cos) = (roll / 2.0).sin_cos();
    [0.0, 0.0, -sin, cos]
}

fn frame_error(q: [f64; 4], roll: f64) -> f64 {
    let r = roll_frame(roll);
    let distance = |sign: f64| {
        q.iter()
            .zip(r)
            .map(|(a, b)| (a - sign * b).powi(2))
            .sum::<f64>()
            .sqrt()
    };
    distance(1.0).min(distance(-1.0))
}

fn queries() {
    let solved = open_saved_ride(STRAIGHT).unwrap().solve().unwrap();
    let t = &solved.prefix.trajectory;
    assert!(
        matches!(t.verdict, Verdict::Complete),
        "v6 straight verdict"
    );
    assert_eq!(t.end_tick(), 10, "v6 straight end tick");
    for (tick, row) in t.rows.iter().enumerate() {
        let s = tick as f32 / 16.0;
        assert_eq!(row.distance, s, "v6 straight tick {tick} distance");
        assert_eq!(
            row.position,
            [0.0, 2.0, -s],
            "v6 straight tick {tick} position"
        );
        assert_eq!(
            row.rotation,
            [0.0, 0.0, 0.0, 1.0],
            "v6 straight tick {tick} frame"
        );
    }
    let g = t.constants.g;
    let observe = |offset| StationReader::new(&t.rows, &t.verdict, g, t.rate, offset).unwrap();
    for (offset, tick) in [(0.0, 5.0), (0.03125, 5.0), (-0.0625, 10.0)] {
        let o = observe(offset)
            .read(tick)
            .expect("v6 straight covered observation");
        assert_eq!(
            [
                o.normal,
                o.lateral,
                o.longitudinal,
                o.roll_rad_per_second,
                o.speed_mps
            ],
            [1.0, 0.0, 0.0, 0.0, 6.25],
            "v6 straight tick {tick} offset {offset} observation"
        );
    }
    for (offset, tick) in [(0.03125, 10.0), (-0.03125, 0.0), (0.0, 11.0), (0.0, 0.5)] {
        assert!(
            observe(offset).read(tick).is_none(),
            "v6 straight tick {tick} offset {offset} should be uncovered"
        );
    }
    let e = extrema(&t.rows, g).unwrap();
    for (field, range, value) in [
        ("height", e.height, 2.0),
        ("speed", e.speed, 6.25),
        ("normal", e.normal, 1.0),
        ("lateral", e.lateral, 0.0),
    ] {
        assert_eq!(
            (
                range.min.tick,
                range.min.value,
                range.max.tick,
                range.max.value
            ),
            (0, value, 0, value),
            "v6 straight tied {field} extrema"
        );
    }
    let execution = solved.execution.unwrap();
    let rows = execution.execution().ticks();
    let stations = TickStations::from_distances(rows.len(), |i| rows[i].distance);
    let path = execution.path().unwrap();
    assert_eq!(
        (path.header.length, path.header.spacing, path.header.count),
        (0.625, 0.5, 3),
        "v6 straight path header"
    );
    for (i, s) in [0.0, 0.5, 0.625].into_iter().enumerate() {
        assert_eq!(
            path.poses[i],
            [0.0, 2.0, -s, 0.0, 0.0, 0.0, 0.0, 1.0],
            "v6 straight pose {i}"
        );
    }
    // The axle pair straddles the short final interval at tick 9, and
    // extends both before the start and beyond the end at the other probes.
    for (tick, noseward, station) in [(0, -0.125, -0.125), (9, 0.0, 0.5625), (10, 0.125, 0.75)] {
        let (p, q) = place_asset(
            &path.poses,
            path.header.spacing,
            path.header.length,
            stations.station(tick, noseward),
            0.375,
            [0.25, 0.5, -0.125],
            stations.directions,
        );
        assert_eq!(
            p,
            [0.25, 2.5, -station - 0.125],
            "v6 straight tick {tick} placement position"
        );
        assert!(
            q == [0.0, 0.0, 0.0, 1.0] || q == [0.0, 0.0, 0.0, -1.0],
            "v6 straight tick {tick} placement frame"
        );
    }

    // At the second tick's ending station the previous zero roll owns the
    // query. Half a tick later the heart frame has rolled 0.005 radians.
    let rolling = STRAIGHT.replace(
        "rollRadPerSecond\",\"values\":[0,0,0,0,0,0,0,0,0,0]",
        "rollRadPerSecond\",\"values\":[0,0,1,1,1,1,1,1,1,0]",
    );
    let solved = open_saved_ride(&rolling).unwrap().solve().unwrap();
    let t = &solved.prefix.trajectory;
    let observation = |offset| {
        StationReader::new(&t.rows, &t.verdict, t.constants.g, t.rate, offset)
            .unwrap()
            .read(0.0)
            .unwrap()
    };
    assert_eq!(
        observation(0.09375).roll_rad_per_second,
        0.0,
        "v6 rolling before seam roll rate"
    );
    assert_eq!(
        observation(0.125).roll_rad_per_second,
        0.0,
        "v6 rolling exact seam roll rate"
    );
    let moved = observation(0.15625);
    assert_eq!(
        moved.roll_rad_per_second, 1.0,
        "v6 rolling after seam roll rate"
    );
    assert_eq!(moved.speed_mps, 6.25, "v6 rolling displaced speed");
    assert_eq!(moved.longitudinal, 0.0, "v6 rolling displaced longitudinal");
    // The interval starts at exactly packed identity. The station fraction
    // and speed are exact; the only inexact inputs are dt and half-angle.
    // 2^-40 allows > 4096 binary64 epsilons for the one rotation and gravity
    // projection (components <= 8, no small divisor or cancellation bound).
    for (field, actual, expected) in [
        ("lateral", moved.lateral, -0.005_f64.sin()),
        ("normal", moved.normal, 0.005_f64.cos()),
    ] {
        assert!(
            (actual - expected).abs() <= 2f64.powi(-40),
            "v6 rolling after seam {field}: expected {expected}, got {actual}"
        );
    }

    let e = extrema(&t.rows, t.constants.g).unwrap();
    // The tilted frame is held for the final tick: a last-wins extrema scan
    // would report 10 even though both force minima first occur at 9.
    assert_eq!(e.normal.min.tick, 9, "v6 rolling earliest normal minimum");
    assert_eq!(e.lateral.min.tick, 9, "v6 rolling earliest lateral minimum");
    // Gravity projection is quadratic in the quaternion components. For
    // components bounded by 1 + E and two product terms per projected axis,
    // a raw component error <= E adds at most 8E, including rounding here
    // (the specific terms are 2(wz + xy) and 1 - 2(x² + z²)).
    for tick in [9, 10] {
        assert!(
            frame_error(t.rows[tick].rotation.map(f64::from), 0.07) <= 2f64.powi(-22),
            "v6 rolling tick {tick} frame"
        );
    }
    assert!(
        (e.normal.min.value - 0.07_f64.cos()).abs() <= 2f64.powi(-19),
        "v6 rolling normal minimum value"
    );
    assert!(
        (e.lateral.min.value + 0.07_f64.sin()).abs() <= 2f64.powi(-19),
        "v6 rolling lateral minimum value"
    );

    let execution = solved.execution.unwrap();
    let path = execution.path().unwrap();
    // The axles sit exactly on the 0.5 m and 0.625 m knots. Gate each
    // packed endpoint against its closed form, then use the inventory's
    // normalized-sum bound for the midpoint of a shortest arc.
    for (i, roll) in [(1, 0.06), (2, 0.07)] {
        let q = std::array::from_fn(|c| f64::from(path.poses[i][4 + c]));
        assert!(
            frame_error(q, roll) <= 2f64.powi(-22),
            "v6 rolling pose {i} frame"
        );
    }
    let rows = execution.execution().ticks();
    let stations = TickStations::from_distances(rows.len(), |i| rows[i].distance);
    let (p, q) = place_asset(
        &path.poses,
        path.header.spacing,
        path.header.length,
        stations.station(9, 0.0),
        0.125,
        [0.25, 0.5, -0.125],
        stations.directions,
    );
    let norm = q.iter().map(|x| x * x).sum::<f64>().sqrt();
    assert!(
        frame_error(q.map(|x| x / norm), 0.065) <= 2f64.powi(-19),
        "v6 rolling placement frame"
    );
    let (sin, cos) = 0.065_f64.sin_cos();
    let expected = [
        0.25 * cos + 0.5 * sin,
        2.0 - 0.25 * sin + 0.5 * cos,
        -0.6875,
    ];
    // A unit-quaternion rotation perturbs the local offset by at most
    // 2 * frame_error * |offset|; axle positions are exact here.
    for (axis, (actual, expected)) in p.into_iter().zip(expected).enumerate() {
        assert!(
            (actual - expected).abs() <= 2f64.powi(-18),
            "v6 rolling placement axis {axis}: expected {expected}, got {actual}"
        );
    }

    let reverse = STRAIGHT.replace("6.25", "-6.25");
    let solved = open_saved_ride(&reverse).unwrap().solve().unwrap();
    let t = &solved.prefix.trajectory;
    assert_eq!(
        at_tick(&t.rows, &t.verdict, t.constants.g, 0.0)
            .unwrap()
            .speed_mps,
        -6.25,
        "v6 reverse zero-offset observation speed"
    );
    assert_eq!(
        StationReader::new(&t.rows, &t.verdict, t.constants.g, t.rate, 0.5)
            .err()
            .unwrap()
            .message(),
        "nonzero offset requires a forward traversal (nonnegative speed and strictly increasing distance)",
        "v6 reverse displaced observation diagnostic"
    );
}

fn main() {
    saved_samples::check();
    legacy_ride::handoffs();
    legacy_ride::pinned_legacy_rides();
    legacy_ride::opening_does_not_expand();
    for case in ["first-drop", "driven", "edited", "refused"] {
        shaped_ride::compare(case);
    }
    shaped_ride::saved_solve_capacity_precedes_tick_zero_refusal();
    shaped_ride::expansion_is_separate_from_opening();
    sampled_ride::seams();
    sampled_ride::incompatible();
    sampled_ride::refused();
    sampled_ride::oversized();
    sampled_ride::geometric_quantities_preserve_stored_values();
    queries();
}

#[cfg(target_arch = "wasm32")]
mod wasm {
    use std::cell::RefCell;

    thread_local! { static ERROR: RefCell<String> = const { RefCell::new(String::new()) }; }

    #[unsafe(no_mangle)]
    extern "C" fn run_saved_rides(seam_only: u32) {
        std::panic::set_hook(Box::new(|info| {
            ERROR.with(|error| *error.borrow_mut() = info.to_string())
        }));
        match seam_only {
            1 => super::sampled_ride::seams(),
            2 => super::saved_samples::check(),
            _ => super::main(),
        }
    }

    #[unsafe(no_mangle)]
    extern "C" fn saved_ride_error() -> u64 {
        ERROR.with(|error| {
            let error = error.borrow();
            ((error.len() as u64) << 32) | error.as_ptr() as u64
        })
    }
}
