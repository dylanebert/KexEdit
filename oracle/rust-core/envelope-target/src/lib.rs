mod wire;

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
        BUFFER.with_borrow_mut(|bytes| {
            *bytes = super::decode(bytes);
            ((bytes.len() as u64) << 32) | u64::from(bytes.as_ptr() as u32)
        })
    }
}
