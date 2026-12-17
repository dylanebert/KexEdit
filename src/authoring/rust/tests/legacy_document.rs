#[path = "../../../../oracle/rust-core/envelope-target/src/legacy_fields.rs"]
mod legacy_fields;
mod support;

use legacy_fields::{encode_base, encode_v2, encode_v3, encode_v4};

use std::collections::BTreeMap;

use kexedit_authoring::{
    FileRevision, MotionVersion, read_legacy_v1_document, read_legacy_v2_document,
    read_legacy_v3_document, read_legacy_v4_document, read_ride_envelope, save_legacy_v1_document,
    save_legacy_v2_document, save_legacy_v3_document, save_legacy_v4_document,
};
use serde_json::{Value, json};

const CASES: &str = include_str!("../../../../oracle/rust-core/legacy-v1-cases.jsonl");
const REFERENCE: &str = include_str!("../../../../oracle/rust-core/legacy-v1-reference.jsonl");
const V2_CASES: &str = include_str!("../../../../oracle/rust-core/legacy-v2-cases.jsonl");
const V2_REFERENCE: &str = include_str!("../../../../oracle/rust-core/legacy-v2-reference.jsonl");
const V34_CASES: &str = include_str!("../../../../oracle/rust-core/legacy-v3-v4-cases.jsonl");
const V34_REFERENCE: &str =
    include_str!("../../../../oracle/rust-core/legacy-v3-v4-reference.jsonl");
const SAVE_REFERENCE: &str =
    include_str!("../../../../oracle/rust-core/legacy-save-reference.jsonl");
const FORMATS: [FileRevision; 2] = [FileRevision::Stamped, FileRevision::Unmarked];

fn printable(result: &Value) -> String {
    if result[0] == "error" {
        let units: Vec<u16> = serde_json::from_value(result[1].clone()).unwrap();
        String::from_utf16_lossy(&units)
    } else {
        result.to_string()
    }
}

fn compare(version: MotionVersion, only: Option<&str>) {
    let (cases, reference) = match version {
        MotionVersion::V1 => (CASES, REFERENCE),
        MotionVersion::V2 => (V2_CASES, V2_REFERENCE),
        MotionVersion::V3 | MotionVersion::V4 => (V34_CASES, V34_REFERENCE),
        _ => unreachable!(),
    };
    assert_eq!(cases.lines().count(), reference.lines().count());
    let mut matched = 0;
    for (row, reference) in cases.lines().zip(reference.lines()) {
        let (name, text): (String, String) = serde_json::from_str(row).unwrap();
        if only.is_some_and(|only| only != name)
            || (version == MotionVersion::V3 && !name.starts_with("v3-"))
            || (version == MotionVersion::V4 && !name.starts_with("v4-"))
        {
            continue;
        }
        matched += 1;
        let (expected_name, expected): (String, Value) = serde_json::from_str(reference).unwrap();
        assert_eq!(name, expected_name);
        let envelope = read_ride_envelope(&text).unwrap_or_else(|err| panic!("{name}: {err:?}"));
        assert_eq!(envelope.version, version, "{name}");
        let result = match version {
            MotionVersion::V1 => read_legacy_v1_document(&envelope.fields)
                .map(|doc| encode_base(1.0, &doc.state, &doc.spans)),
            MotionVersion::V2 => {
                read_legacy_v2_document(&envelope.fields).map(|doc| encode_v2(&doc))
            }
            MotionVersion::V3 => {
                read_legacy_v3_document(&envelope.fields).map(|doc| encode_v3(&doc))
            }
            MotionVersion::V4 => {
                read_legacy_v4_document(&envelope.fields).map(|doc| encode_v4(&doc))
            }
            _ => unreachable!(),
        };
        let actual = match result {
            Ok(fields) => json!(["ok", fields]),
            Err(err) => json!(["error", err.diagnostic()]),
        };
        if name == "legal-end-key" {
            let path = "/1/spans/0/normal/1";
            assert_eq!(
                actual.pointer(path),
                Some(expected.pointer(path).unwrap()),
                "{name}: spans[0].normal[1] must be preserved; got {}",
                printable(&actual)
            );
            for channel in ["normal", "lateral", "roll", "target", "accel"] {
                let path = format!("/1/spans/0/{channel}");
                assert_eq!(
                    actual.pointer(&path),
                    Some(expected.pointer(&path).unwrap()),
                    "{name}: spans[0].{channel} keys must be preserved"
                );
            }
        }
        if name == "v4-handoffs" {
            for (i, span) in expected[1]["spans"].as_array().unwrap().iter().enumerate() {
                let want = span["definition"].as_str().unwrap();
                let got = actual[1]["spans"][i]["definition"].as_str();
                assert!(
                    got == Some(want),
                    "{name}: spans[{i}].definition: expected {want}, got {}",
                    got.map(str::to_owned).unwrap_or_else(|| printable(&actual))
                );
            }
        }
        if name.ends_with("-driven-distinct-target") {
            for field in ["target", "accel"] {
                let path = format!("/1/energy/{field}");
                assert_eq!(
                    actual.pointer(&path),
                    Some(expected.pointer(&path).unwrap()),
                    "{name}: energy.{field} binary64 bits"
                );
            }
        }
        assert!(
            actual == expected,
            "{name}: expected {}, got {}",
            printable(&expected),
            printable(&actual)
        );
    }
    assert!(matched > 0);
}

