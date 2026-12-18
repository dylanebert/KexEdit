//! Native saved-ride ABI v1. No file I/O or presentation geometry.

use crate::open_saved_ride;
use kexedit_trajectory_kernel::{policy::Lane, publication::Verdict, spatial::PackedPose};
use serde_json::{Value, json};
use std::{mem::size_of_val, panic::catch_unwind, ptr, slice};

struct Response {
    metadata: Vec<u8>,
    poses: Vec<PackedPose>,
}

fn publish(input: &[u8]) -> Result<Response, String> {
    let text = std::str::from_utf8(input).map_err(|_| "ride text: expected UTF-8")?;
    let saved = open_saved_ride(text).map_err(|error| String::from_utf16_lossy(&error))?;
    let solved = saved.solve()?;
    let trajectory = &solved.prefix.trajectory;
    let (reason, refusal) = match &trajectory.verdict {
        Verdict::Complete => ("complete", None),
        Verdict::Stalled(r) => ("stalled", Some(r)),
        Verdict::Unsatisfiable(r) => ("unsatisfiable", Some(r)),
    };
    let refusal = refusal.map(|r| {
        // String scalars also preserve nonfinite values and signed zero.
        let mut value = json!({"tick": r.tick, "need": format!("{:?}", r.need),
            "have": format!("{:?}", r.have)});
        match &r.lane {
            Lane::Forces(quantity) => {
                value["lane"] = json!("forces");
                value["quantity"] = json!(quantity.label());
            }
            Lane::Energy => value["lane"] = json!("energy"),
        }
        value
    });
    let (path, poses) = match &solved.execution {
        Some(execution) => {
            let path = execution.path()?;
            (
                json!({"spacing": path.header.spacing, "length": path.header.length}),
                path.poses.clone(),
            )
        }
        None => (Value::Null, Vec::new()),
    };
    Ok(Response {
        metadata: json!({"endReason": reason, "endTick": trajectory.end_tick(),
            "refusal": refusal, "path": path})
        .to_string()
        .into_bytes(),
        poses,
    })
}

/// Borrow `len` initialized input bytes for the call (null allowed for zero).
/// Returns one owned handle even on parse, solve or path failure.
#[unsafe(no_mangle)]
unsafe extern "C" fn kex_ride_v1_solve(input: *const u8, len: usize) -> *mut Response {
    let result = catch_unwind(|| {
        let input = if len == 0 {
            &[]
        } else {
            // SAFETY: the caller supplies readable input for the duration of the call.
            unsafe { slice::from_raw_parts(input, len) }
        };
        publish(input)
    });
    let response = match result {
        Ok(Ok(response)) => response,
        failure => {
            let error = match failure {
                Ok(Err(error)) => error,
                _ => "ride publication: unexpected native panic".into(),
            };
            Response {
                metadata: json!({"error": error}).to_string().into_bytes(),
                poses: Vec::new(),
            }
        }
    };
    Box::into_raw(Box::new(response))
}

/// Borrow stream 0 (UTF-8 JSON) or 1 (native-endian f32 poses, [px, py, pz, pad, qx, qy, qz, qw]).
/// The caller supplies a live handle and a writable `len` (in bytes).
/// Empty or unknown streams return null and zero. No borrow survives free.
#[unsafe(no_mangle)]
unsafe extern "C" fn kex_ride_v1_bytes(
    response: *const Response,
    stream: u32,
    len: *mut usize,
) -> *const u8 {
    // SAFETY: the caller keeps the handle live and provides writable length storage.
    let response = unsafe { &*response };
    let (data, size) = match stream {
        0 => (response.metadata.as_ptr(), response.metadata.len()),
        1 => (
            response.poses.as_ptr().cast(),
            size_of_val(response.poses.as_slice()),
        ),
        _ => (ptr::null(), 0),
    };
    unsafe { len.write(size) };
    if size == 0 { ptr::null() } else { data }
}

/// Release a handle exactly once, with no outstanding readers. Null is a no-op.
#[unsafe(no_mangle)]
unsafe extern "C" fn kex_ride_v1_free(response: *mut Response) {
    if !response.is_null() {
        // SAFETY: the caller returns ownership of the exact pointer from solve.
        drop(unsafe { Box::from_raw(response) });
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn handles_have_independent_streams_and_own_their_diagnostics() {
        // SAFETY: inputs live through solve, length outputs are writable, and each
        // response is freed once after its last read.
        unsafe {
            let input =
                include_bytes!("../../../../oracle/rust-core/canonical/straight.kex").to_vec();
            let good = kex_ride_v1_solve(input.as_ptr(), input.len());
            drop(input);
            let mut len = 0;
            let poses = kex_ride_v1_bytes(good, 1, &mut len);
            assert!(!poses.is_null() && len >= 2 * size_of::<PackedPose>());
            let before = slice::from_raw_parts(poses, len).to_vec();
            for (input, expected) in [
                (&b"\xff"[..], "ride text: expected UTF-8"),
                (&b"{}"[..], "version"),
            ] {
                let bad = kex_ride_v1_solve(input.as_ptr(), input.len());
                assert!(kex_ride_v1_bytes(bad, 1, &mut len).is_null());
                assert_eq!(len, 0);
                let diagnostic = kex_ride_v1_bytes(bad, 0, &mut len);
                let metadata: Value =
                    serde_json::from_slice(slice::from_raw_parts(diagnostic, len)).unwrap();
                assert!(
                    metadata["error"].as_str().unwrap().contains(expected),
                    "{metadata}"
                );
                kex_ride_v1_free(bad);
            }
            let current = kex_ride_v1_bytes(good, 1, &mut len);
            assert_eq!(current, poses);
            assert_eq!(slice::from_raw_parts(current, len), before);
            kex_ride_v1_free(good);
        }
    }
}
