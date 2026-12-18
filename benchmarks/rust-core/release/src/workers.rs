use super::{LONG, ROWS, SHORT, completed, fresh, state_bits, tick_bits};

// Canonical little-endian result: field lengths are implied by the counts.
// No struct padding, pointers, or allocator state crosses a worker boundary.
fn solve(id: usize) -> Vec<u8> {
    let case = (id + id / 4) % 4;
    let (text, length) = if case < 2 {
        (SHORT[case], 650)
    } else {
        (LONG[case - 2], ROWS)
    };
    let result = fresh(text).unwrap();
    let ride = completed(&result, length);
    let execution = ride.execution();
    let path = ride.raw_path().unwrap();
    let mut bytes = Vec::with_capacity(
        36 + execution.ticks().len() * 64
            + execution.checkpoints().len() * 72
            + path.poses.len() * 32,
    );
    for count in [
        execution.ticks().len(),
        path.poses.len(),
        execution.checkpoints().len(),
    ] {
        bytes.extend((count as u32).to_le_bytes());
    }
    for row in execution.ticks() {
        for bits in tick_bits(row) {
            bytes.extend(bits.to_le_bytes());
        }
    }
    for state in execution.checkpoints() {
        for bits in state_bits(state) {
            bytes.extend(bits.to_le_bytes());
        }
    }
    let h = &path.header;
    bytes.extend(h.version.to_le_bytes());
    bytes.extend((h.count as u32).to_le_bytes());
    bytes.extend(h.spacing.to_le_bytes());
    bytes.extend(h.length.to_le_bytes());
    for pose in &path.poses {
        for value in pose {
            bytes.extend(value.to_le_bytes());
        }
    }
    bytes
}

#[cfg(target_arch = "wasm32")]
mod wasm {
    use std::cell::RefCell;
    thread_local! {
        static RESULT: RefCell<Vec<u8>> = const { RefCell::new(Vec::new()) };
    }

    #[unsafe(no_mangle)]
    extern "C" fn worker_solve(id: usize) -> u64 {
        RESULT.with_borrow_mut(|bytes| {
            *bytes = super::solve(id);
            ((bytes.len() as u64) << 32) | bytes.as_ptr() as u64
        })
    }
}

#[cfg(not(target_arch = "wasm32"))]
mod threads {
    use super::solve;
    use std::{io, sync::mpsc, thread, time::Instant};

    const LANES: usize = 4;
    const JOBS: usize = 16;
    type Results = Vec<(usize, Vec<u8>)>;
    type Reply = mpsc::Receiver<(Results, f64)>;

    struct Worker {
        send: Option<mpsc::Sender<Vec<usize>>>,
        receive: Reply,
        thread: Option<thread::JoinHandle<()>>,
    }

    impl Worker {
        fn start(corrupt: bool) -> io::Result<Self> {
            let (send, jobs) = mpsc::channel::<Vec<usize>>();
            let (done, receive) = mpsc::channel();
            let (ready, ack) = mpsc::channel();
            let thread = thread::Builder::new().spawn(move || {
                ready.send(()).unwrap();
                for ids in jobs {
                    let start = Instant::now();
                    let results = ids
                        .into_iter()
                        .map(|id| {
                            let mut bytes = solve(id);
                            if corrupt && id == 1 {
                                bytes[44] ^= 1;
                            }
                            (id, bytes)
                        })
                        .collect();
                    if done.send((results, ms(start))).is_err() {
                        break;
                    }
                }
            })?;
            ack.recv().unwrap();
            Ok(Self {
                send: Some(send),
                receive,
                thread: Some(thread),
            })
        }
    }

    impl Drop for Worker {
        fn drop(&mut self) {
            self.send.take();
            self.thread.take().unwrap().join().unwrap();
        }
    }

    fn ms(start: Instant) -> f64 {
        start.elapsed().as_secs_f64() * 1000.0
    }

