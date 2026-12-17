pub fn assert_bytes(case: &str, expected: &str, actual: &str) {
    if expected != actual {
        let offset = expected
            .bytes()
            .zip(actual.bytes())
            .position(|(a, b)| a != b)
            .unwrap_or(expected.len().min(actual.len()));
        panic!(
            "{case}: first differing byte at offset {offset}: expected {:?}, got {:?}",
            expected.as_bytes().get(offset).copied().map(char::from),
            actual.as_bytes().get(offset).copied().map(char::from),
        );
    }
}