#[test]
fn preserves_legal_end_key() {
    compare(MotionVersion::V1, Some("legal-end-key"));
}

#[test]
fn legacy_v1_matches_pin() {
    compare(MotionVersion::V1, None);
}

#[test]
fn rejects_shared_transition_endpoint() {
    compare(MotionVersion::V2, Some("shared-target-endpoint"));
}

#[test]
fn legacy_v2_matches_pin() {
    compare(MotionVersion::V2, None);
}

#[test]
fn preserves_handoff_definitions() {
    compare(MotionVersion::V4, Some("v4-handoffs"));
}

#[test]
fn preserves_v3_driven_energy() {
    compare(MotionVersion::V3, Some("v3-driven-distinct-target"));
}

#[test]
fn preserves_v4_driven_energy() {
    compare(MotionVersion::V4, Some("v4-driven-distinct-target"));
}

#[test]
fn legacy_v3_v4_match_pin() {
    compare(MotionVersion::V3, None);
    compare(MotionVersion::V4, None);
}

fn read_and_save(case: &str, text: &str) -> (MotionVersion, FileRevision, Value, [String; 2]) {
    let envelope = read_ride_envelope(text).unwrap_or_else(|err| panic!("{case}: {err:?}"));
    let (fields, outputs) = match envelope.version {
        MotionVersion::V1 => read_legacy_v1_document(&envelope.fields).map(|doc| {
            (
                encode_base(1.0, &doc.state, &doc.spans),
                FORMATS.map(|r| save_legacy_v1_document(&doc, r)),
            )
        }),
        MotionVersion::V2 => read_legacy_v2_document(&envelope.fields).map(|doc| {
            (
                encode_v2(&doc),
                FORMATS.map(|r| save_legacy_v2_document(&doc, r)),
            )
        }),
        MotionVersion::V3 => read_legacy_v3_document(&envelope.fields).map(|doc| {
            let outputs = FORMATS.map(|r| save_legacy_v3_document(&doc, r));
            (encode_v3(&doc), outputs)
        }),
        MotionVersion::V4 => read_legacy_v4_document(&envelope.fields).map(|doc| {
            let outputs = FORMATS.map(|r| save_legacy_v4_document(&doc, r));
            (encode_v4(&doc), outputs)
        }),
        _ => panic!("{case}: expected legacy version"),
    }
    .unwrap_or_else(|err| panic!("{case}: {err:?}"));
    (envelope.version, envelope.revision, fields, outputs)
}

fn compare_saves(only: &[&str]) {
    let selected = |name: &str| only.is_empty() || only.contains(&name);
    let mut saves: BTreeMap<_, _> = SAVE_REFERENCE
        .lines()
        .filter_map(|line| {
            let (name, kex, ride): (String, String, String) = serde_json::from_str(line).unwrap();
            selected(&name).then_some((name, [kex, ride]))
        })
        .collect();
    if !only.is_empty() {
        assert_eq!(saves.len(), only.len(), "missing requested save reference");
    }
    for (group, cases, reference) in [
        ("v1", CASES, REFERENCE),
        ("v2", V2_CASES, V2_REFERENCE),
        ("v3-v4", V34_CASES, V34_REFERENCE),
    ] {
        assert_eq!(cases.lines().count(), reference.lines().count());
        for (row, reference) in cases.lines().zip(reference.lines()) {
            let (name, text): (String, String) = serde_json::from_str(row).unwrap();
            let case = format!("{group}/{name}");
            if !selected(&case) {
                continue;
            }
            let (expected_name, expected): (String, Value) =
                serde_json::from_str(reference).unwrap();
            assert_eq!(name, expected_name);
            if expected[0] != "ok" {
                continue;
            }
            let pinned = saves
                .remove(&case)
                .unwrap_or_else(|| panic!("{case}: missing pinned bytes"));
            let (version, _, original, outputs) = read_and_save(&case, &text);
            assert_eq!(
                original, expected[1],
                "{case}: original field bits and presence"
            );
            for (i, revision) in FORMATS.into_iter().enumerate() {
                let saved = format!("{case} {revision:?}");
                support::assert_bytes(&saved, &pinned[i], &outputs[i]);
                let (reopened_version, stamp, fields, resaves) = read_and_save(&saved, &outputs[i]);
                assert_eq!(
                    (reopened_version, stamp),
                    (version, revision),
                    "{saved}: reopened envelope"
                );
                assert_eq!(
                    fields, expected[1],
                    "{saved}: reopened field bits and presence"
                );
                for (j, target) in FORMATS.into_iter().enumerate() {
                    support::assert_bytes(
                        &format!("{saved} reopened as {target:?}"),
                        &pinned[j],
                        &resaves[j],
                    );
                }
            }
        }
    }
    assert!(
        saves.is_empty(),
        "unmatched save references: {:?}",
        saves.keys()
    );
}

#[test]
fn absent_and_empty_roll_keep_distinct_bytes() {
    compare_saves(&["v2/absent-roll", "v2/empty-roll"]);
}

#[test]
fn canonical_legacy_matches_pin_and_reopens() {
    compare_saves(&[]);
}
