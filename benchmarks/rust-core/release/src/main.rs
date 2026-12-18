use kexedit_authoring::open_saved_ride;
use kexedit_trajectory_kernel::{
    Input, State,
    execution::{EndReason, Execution},
    motion::Evaluation,
    path_execution::{PassResult, PathExecution},
    publication::{Row, Verdict},
};
use std::{hint::black_box, num::NonZeroUsize};

mod workers;

const CHUNK: usize = 1024;
const ROWS: usize = 5000;
const SHORT: [&str; 2] = [
    include_str!(concat!(env!("KEX_BENCH_FIXTURES"), "/short.kex")),
    include_str!(concat!(env!("KEX_BENCH_FIXTURES"), "/short-edited.kex")),
];
const LONG: [&str; 2] = [
    include_str!(concat!(env!("KEX_BENCH_FIXTURES"), "/long.kex")),
    include_str!(concat!(env!("KEX_BENCH_FIXTURES"), "/long-edited.kex")),
];
const CASES: [&str; 7] = [
    "short-full",
    "short-edited-full",
    "short-incremental",
    "long-full",
    "long-edited-full",
    "long-incremental",
    "long-direct",
];

enum Work {
    Full {
        text: &'static str,
        length: usize,
        output: Option<Result<Evaluation, String>>,
    },
    Edit {
        ride: PathExecution,
        row: usize,
        restart: usize,
        suffix: [Vec<Input>; 2],
        generation: u64,
        output: Option<Result<PassResult, String>>,
    },
}

fn fresh(text: &str) -> Result<Evaluation, String> {
    open_saved_ride(text)
        .map_err(|codes| format!("open: {codes:?}"))?
        .solve()
}

fn completed(result: &Evaluation, length: usize) -> &PathExecution {
    let trajectory = &result.prefix.trajectory;
    assert_eq!(result.prefix.length, length);
    assert!(matches!(trajectory.verdict, Verdict::Complete));
    assert_eq!(trajectory.end_tick(), length);
    assert_eq!(trajectory.inputs.len(), length);
    let ride = result.execution.as_ref().expect("full execution");
    assert_eq!(ride.execution().end_tick(), length);
    assert_eq!(ride.execution().end_reason(), EndReason::Complete);
    assert_eq!(ride.execution().ticks().len(), length + 1);
    // Also called inside the worker clock; keep its publication read raw.
    let path = ride.raw_path().unwrap();
    assert_eq!(path.generation, 1);
    assert_eq!(path.header.count, path.poses.len());
    assert!(!path.poses.is_empty());
    ride
}

impl Work {
    fn full(text: &'static str, length: usize) -> Self {
        Self::Full {
            text,
            length,
            output: None,
        }
    }

    fn edit(ride: PathExecution, row: usize, restart: usize, suffix: [Vec<Input>; 2]) -> Self {
        Self::Edit {
            ride,
            row,
            restart,
            suffix,
            generation: 1,
            output: None,
        }
    }

    // The only timed method. Each caller starts with an empty output slot;
    // result checking and disposal run after the clock stops.
    fn step(&mut self, side: usize) {
        match self {
            Self::Full { text, output, .. } => *output = Some(fresh(black_box(text))),
            Self::Edit {
                ride,
                row,
                suffix,
                output,
                ..
            } => {
                *output = Some(
                    ride.execution_mut()
                        .edit_inputs(*row, black_box(&suffix[side]))
                        .and_then(|()| ride.pass()),
                );
            }
        }
        black_box(self);
    }

    fn finish(&mut self, label: &str) {
        match self {
            Self::Full { length, output, .. } => {
                let result = output
                    .take()
                    .unwrap()
                    .unwrap_or_else(|err| panic!("{label}: {err}"));
                completed(&result, *length);
            }
            Self::Edit {
                restart,
                generation,
                output,
                ..
            } => {
                let pass = output
                    .take()
                    .unwrap()
                    .unwrap_or_else(|err| panic!("{label}: {err}"));
                *generation += 1;
                assert_eq!(pass.generation, *generation, "{label}: generation");
                assert_eq!(pass.restart, *restart, "{label}: restart");
            }
        }
    }

    fn ride(&self) -> &PathExecution {
        match self {
            Self::Full { output, length, .. } => {
                completed(output.as_ref().unwrap().as_ref().unwrap(), *length)
            }
            Self::Edit { ride, .. } => ride,
        }
    }
}

fn input_bits(input: Input) -> [u64; 4] {
    let [x, y, z] = input.omega;
    [x, y, z, input.a].map(f64::to_bits)
}

fn document_edit(texts: [&str; 2], length: usize, row: usize, restart: usize) -> Work {
    let [base, edit] = texts.map(|text| fresh(text).unwrap());
    completed(&base, length);
    completed(&edit, length);
    let [a, b] = [&base, &edit].map(|r| &r.prefix.trajectory.inputs);
    assert_eq!(
        a.iter()
            .zip(b)
            .position(|(&a, &b)| input_bits(a) != input_bits(b)),
        Some(row),
        "{length} ticks: first changed accepted row"
    );
    let suffix = [a[row..].to_vec(), b[row..].to_vec()];
    Work::edit(base.execution.unwrap(), row, restart, suffix)
}

