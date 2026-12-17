mod edit;
mod lane_fields;
mod legacy;
mod legacy_fields;
mod sampled_fields;
mod v5;
mod v6;
mod wire;

pub fn qualify_legacy(source: &[u8]) -> Vec<u8> {
    legacy::qualify(std::str::from_utf8(source).unwrap())
}

pub fn qualify_v5(source: &[u8]) -> Vec<u8> {
    v5::qualify(std::str::from_utf8(source).unwrap())
}

pub fn qualify_v6(source: &[u8]) -> Vec<u8> {
    v6::qualify(std::str::from_utf8(source).unwrap())
}

pub use edit::qualify as qualify_edit;

pub fn decode(source: &[u8]) -> Vec<u8> {
    serde_json::to_vec(&wire::envelope(std::str::from_utf8(source).unwrap())).unwrap()
}

#[cfg(target_arch = "wasm32")]
mod wasm {
    use std::cell::RefCell;

    thread_local! {
        // Rust owns both buffers. The host writes the prepared input once and
        // reads the reply before preparing the next input.
        static BUFFER: RefCell<Vec<u8>> = const { RefCell::new(Vec::new()) };
    }

    #[unsafe(no_mangle)]
    extern "C" fn prepare_input(len: u32) -> *mut u8 {
        BUFFER.with_borrow_mut(|bytes| {
            bytes.resize(len as usize, 0);
            bytes.as_mut_ptr()
        })
    }

    #[unsafe(no_mangle)]
    extern "C" fn decode_envelope() -> u64 {
        run(super::decode)
    }

    #[unsafe(no_mangle)]
    extern "C" fn roundtrip_legacy() -> u64 {
        run(super::qualify_legacy)
    }

    #[unsafe(no_mangle)]
    extern "C" fn roundtrip_v5() -> u64 {
        run(super::qualify_v5)
    }

    #[unsafe(no_mangle)]
    extern "C" fn roundtrip_v6() -> u64 {
        run(super::qualify_v6)
    }

    #[unsafe(no_mangle)]
    extern "C" fn edit_ride() -> u64 {
        run(super::qualify_edit)
    }

    fn run(operation: fn(&[u8]) -> Vec<u8>) -> u64 {
        BUFFER.with_borrow_mut(|bytes| {
            *bytes = operation(bytes);
            ((bytes.len() as u64) << 32) | u64::from(bytes.as_ptr() as u32)
        })
    }
}
