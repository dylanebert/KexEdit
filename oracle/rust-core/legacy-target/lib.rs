//! Oracle-only release entry point. The kernel never imports authoring code.
#[path = "../legacy_fields.rs"]
mod legacy_fields;
#[path = "../../../src/authoring/legacy_keys.rs"]
mod legacy_keys;
#[path = "../../../src/authoring/legacy_regions.rs"]
mod legacy_regions;

/// # Safety
/// Buffers follow `decoded_trace`'s layout and safety contract.
#[no_mangle]
pub unsafe extern "C" fn legacyTrace(
    source: *const f64,
    words: u32,
    output: *mut f64,
    message: *mut u8,
) -> u32 {
    kexedit_trajectory_kernel::decoded_trace(source, words, output, message, legacy_fields::decode)
}