    fn batch(pool: &[Worker]) -> (Results, f64, f64) {
        let start = Instant::now();
        let (mut results, compute) = if pool.is_empty() {
            let results = (0..JOBS).map(|id| (id, solve(id))).collect();
            (results, ms(start))
        } else {
            for (lane, worker) in pool.iter().enumerate() {
                worker
                    .send
                    .as_ref()
                    .unwrap()
                    .send((lane..JOBS).step_by(pool.len()).collect())
                    .unwrap();
            }
            let mut results = Vec::with_capacity(JOBS);
            let mut longest: f64 = 0.0;
            for worker in pool {
                let (lane, compute) = worker.receive.recv().unwrap();
                longest = longest.max(compute);
                results.extend(lane);
            }
            (results, longest)
        };
        results.sort_unstable_by_key(|(id, _)| *id);
        (results, ms(start), compute)
    }

    fn verify(actual: &Results, baseline: &Results) {
        assert_eq!(actual.len(), baseline.len(), "job count");
        for (index, ((id, bytes), (_, expected))) in actual.iter().zip(baseline).enumerate() {
            assert_eq!(*id, index, "job order");
            assert_eq!(bytes.len(), expected.len(), "job {id}: byte length");
            if let Some(offset) = bytes.iter().zip(expected).position(|(a, b)| a != b) {
                let ticks = u32::from_le_bytes(expected[..4].try_into().unwrap()) as usize;
                let checkpoints = u32::from_le_bytes(expected[8..12].try_into().unwrap()) as usize;
                let tick_end = 12 + ticks * 64;
                let checkpoint_end = tick_end + checkpoints * 72;
                let field = match offset {
                    0..4 => "tick count",
                    4..8 => "pose count",
                    8..12 => "checkpoint count",
                    n if n < tick_end && (n - 12) % 64 / 4 == 8 => "tick speed",
                    n if n < tick_end => "tick rows",
                    n if n < checkpoint_end => "checkpoints",
                    n if n < checkpoint_end + 24 => "path header",
                    _ => "poses",
                };
                panic!("job {id}: {field} differs at byte {offset}");
            }
        }
    }

    pub fn native() {
        let corrupt = std::env::var_os("KEX_BENCH_CORRUPT").is_some();
        let fallback = std::env::var_os("KEX_BENCH_EXPECT_FALLBACK").is_some();
        let (baseline, single_first, _) = batch(&[]);
        let start = Instant::now();
        let pool = if thread::available_parallelism().map_or(1, |n| n.get()) >= LANES {
            (0..LANES)
                .map(|_| Worker::start(corrupt))
                .collect::<io::Result<Vec<_>>>()
                .unwrap_or_else(|error| {
                    eprintln!("worker startup failed: {error}; using single");
                    Vec::new()
                })
        } else {
            Vec::new()
        };
        let startup = ms(start);
        assert_eq!(pool.is_empty(), fallback, "unexpected native worker route");
        let (first, cold, _) = batch(&pool);
        verify(&first, &baseline);
        let bytes: usize = first.iter().map(|(_, bytes)| bytes.len()).sum();
        println!(
            "native lanes={} jobs={JOBS} output_bytes={bytes} startup_ms={startup:.3} single_first_ms={single_first:.3} first_batch_ms={cold:.3}",
            pool.len()
        );
        let mut single_times = Vec::new();
        let mut route_times = Vec::new();
        let mut residuals = Vec::new();
        for round in 0..if fallback { 1 } else { 9 } {
            for single in [round % 2 == 0, round % 2 != 0] {
                let (result, wall, compute) = batch(if single { &[] } else { &pool });
                verify(&result, &baseline);
                if single {
                    single_times.push(wall);
                } else {
                    route_times.push(wall);
                    residuals.push(wall - compute);
                }
            }
        }
        println!(
            "native single_ms={single_times:.3?} route_ms={route_times:.3?} dispatch_handoff_residual_ms={residuals:.3?}"
        );
    }
}

#[cfg(not(target_arch = "wasm32"))]
pub use threads::native;
