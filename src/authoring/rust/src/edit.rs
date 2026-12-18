use crate::{
    FileRevision, Json, LaneDocument, Node, ReadError, Value, json::array_index,
    lane_document::read_lane_document_order, parse_unique_json, save_lane_document, state::invalid,
};
use std::fmt::Write;

/// Read a raw op list without losing signed zero or accepting duplicate names.
/// Malformed syntax reports the Rust parser's line and column.
pub fn read_edit_ops(text: &str) -> Result<Json, String> {
    let ops = parse_unique_json(text).map_err(|error| match error {
        ReadError::Malformed { line, column } => {
            format!("ops: malformed JSON at line {line}, column {column}")
        }
        ReadError::Duplicate { name, .. } => {
            let mut message = "ops: duplicate JSON member ".to_owned();
            quote(&mut message, &name);
            message
        }
    })?;
    match ops.get(ops.root()) {
        Value::Array(items) if !items.is_empty() => Ok(ops),
        _ => Err("ops: expected a nonempty JSON list".to_owned()),
    }
}

/// Serialize an inverse op list, including the terminal newline and signed zero.
pub fn serialize_edit_inverse(inverse: &Json) -> String {
    let mut text = stringify(inverse, inverse.root(), Render::Artifact);
    text.push('\n');
    text
}

/// Run decoded JSON0 components in order, without validating the resulting ride.
/// `None` is an absent root, distinct from a JSON null root. The input tree is
/// consumed; no partially edited tree is returned on failure.
pub fn apply_components(
    document: Json,
    ops: &Json,
    components: &[Node],
) -> Result<Option<Json>, String> {
    run(document, ops, components, None).map_err(|error| error.message())
}

/// Apply decoded components to a canonical v5 document as one transaction.
/// The file stamp is not an edit field. Only the final tree is validated, and
/// transitions must already be in canonical order so undo paths stay valid.
/// Returns the edited document and a JSON array of inverse components, or an
/// exact UTF-16 diagnostic. Neither input is modified.
pub fn apply_lane_batch(
    document: &LaneDocument,
    ops: &Json,
    components: &[Node],
) -> Result<(LaneDocument, Json), Vec<u16>> {
    apply_lane_batch_detailed(document, ops, components).map_err(|error| match error {
        LaneBatchError::Component(error) => error.message().encode_utf16().collect(),
        LaneBatchError::InvalidResult(reason) => reason,
    })
}

#[derive(Debug)]
pub enum LaneBatchError {
    Component(ComponentError),
    InvalidResult(Vec<u16>),
}

#[derive(Debug)]
pub struct ComponentError {
    pub index: usize,
    pub reason: ComponentRefusal,
}

#[derive(Debug)]
pub enum ComponentRefusal {
    Invalid(String),
    Stale {
        path: String,
        // The path node in the input op list.
        path_node: Node,
        // Renderings for diagnostics, not artifacts. None means absent, not null.
        expected: Option<String>,
        found: Option<String>,
        // Whether an object replacement requests the value already present.
        replacement_matches: bool,
    },
}

impl ComponentError {
    pub fn message(&self) -> String {
        let index = self.index;
        match &self.reason {
            ComponentRefusal::Invalid(reason) => format!("op {index}: {reason}"),
            ComponentRefusal::Stale { path, .. } => {
                format!("op {index}: stale old value at {path}")
            }
        }
    }
}

/// Apply the same v5 transaction with structured component refusals for presentation.
pub fn apply_lane_batch_detailed(
    document: &LaneDocument,
    ops: &Json,
    components: &[Node],
) -> Result<(LaneDocument, Json), LaneBatchError> {
    let fields = parse_unique_json(&save_lane_document(document, FileRevision::Unmarked))
        .expect("canonical v5 writer must emit JSON");
    let mut inverse = Json::empty_array();
    let edited =
        run(fields, ops, components, Some(&mut inverse)).map_err(LaneBatchError::Component)?;
    let validated = match &edited {
        Some(fields) => read_lane_document_order(fields),
        None => Err(invalid("root", "expected an object")),
    };
    let result_error = |reason: &[u16]| {
        LaneBatchError::InvalidResult(
            "invalid result: "
                .encode_utf16()
                .chain(reason.iter().copied())
                .collect(),
        )
    };
    let (document, canonical_order) =
        validated.map_err(|error| result_error(error.diagnostic()))?;
    if !canonical_order {
        return Err(result_error(
            &"noncanonical transition order"
                .encode_utf16()
                .collect::<Vec<_>>(),
        ));
    }
    let Value::Array(undo) = inverse.root_mut() else {
        unreachable!()
    };
    undo.reverse();
    Ok((document, inverse))
}