fn direct_source() -> (State, Vec<Input>, [Input; 2]) {
    let mut f = include_bytes!(concat!(env!("KEX_BENCH_FIXTURES"), "/direct.bin"))
        .chunks_exact(8)
        .map(|bytes| f64::from_le_bytes(bytes.try_into().unwrap()));
    let initial = State {
        position: std::array::from_fn(|_| f.next().unwrap()),
        rotation: std::array::from_fn(|_| f.next().unwrap()),
        speed: f.next().unwrap(),
        distance: f.next().unwrap(),
    };
    let mut input = || Input {
        omega: std::array::from_fn(|_| f.next().unwrap()),
        a: f.next().unwrap(),
    };
    let rows = (0..ROWS).map(|_| input()).collect();
    let replacements = [input(), input()];
    assert!(f.next().is_none());
    (initial, rows, replacements)
}

fn direct_ride(initial: State, rows: &[Input]) -> PathExecution {
    let mut execution = Execution::new(
        (ROWS + 1).next_multiple_of(CHUNK),
        NonZeroUsize::new(CHUNK).unwrap(),
        1.0 / 100.0,
    );
    execution.set_initial(initial);
    execution
        .set_inputs(rows, EndReason::Complete, ROWS as f64)
        .unwrap();
    let mut ride = PathExecution::new(execution, 4 * CHUNK, 0.5);
    ride.pass().unwrap();
    ride
}

fn prepare(case: usize) -> Work {
    match case {
        0 | 1 => Work::full(SHORT[case], 650),
        2 => document_edit(SHORT, 650, 325, 0),
        3 | 4 => Work::full(LONG[case - 3], ROWS),
        5 => document_edit(LONG, ROWS, 3500, 3),
        6 => {
            let (initial, rows, [edit, _]) = direct_source();
            Work::edit(
                direct_ride(initial, &rows),
                3500,
                3,
                [vec![rows[3500]], vec![edit]],
            )
        }
        _ => unreachable!("invalid case index"),
    }
}

fn tick_bits(row: &Row) -> [u32; 16] {
    let Row {
        position: [x, y, z],
        w,
        rotation: [qx, qy, qz, qw],
        speed,
        distance,
        omega: [pitch, yaw, roll],
        a,
        reserved: [r, s],
    } = *row;
    [
        x, y, z, w, qx, qy, qz, qw, speed, distance, pitch, yaw, roll, a, r, s,
    ]
    .map(f32::to_bits)
}

fn state_bits(state: &State) -> [u64; 9] {
    let State {
        position: [x, y, z],
        rotation: [qx, qy, qz, qw],
        speed,
        distance,
    } = *state;
    [x, y, z, qx, qy, qz, qw, speed, distance].map(f64::to_bits)
}

fn same_rows<T, U: Eq + std::fmt::Debug>(
    a: &[T],
    b: &[T],
    bits: impl Fn(&T) -> U,
    label: &str,
    field: &str,
) {
    assert_eq!(a.len(), b.len(), "{label}: {field} count");
    for (i, (a, b)) in a.iter().zip(b).enumerate() {
        assert_eq!(
            bits(a),
            bits(b),
            "{label}: {field} {i} differs from fresh bytes"
        );
    }
}

fn same_output(a: &PathExecution, b: &PathExecution, label: &str) {
    let (x, y) = (a.execution(), b.execution());
    assert_eq!(
        (x.count(), x.end_tick(), x.end_reason()),
        (y.count(), y.end_tick(), y.end_reason()),
        "{label}: tick header"
    );
    same_rows(x.ticks(), y.ticks(), tick_bits, label, "tick");
    same_rows(
        x.checkpoints(),
        y.checkpoints(),
        state_bits,
        label,
        "checkpoint",
    );
    let (x, y) = (a.path().unwrap(), b.path().unwrap());
    let header = |p: &kexedit_trajectory_kernel::path_execution::PublishedPath| {
        let h = &p.header;
        (h.version, h.count, h.spacing.to_bits(), h.length.to_bits())
    };
    assert_eq!(header(x), header(y), "{label}: path header");
    same_rows(&x.poses, &y.poses, |v| v.map(f32::to_bits), label, "pose");
}

fn changed(a: &PathExecution, b: &PathExecution, label: &str) {
    let poses = |p: &PathExecution| {
        p.path()
            .unwrap()
            .poses
            .iter()
            .map(|v| v.map(f32::to_bits))
            .collect::<Vec<_>>()
    };
    assert!(
        poses(a) != poses(b),
        "{label}: no-op, published poses did not change"
    );
}

fn check_edit(
    mut work: Work,
    base: &PathExecution,
    edit: &PathExecution,
    label: &str,
    no_op: bool,
) {
    work.step(usize::from(!no_op));
    work.finish(label);
    changed(base, work.ride(), label);
    same_output(work.ride(), edit, label);
    work.step(0);
    let label = format!("{label} restore");
    work.finish(&label);
    same_output(work.ride(), base, &label);
}

