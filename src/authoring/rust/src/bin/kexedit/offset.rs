pub fn parse(text: &str) -> Option<f64> {
    // ECMAScript includes BOM and excludes NEL from numeric whitespace.
    let text = text.trim_matches(|c: char| c == '\u{feff}' || (c.is_whitespace() && c != '\u{85}'));
    let value = match text.as_bytes() {
        [b'0', b'x' | b'X', ..] => radix_integer(&text[2..], 4)?,
        [b'0', b'o' | b'O', ..] => radix_integer(&text[2..], 3)?,
        [b'0', b'b' | b'B', ..] => radix_integer(&text[2..], 1)?,
        _ => text.parse::<f64>().ok()?,
    };
    value.is_finite().then_some(value)
}

fn radix_integer(digits: &str, width: u32) -> Option<f64> {
    if digits.is_empty() {
        return None;
    }
    // Keep 53 significant bits, the next bit, and whether any later bit
    // is set. Round once, to nearest with ties to even, without a bigint.
    let (mut bits, mut head, mut guard, mut sticky) = (0, 0_u64, false, false);
    for digit in digits.chars() {
        let digit = digit.to_digit(1 << width)?;
        for shift in (0..width).rev() {
            let bit = (digit >> shift) & 1;
            if bits == 0 && bit == 0 {
                continue;
            }
            bits += 1;
            match bits {
                1..=53 => head = (head << 1) | u64::from(bit),
                54 => guard = bit != 0,
                55..=1024 => sticky |= bit != 0,
                _ => return None,
            }
        }
    }
    if guard && (sticky || head & 1 != 0) {
        head += 1;
    }
    Some(head as f64 * 2.0_f64.powi((bits - 53).max(0)))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn finite_offset_spellings() {
        for (text, want) in [
            ("1", 1.0),
            ("+1.e0", 1.0),
            ("-.125", -0.125),
            ("  \t-125e-3\n", -0.125),
            ("\u{feff}\u{a0}0X1\u{2028}", 1.0),
            ("0B01", 1.0),
            ("0o001", 1.0),
            ("010", 10.0),
            ("0o10", 8.0),
            ("-0", -0.0),
            ("-1e-999", -0.0),
        ] {
            assert_eq!(
                parse(text).unwrap().to_bits(),
                f64::to_bits(want),
                "{text:?}"
            );
        }
        for text in [
            "",
            "  \u{feff}",
            "\u{85}1",
            "NaN",
            "-Infinity",
            "inf",
            "1e999",
            "0x",
            "0b2",
            "0O8",
            "0x١",
            "0x1p0",
            "-0x1",
            "+0b1",
            "0o+1",
            "1_0",
            "1 0",
            "1e",
            ".",
        ] {
            assert_eq!(parse(text), None, "{text:?}");
        }
    }

    #[test]
    fn radix_rounding_retains_guard_and_sticky_bits_and_checks_overflow() {
        for (text, want) in [
            ("0x20000000000001", 9_007_199_254_740_992.0),
            ("0x20000000000003", 9_007_199_254_740_996.0),
            ("0x40000000000003", 18_014_398_509_481_988.0),
        ] {
            assert_eq!(parse(text), Some(want), "{text}");
        }
        // Last finite result immediately below the overflow midpoint, and
        // a binary operand whose low bits expose double rounding.
        for (text, want) in [
            (format!("0x{}1", "0".repeat(2048)), Some(1.0_f64.to_bits())),
            (
                format!("0xfffffffffffffb{}", "f".repeat(242)),
                Some(0x7fef_ffff_ffff_ffff),
            ),
            (format!("0xfffffffffffffc{}", "0".repeat(242)), None),
            (format!("0x1{}", "0".repeat(256)), None),
            (
                "0b10110110100010010011010000101010111001011110101100101011".into(),
                Some(0x4366_d126_855c_bd65),
            ),
        ] {
            assert_eq!(parse(&text).map(f64::to_bits), want, "{text}");
        }
    }
}
