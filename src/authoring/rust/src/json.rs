use serde_json::value::RawValue;
use std::collections::HashSet;

#[derive(Debug, PartialEq, Eq)]
pub enum ReadError {
    Malformed { line: usize, column: usize },
    Duplicate { path: Vec<u16>, name: Vec<u16> },
}

#[derive(Clone, Copy, Debug)]
pub struct Node(usize);

#[derive(Clone, Debug)]
pub enum Value {
    Null,
    Bool(bool),
    Number(f64),
    // JSON.parse permits lone surrogate escapes, including in member names.
    String(Vec<u16>),
    Array(Vec<Node>),
    Object(Vec<(Vec<u16>, Node)>),
}

/// Flat storage keeps decoding and destruction independent of the nesting depth.
#[derive(Debug)]
pub struct Json {
    nodes: Vec<Value>,
    root: Node,
}

impl Json {
    pub(crate) fn empty_array() -> Self {
        Self {
            nodes: vec![Value::Array(Vec::new())],
            root: Node(0),
        }
    }

    pub fn root(&self) -> Node {
        self.root
    }

    pub fn get(&self, node: Node) -> &Value {
        &self.nodes[node.0]
    }

    pub(crate) fn root_mut(&mut self) -> &mut Value {
        self.get_mut(self.root)
    }

    pub(crate) fn set_root(&mut self, node: Node) {
        self.root = node;
    }

    pub(crate) fn get_mut(&mut self, node: Node) -> &mut Value {
        &mut self.nodes[node.0]
    }

    pub(crate) fn push(&mut self, value: Value) -> Node {
        let node = Node(self.nodes.len());
        self.nodes.push(value);
        node
    }

    pub(crate) fn copy_from(&mut self, source: &Json, node: Node) -> Node {
        let root = self.push(Value::Null);
        let mut pending = vec![(node, root)];
        while let Some((from, to)) = pending.pop() {
            let mut value = source.get(from).clone();
            let mut copy_child = |child: &mut Node| {
                let dest = self.push(Value::Null);
                pending.push((*child, dest));
                *child = dest;
            };
            match &mut value {
                Value::Array(items) => items.iter_mut().for_each(copy_child),
                Value::Object(fields) => fields.iter_mut().for_each(|(_, node)| copy_child(node)),
                _ => {}
            }
            *self.get_mut(to) = value;
        }
        root
    }
}

pub(crate) fn array_index(key: &[u16]) -> Option<u32> {
    // ECMAScript lists canonical array indices first, excluding 2^32 - 1.
    if key.is_empty() || (key.len() > 1 && key[0] == u16::from(b'0')) {
        return None;
    }
    let index = key.iter().try_fold(0_u32, |index, &unit| {
        let digit = unit.checked_sub(u16::from(b'0')).filter(|&d| d < 10)?;
        index.checked_mul(10)?.checked_add(u32::from(digit))
    })?;
    (index != u32::MAX).then_some(index)
}

enum Frame {
    Array(Vec<Node>),
    Object {
        entries: Vec<(Vec<u16>, Node)>,
        seen: HashSet<Vec<u16>>,
        key: Vec<u16>,
    },
}

/// Parse a single UTF-8 JSON text. Syntax errors take precedence over duplicates;
/// otherwise the first repeated decoded member in source order is reported.
/// Object members retain source order; numbers are rounded to binary64.
pub fn parse_unique_json(text: &str) -> Result<Json, ReadError> {
    // RawValue checks the whole grammar without interpreting numbers, Unicode
    // escapes, or object members and without serde_json's value nesting limit.
    let raw: &RawValue = serde_json::from_str(text).map_err(|error| ReadError::Malformed {
        line: error.line(),
        column: error.column(),
    })?;
    decode(raw.get())
}