fn check(no_op: bool) {
    for (base, label) in [(0, "short"), (3, "long")] {
        let mut full = prepare(base);
        let mut edited = prepare(base + 1);
        full.step(1);
        edited.step(1);
        changed(full.ride(), edited.ride(), &format!("{label} fresh edit"));
        check_edit(
            prepare(base + 2),
            full.ride(),
            edited.ride(),
            &format!("{label} incremental edit"),
            no_op,
        );
    }
    let (initial, mut rows, [late, boundary]) = direct_source();
    let base = direct_ride(initial, &rows);
    for (row, restart, replacement) in [(3500, 3, late), (2047, 1, boundary)] {
        let original = rows[row];
        let work = if row == 3500 {
            prepare(6)
        } else {
            Work::edit(
                direct_ride(initial, &rows),
                row,
                restart,
                [vec![original], vec![replacement]],
            )
        };
        rows[row] = replacement;
        let edit = direct_ride(initial, &rows);
        rows[row] = original;
        check_edit(work, &base, &edit, &format!("direct row {row}"), false);
    }
}

#[cfg(not(target_arch = "wasm32"))]
fn measure(case: usize) {
    use std::time::Instant;
    const WARMUP: usize = 60;
    const COUNT: usize = 240;
    let name = CASES[case];
    let mut work = prepare(case);
    let mut timed = |i| {
        let start = Instant::now();
        work.step(1 - i % 2);
        let ms = start.elapsed().as_secs_f64() * 1000.0;
        work.finish(name);
        ms
    };
    for i in 0..WARMUP {
        timed(i);
    }
    let mut samples = [0.0; COUNT];
    let start = Instant::now();
    for (i, sample) in samples.iter_mut().enumerate() {
        *sample = timed(i);
    }
    let ops_per_sec = COUNT as f64 / start.elapsed().as_secs_f64();
    samples.sort_unstable_by(f64::total_cmp);
    let rss = std::fs::read_to_string("/proc/self/status").unwrap();
    let peak_rss_kib: u64 = rss
        .lines()
        .find_map(|line| line.strip_prefix("VmHWM:"))
        .and_then(|line| line.split_whitespace().next())
        .expect("Linux process high-water RSS")
        .parse()
        .unwrap();
    println!(
        r#"{{"target":"native","name":"{name}","warmup":{WARMUP},"count":{COUNT},"p50Ms":{},"p95Ms":{},"opsPerSec":{ops_per_sec},"peakRssKiB":{peak_rss_kib}}}"#,
        samples[COUNT.div_ceil(2) - 1],
        samples[(95 * COUNT).div_ceil(100) - 1],
    );
}

#[cfg(not(target_arch = "wasm32"))]
fn main() {
    let args: Vec<String> = std::env::args().skip(1).collect();
    match args.as_slice() {
        [mode] if mode == "check" => check(false),
        [mode] if mode == "check-no-op" => check(true),
        [mode] if mode == "workers" => workers::native(),
        [mode, name] if mode == "sample" => {
            let mut work = prepare(
                CASES
                    .iter()
                    .position(|case| case == name)
                    .expect("unknown case"),
            );
            let start = std::time::Instant::now();
            work.step(1);
            let elapsed = start.elapsed();
            work.finish(name);
            println!(
                r#"{{"target":"native","case":"{name}","count":1,"elapsedMs":{}}}"#,
                elapsed.as_secs_f64() * 1000.0
            );
        }
        [mode, name] if mode == "measure" => measure(
            CASES
                .iter()
                .position(|case| case == name)
                .expect("unknown case"),
        ),
        _ => panic!("expected check, check-no-op, sample CASE, measure CASE or workers"),
    }
}

#[cfg(target_arch = "wasm32")]
fn main() {}

#[cfg(target_arch = "wasm32")]
mod wasm {
    use super::*;
    use std::cell::RefCell;

    thread_local! {
        static WORK: RefCell<Option<Work>> = const { RefCell::new(None) };
        static ERROR: RefCell<String> = const { RefCell::new(String::new()) };
    }

    #[unsafe(no_mangle)]
    extern "C" fn init() {
        std::panic::set_hook(Box::new(|info| {
            ERROR.with_borrow_mut(|error| *error = info.to_string())
        }));
    }

    #[unsafe(no_mangle)]
    extern "C" fn diagnostic() -> u64 {
        ERROR.with_borrow(|error| ((error.len() as u64) << 32) | error.as_ptr() as u64)
    }

    #[unsafe(no_mangle)]
    extern "C" fn verify(no_op: u32) {
        check(no_op != 0);
    }

    #[unsafe(no_mangle)]
    extern "C" fn setup(case: usize) {
        WORK.with_borrow_mut(|work| *work = Some(prepare(case)));
    }

    #[unsafe(no_mangle)]
    extern "C" fn step(side: usize) {
        WORK.with_borrow_mut(|work| work.as_mut().unwrap().step(side));
    }

    #[unsafe(no_mangle)]
    extern "C" fn finish(case: usize) {
        WORK.with_borrow_mut(|work| work.as_mut().unwrap().finish(CASES[case]));
    }
}
