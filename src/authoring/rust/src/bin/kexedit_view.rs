//! Standalone saved-ride viewer binding. The browser supplies the module bytes.

fn main() {}

#[cfg(target_arch = "wasm32")]
mod binding {
    use kexedit_authoring::open_saved_ride;
    use kexedit_trajectory_kernel::{
        motion::Evaluation,
        path_execution::PublishedPath,
        policy::Lane,
        publication::{Row, VERSION, Verdict},
    };
    use serde_json::{Value, json};

    struct Published {
        header: Vec<u8>,
        solved: Evaluation,
    }

    impl Published {
        fn ticks(&self) -> &[Row] {
            self.solved.execution.as_ref().map_or_else(
                || self.solved.prefix.trajectory.rows.as_slice(),
                |execution| execution.execution().ticks(),
            )
        }
    }

    fn path_header(path: &PublishedPath) -> Value {
        let h = &path.header;
        json!({"generation": path.generation, "header": {
            "version": h.version, "count": h.count, "spacing": h.spacing,
            "length": h.length, "aux": [],
        }})
    }

    fn publish(input: &[u8]) -> Result<Published, Vec<u16>> {
        let diagnostic = |message: &str| message.encode_utf16().collect::<Vec<_>>();
        let text =
            std::str::from_utf8(input).map_err(|_| diagnostic("ride text: expected UTF-8"))?;
        let saved = open_saved_ride(text)?;
        let version = saved.version() as u8;
        let solved = saved.solve().map_err(|error| diagnostic(&error))?;
        let t = &solved.prefix.trajectory;
        let (reason, refusal) = match &t.verdict {
            Verdict::Complete => ("complete", None),
            Verdict::Stalled(r) => ("stalled", Some(r)),
            Verdict::Unsatisfiable(r) => ("unsatisfiable", Some(r)),
        };
        let refusal = refusal.map(|r| {
            let mut value = json!({"reason": reason, "tick": r.tick,
                // JSON numbers cannot carry nonfinite refusal values. Rust's
                // round-tripping spelling also preserves the sign of zero.
                "need": format!("{:?}", r.need), "have": format!("{:?}", r.have),
            });
            match &r.lane {
                Lane::Forces(quantity) => {
                    value["lane"] = json!("forces");
                    value["quantity"] = json!(quantity.label());
                }
                Lane::Energy => value["lane"] = json!("energy"),
            }
            value
        });
        let path = solved
            .execution
            .as_ref()
            .map(|execution| {
                execution
                    .path()
                    .map(path_header)
                    .map_err(|error| diagnostic(&error))
            })
            .transpose()?;
        let c = &t.constants;
        let mut constants = json!({"g": c.g, "heartToCom": c.heart_to_com,
            "mass": c.mass, "friction": c.friction, "drag": c.drag});
        if let Some(rail) = c.heart_to_rail {
            constants["heartToRail"] = json!(rail);
        }
        let header = json!({"version": version, "length": solved.prefix.length,
            "trajectory": {"version": VERSION, "count": t.rows.len(), "rate": t.rate,
                "endTick": t.end_tick(), "endReason": reason, "constants": constants},
            "path": path, "refusal": refusal,
        });
        Ok(Published {
            header: serde_json::to_vec(&header).unwrap(),
            solved,
        })
    }

    type Response = Result<Published, Vec<u16>>;

    // Trusted JS owns each allocation until its matching free. No export
    // retains the input; result spans borrow their response until result_free.
    #[unsafe(no_mangle)]
    extern "C" fn view_input_alloc(len: usize) -> *mut u8 {
        let layout = std::alloc::Layout::array::<u8>(len.max(1)).unwrap();
        // SAFETY: the layout is nonzero. The caller initializes len bytes.
        let ptr = unsafe { std::alloc::alloc(layout) };
        if ptr.is_null() {
            std::alloc::handle_alloc_error(layout);
        }
        ptr
    }

    #[unsafe(no_mangle)]
    unsafe extern "C" fn view_input_free(ptr: *mut u8, len: usize) {
        // SAFETY: the caller returns the original pointer and length once.
        unsafe { std::alloc::dealloc(ptr, std::alloc::Layout::array::<u8>(len.max(1)).unwrap()) };
    }

    #[unsafe(no_mangle)]
    unsafe extern "C" fn view_solve(ptr: *const u8, len: usize) -> *mut Response {
        // SAFETY: the caller supplies its live input allocation.
        let input = unsafe { std::slice::from_raw_parts(ptr, len) };
        Box::into_raw(Box::new(publish(input)))
    }

    fn span<T>(data: &[T]) -> u64 {
        (std::mem::size_of_val(data) as u64) << 32 | data.as_ptr() as u64
    }

    /// Low word: byte address. High word: byte length. Zero means absent.
    /// Streams: UTF-8 header, packed ticks, packed poses, UTF-16 diagnostic.
    #[unsafe(no_mangle)]
    unsafe extern "C" fn view_result_span(response: *const Response, stream: u32) -> u64 {
        // SAFETY: the caller supplies a live response handle.
        match (unsafe { &*response }, stream) {
            (Ok(result), 0) => span(&result.header),
            (Ok(result), 1) => span(result.ticks()),
            (Ok(result), 2) => result.solved.execution.as_ref().map_or(0, |execution| {
                // Validated before the handle was published; no mutation API.
                span(&execution.raw_path().unwrap().poses)
            }),
            (Err(error), 3) => span(error),
            _ => 0,
        }
    }

    #[unsafe(no_mangle)]
    unsafe extern "C" fn view_result_free(response: *mut Response) {
        // SAFETY: the caller returns the handle once.
        drop(unsafe { Box::from_raw(response) });
    }
}