fn decode(text: &str) -> Result<Json, ReadError> {
    let bytes = text.as_bytes();
    let mut stack = Vec::new();
    let mut nodes = Vec::new();
    let mut i = 0;
    while i < bytes.len() {
        let token = bytes[i];
        i += 1;
        let value = match token {
            b'[' => {
                stack.push(Frame::Array(Vec::new()));
                continue;
            }
            b'{' => {
                stack.push(Frame::Object {
                    entries: Vec::new(),
                    seen: HashSet::new(),
                    key: Vec::new(),
                });
                continue;
            }
            b']' | b'}' => match stack.pop().unwrap() {
                Frame::Array(entries) => Value::Array(entries),
                Frame::Object { entries, .. } => Value::Object(entries),
            },
            b'"' => {
                let string = decode_string(text, &mut i);
                if bytes[i..].iter().copied().find(|b| !space(*b)) == Some(b':') {
                    let Some(Frame::Object { seen, key, .. }) = stack.last_mut() else {
                        unreachable!("validated member must be inside an object")
                    };
                    if !seen.insert(string.clone()) {
                        return Err(duplicate(&stack, string));
                    }
                    *key = string;
                    continue;
                }
                Value::String(string)
            }
            b'n' => {
                i += 3;
                Value::Null
            }
            b't' => {
                i += 3;
                Value::Bool(true)
            }
            b'f' => {
                i += 4;
                Value::Bool(false)
            }
            b':' | b',' => continue,
            b if space(b) => continue,
            _ => {
                let start = i - 1;
                while i < bytes.len()
                    && matches!(bytes[i], b'0'..=b'9' | b'.' | b'e' | b'E' | b'+' | b'-')
                {
                    i += 1;
                }
                Value::Number(decode_number(&text[start..i]).expect("syntax-checked JSON number"))
            }
        };
        let node = Node(nodes.len());
        nodes.push(value);
        match stack.last_mut() {
            Some(Frame::Array(entries)) => entries.push(node),
            Some(Frame::Object { entries, key, .. }) => entries.push((std::mem::take(key), node)),
            None => {}
        }
    }
    let root = Node(nodes.len() - 1);
    Ok(Json { nodes, root })
}

fn space(byte: u8) -> bool {
    matches!(byte, b' ' | b'\t' | b'\r' | b'\n')
}

// Rust's float parser bounds the explicit exponent before accounting for the
// decimal point. Combine them first so large scales can cancel. Keep all digits
// after the first nonzero digit: even a distant tail can break a rounding tie.
fn decode_number(text: &str) -> Result<f64, std::num::ParseFloatError> {
    let Some((mantissa, exponent)) = text.split_once(['e', 'E']) else {
        return text.parse();
    };
    let negative = mantissa.starts_with('-');
    let mantissa = mantissa.trim_start_matches('-');
    let signed = |value: f64| if negative { -value } else { value };
    let Some(first) = mantissa.find(|c| matches!(c, '1'..='9')) else {
        return Ok(signed(0.0));
    };
    let point = mantissa.find('.').unwrap_or(mantissa.len());
    let shift = point as i128 - first as i128 - i128::from(first < point);
    // An exponent outside i128 is too large for any input length to cancel.
    let exponent = exponent.parse::<i128>().unwrap_or_else(|_| {
        if exponent.starts_with('-') {
            i128::MIN
        } else {
            i128::MAX
        }
    });
    let scale = exponent.saturating_add(shift);
    if scale > 308 {
        return Ok(signed(f64::INFINITY));
    }
    if scale < -324 {
        return Ok(signed(0.0));
    }
    let (leading, tail) = mantissa[first..].split_at(1);
    let (before, after) = tail.split_once('.').unwrap_or((tail, ""));
    format!("{leading}.{before}{after}e{scale}")
        .parse()
        .map(signed)
}

// Only called on syntax-checked text; decode escapes as individual UTF-16 units.
fn decode_string(text: &str, i: &mut usize) -> Vec<u16> {
    let bytes = text.as_bytes();
    let mut units = Vec::new();
    loop {
        let start = *i;
        while !matches!(bytes[*i], b'"' | b'\\') {
            *i += 1;
        }
        units.extend(text[start..*i].encode_utf16());
        let end = bytes[*i];
        *i += 1;
        if end == b'"' {
            return units;
        }
        let escape = bytes[*i];
        *i += 1;
        units.push(match escape {
            b'u' => {
                let code = u16::from_str_radix(&text[*i..*i + 4], 16).unwrap();
                *i += 4;
                code
            }
            b'b' => 8,
            b'f' => 12,
            b'n' => 10,
            b'r' => 13,
            b't' => 9,
            b'"' | b'\\' | b'/' => u16::from(escape),
            _ => unreachable!("validated escape"),
        });
    }
}

fn duplicate(stack: &[Frame], name: Vec<u16>) -> ReadError {
    let mut path = Vec::new();
    for parent in &stack[..stack.len() - 1] {
        match parent {
            Frame::Array(entries) => path.extend(format!("[{}]", entries.len()).encode_utf16()),
            Frame::Object { key, .. } => {
                if !path.is_empty() {
                    path.push(b'.'.into());
                }
                path.extend(key);
            }
        }
    }
    if path.is_empty() {
        path.extend("root".encode_utf16());
    }
    path.push(b'.'.into());
    path.extend(&name);
    ReadError::Duplicate { path, name }
}