fn run(
    mut document: Json,
    ops: &Json,
    components: &[Node],
    mut inverse: Option<&mut Json>,
) -> Result<Option<Json>, ComponentError> {
    let mut root = Some(document.root());
    for (i, &op) in components.iter().enumerate() {
        let edit = apply(&mut document, &mut root, ops, op)
            .map_err(|reason| ComponentError { index: i, reason })?;
        if let Some(inverse) = inverse.as_deref_mut() {
            edit.snapshot(&document, ops, inverse);
        }
    }
    Ok(root.map(|node| {
        document.set_root(node);
        document
    }))
}

struct Change {
    path: Node,
    object: bool,
    inserted: Option<Node>,
    removed: Option<Node>,
}

impl Change {
    fn snapshot(self, document: &Json, ops: &Json, inverse: &mut Json) {
        let (delete, insert) = if self.object {
            ("od", "oi")
        } else {
            ("ld", "li")
        };
        let mut fields = vec![(vec![u16::from(b'p')], inverse.copy_from(ops, self.path))];
        // Copy now: a later component can mutate an inserted subtree in place.
        for (name, node) in [(delete, self.inserted), (insert, self.removed)] {
            if let Some(node) = node {
                fields.push((
                    name.encode_utf16().collect(),
                    inverse.copy_from(document, node),
                ));
            }
        }
        let op = inverse.push(Value::Object(fields));
        let Value::Array(undo) = inverse.root_mut() else {
            unreachable!()
        };
        undo.push(op);
    }
}

fn apply(
    doc: &mut Json,
    root: &mut Option<Node>,
    ops: &Json,
    op: Node,
) -> Result<Change, ComponentRefusal> {
    let shape = || ComponentRefusal::Invalid("invalid op shape".into());
    let Value::Object(fields) = ops.get(op) else {
        return Err(shape());
    };
    let field = |name: &str| {
        fields
            .iter()
            .find(|(key, _)| key.iter().copied().eq(name.encode_utf16()))
            .map(|&(_, node)| node)
    };
    let Some(path) = field("p") else {
        return Err(shape());
    };
    let Value::Array(parts) = ops.get(path) else {
        return Err(shape());
    };
    for &part in parts {
        if let Value::String(key) = ops.get(part) {
            for reserved in ["__proto__", "constructor", "prototype"] {
                if key.iter().copied().eq(reserved.encode_utf16()) {
                    return Err(ComponentRefusal::Invalid(format!(
                        "reserved path segment {reserved}"
                    )));
                }
            }
        }
    }
    let (oi, od, li, ld) = (field("oi"), field("od"), field("li"), field("ld"));
    let object = oi.is_some() || od.is_some();
    if fields.len() != 1 + [oi, od, li, ld].iter().filter(|v| v.is_some()).count()
        || if object {
            li.is_some() || ld.is_some()
        } else {
            li.is_some() == ld.is_some()
        }
    {
        return Err(shape());
    }
    let bad =
        || ComponentRefusal::Invalid(format!("bad path {}", stringify(ops, path, Render::Path)));
    let check_old = |doc: &Json, actual, expected| match (actual, expected) {
        (Some(a), Some(b)) if same_value(doc, a, ops, b) => Ok(()),
        (None, None) => Ok(()),
        _ => Err(ComponentRefusal::Stale {
            path: stringify(ops, path, Render::Path),
            path_node: path,
            expected: expected.map(|node| stringify(ops, node, Render::Diagnostic)),
            found: actual.map(|node| stringify(doc, node, Render::Diagnostic)),
            replacement_matches: expected.is_some()
                && oi.is_some_and(|new| actual.is_some_and(|old| same_value(doc, old, ops, new))),
        }),
    };
    let change = |removed, inserted| Change {
        path,
        object,
        inserted,
        removed,
    };
    let Some((&last, prefix)) = parts.split_last() else {
        if !object {
            return Err(bad());
        }
        let removed = *root;
        check_old(doc, removed, od)?;
        *root = oi.map(|node| doc.copy_from(ops, node));
        return Ok(change(removed, *root));
    };
    let mut parent = root.ok_or_else(bad)?;
    for &part in prefix {
        parent = match (doc.get(parent), ops.get(part)) {
            (Value::Object(entries), Value::String(key)) => entries
                .iter()
                .find(|(name, _)| name == key)
                .map(|&(_, node)| node),
            (Value::Array(items), key) => index(key).and_then(|i| items.get(i).copied()),
            _ => None,
        }
        .ok_or_else(bad)?;
    }
    let key = ops.get(last);
    if object {
        let (Value::Object(entries), Value::String(key)) = (doc.get(parent), key) else {
            return Err(bad());
        };
        let pos = entries.iter().position(|(name, _)| name == key);
        let removed = pos.map(|i| entries[i].1);
        check_old(doc, removed, od)?;
        let inserted = oi.map(|node| doc.copy_from(ops, node));
        let Value::Object(entries) = doc.get_mut(parent) else {
            unreachable!()
        };
        match (pos, inserted) {
            (Some(i), Some(node)) => entries[i].1 = node,
            (None, Some(node)) => entries.push((key.clone(), node)),
            (Some(i), None) => {
                entries.remove(i);
            }
            (None, None) => unreachable!(),
        }
        Ok(change(removed, inserted))
    } else {
        let (Value::Array(items), Some(i)) = (doc.get(parent), index(key)) else {
            return Err(bad());
        };
        if i > items.len() || (ld.is_some() && i == items.len()) {
            return Err(bad());
        }
        let removed = ld.map(|_| items[i]);
        check_old(doc, removed, ld)?;
        let inserted = li.map(|node| doc.copy_from(ops, node));
        let Value::Array(items) = doc.get_mut(parent) else {
            unreachable!()
        };
        if let Some(node) = inserted {
            items.insert(i, node);
        } else {
            items.remove(i);
        }
        Ok(change(removed, inserted))
    }
}

