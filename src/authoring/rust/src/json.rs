use serde_json::value::RawValue;
use std::collections::HashSet;

#[derive(Debug, PartialEq, Eq)]
pub enum ReadError {
    Malformed,
    Duplicate { path: Vec<u16>, name: Vec<u16> },
}

#[derive(Clone, Copy, Debug)]
pub struct Node(usize);

#[derive(Debug)]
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
}

impl Json {
    pub fn root(&self) -> Node {
        Node(self.nodes.len() - 1)
    }

    pub fn get(&self, node: Node) -> &Value {
        &self.nodes[node.0]
    }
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
    let raw: &RawValue = serde_json::from_str(text).map_err(|_| ReadError::Malformed)?;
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
                Value::Number(text[start..i].parse().map_err(|_| ReadError::Malformed)?)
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
    Ok(Json { nodes })
}

fn space(byte: u8) -> bool {
    matches!(byte, b' ' | b'\t' | b'\r' | b'\n')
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