fn index(key: &Value) -> Option<usize> {
    let Value::Number(n) = *key else { return None };
    // A saturating cast cannot address an existing list (even for a safe JS
    // index larger than usize on WASM).
    ((0.0..=9_007_199_254_740_991.0).contains(&n) && n.fract() == 0.0).then_some(n as usize)
}

fn same_value(a: &Json, left: Node, b: &Json, right: Node) -> bool {
    let mut pending = vec![(left, right)];
    while let Some((left, right)) = pending.pop() {
        match (a.get(left), b.get(right)) {
            (Value::Null, Value::Null) => {}
            (Value::Bool(x), Value::Bool(y)) if x == y => {}
            (Value::Number(x), Value::Number(y)) if x.to_bits() == y.to_bits() => {}
            (Value::String(x), Value::String(y)) if x == y => {}
            (Value::Array(x), Value::Array(y)) if x.len() == y.len() => {
                pending.extend(x.iter().copied().zip(y.iter().copied()));
            }
            (Value::Object(x), Value::Object(y)) if x.len() == y.len() => {
                for (key, node) in x {
                    let Some(&(_, other)) = y.iter().find(|(name, _)| name == key) else {
                        return false;
                    };
                    pending.push((*node, other));
                }
            }
            _ => return false,
        }
    }
    true
}

#[derive(Clone, Copy, PartialEq)]
enum Render {
    Path,
    Artifact,
    Diagnostic,
}

// A bad path can contain any JSON value, not just valid path segments.
fn stringify(json: &Json, root: Node, render: Render) -> String {
    enum Part<'a> {
        Node(crate::Node),
        Key(&'a [u16]),
        Char(char),
    }
    use Part::*;
    let mut out = String::new();
    let mut decimal = ryu_js::Buffer::new();
    let mut pending = vec![Node(root)];
    while let Some(part) = pending.pop() {
        match part {
            Char(c) => out.push(c),
            Key(key) => quote(&mut out, key),
            Node(node) => match json.get(node) {
                Value::Null => out.push_str("null"),
                Value::Bool(b) => out.push_str(if *b { "true" } else { "false" }),
                Value::Number(n) => out.push_str(
                    if render != Render::Path && *n == 0.0 && n.is_sign_negative() {
                        "-0"
                    } else if n.is_finite() || render == Render::Diagnostic {
                        decimal.format(*n)
                    } else {
                        "null"
                    },
                ),
                Value::String(s) => quote(&mut out, s),
                Value::Array(items) => {
                    out.push('[');
                    pending.push(Char(']'));
                    for (i, &item) in items.iter().enumerate().rev() {
                        pending.push(Node(item));
                        if i != 0 {
                            pending.push(Char(','));
                        }
                    }
                }
                Value::Object(entries) => {
                    out.push('{');
                    pending.push(Char('}'));
                    let mut ordered: Vec<_> = entries.iter().collect();
                    ordered.sort_by_cached_key(|(key, _)| array_index(key).unwrap_or(u32::MAX));
                    for (i, (key, node)) in ordered.into_iter().enumerate().rev() {
                        pending.extend([Node(*node), Char(':'), Key(key)]);
                        if i != 0 {
                            pending.push(Char(','));
                        }
                    }
                }
            },
        }
    }
    out
}

fn quote(out: &mut String, units: &[u16]) {
    out.push('"');
    for c in char::decode_utf16(units.iter().copied()) {
        match c {
            Ok('"') => out.push_str("\\\""),
            Ok('\\') => out.push_str("\\\\"),
            Ok('\u{8}') => out.push_str("\\b"),
            Ok('\u{c}') => out.push_str("\\f"),
            Ok('\n') => out.push_str("\\n"),
            Ok('\r') => out.push_str("\\r"),
            Ok('\t') => out.push_str("\\t"),
            Ok(c) if c < ' ' => write!(out, "\\u{:04x}", u32::from(c)).unwrap(),
            Ok(c) => out.push(c),
            Err(c) => write!(out, "\\u{:04x}", c.unpaired_surrogate()).unwrap(),
        }
    }
    out.push('"');
}
