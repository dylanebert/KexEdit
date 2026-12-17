mod support;

use kexedit_authoring::{
    AccelerationLimit, FileRevision, Lane, MotionVersion, RegionSamples, SampledDocument,
    read_ride_envelope, read_sampled_document, save_sampled_document,
};
use serde_json::{Value, json};
use support::assert_bytes;

const CASES: &str = include_str!("../../../../oracle/rust-core/sampled-document-cases.jsonl");
const REFERENCE: &str =
    include_str!("../../../../oracle/rust-core/sampled-document-reference.jsonl");

fn bits(n: f64) -> String {
    format!("{:016x}", n.to_bits())
}

fn encode(doc: &SampledDocument) -> Value {
    let i = &doc.state.initial;
    let c = &doc.state.constants;
    let mut constants = json!({
        "g": bits(c.g), "heartToCom": bits(c.heart_to_com), "mass": bits(c.mass),
        "friction": bits(c.friction), "drag": bits(c.drag),
    });
    if let Some(offset) = c.heart_to_rail {
        constants["heartToRail"] = json!(bits(offset));
    }
    let values_bits = |values: &[f64]| values.iter().copied().map(bits).collect::<Vec<_>>();
    let lanes: serde_json::Map<_, _> = Lane::ALL
        .into_iter()
        .zip(&doc.lanes)
        .map(|(lane, regions)| {
            let regions = regions
                .iter()
                .map(|region| {
                    let mut fields = json!({"start": bits(region.start), "end": bits(region.end)});
                    match &region.samples {
                        RegionSamples::Free => fields["quantity"] = json!("free"),
                        RegionSamples::Values { quantity, values } => {
                            fields["quantity"] = json!(quantity);
                            fields["values"] = json!(values_bits(values));
                        }
                        RegionSamples::Driven {
                            values,
                            acceleration_limit,
                        } => {
                            fields["quantity"] = json!("speedMps");
                            fields["values"] = json!(values_bits(values));
                            fields["accelerationLimit"] = match acceleration_limit {
                                AccelerationLimit::Scalar(n) => json!(bits(*n)),
                                AccelerationLimit::PerTick(values) => json!(values_bits(values)),
                            };
                        }
                    }
                    fields
                })
                .collect();
            (lane.name().into(), Value::Array(regions))
        })
        .collect();
    json!({
        "version": bits(6.0), "initial": {"position": i.position.map(bits),
        "rotation": i.rotation.map(bits), "speed": bits(i.speed)}, "constants": constants,
        "length": bits(doc.length), "lanes": lanes,
    })
}

fn decode(text: &str) -> Value {
    let envelope = read_ride_envelope(text).expect("valid v6 envelope");
    assert_eq!(envelope.version, MotionVersion::V6);
    match read_sampled_document(&envelope.fields) {
        Ok(doc) => json!(["ok", encode(&doc)]),
        Err(err) => json!(["error", err.diagnostic()]),
    }
}

fn printable(value: &Value) -> String {
    if value[0] == "error" {
        let units: Vec<u16> = serde_json::from_value(value[1].clone()).unwrap();
        String::from_utf16_lossy(&units)
    } else {
        value.to_string()
    }
}

fn compare_pinned(only: Option<&str>) {
    assert_eq!(CASES.lines().count(), REFERENCE.lines().count());
    let mut matched = 0;
    for (case, reference) in CASES.lines().zip(REFERENCE.lines()) {
        let (name, text): (String, String) = serde_json::from_str(case).unwrap();
        if only.is_some_and(|only| only != name) {
            continue;
        }
        matched += 1;
        let (expected_name, expected): (String, Value) = serde_json::from_str(reference).unwrap();
        assert_eq!(name, expected_name);
        let actual = decode(&text);
        if name == "unequal-vector-at-nonzero-tick" && actual[0] == "ok" {
            let path = "/1/lanes/speed/2/accelerationLimit";
            assert_eq!(
                actual.pointer(path).expect("actual accelerationLimit"),
                expected.pointer(path).expect("pinned accelerationLimit"),
                "{name}: lanes.speed[2].accelerationLimit"
            );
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
fn coverage_gap_keeps_lane_region_and_tick() {
    compare_pinned(Some("coverage-gap"));
}

#[test]
fn nonzero_speed_region_keeps_limit_order() {
    compare_pinned(Some("unequal-vector-at-nonzero-tick"));
}

#[test]
fn sampled_document_matches_pin() {
    compare_pinned(None);
}

const SAVE_REFERENCE: &str =
    include_str!("../../../../oracle/rust-core/sampled-save-reference.jsonl");

fn read(case: &str, text: &str) -> (FileRevision, SampledDocument) {
    let envelope = read_ride_envelope(text).unwrap_or_else(|err| panic!("{case}: {err:?}"));
    assert_eq!(envelope.version, MotionVersion::V6, "{case}");
    let doc =
        read_sampled_document(&envelope.fields).unwrap_or_else(|err| panic!("{case}: {err:?}"));
    (envelope.revision, doc)
}

fn lookup(rows: &str, name: &str) -> Value {
    rows.lines()
        .map(|row| serde_json::from_str::<(String, Value)>(row).unwrap())
        .find_map(|(key, value)| (key == name).then_some(value))
        .unwrap_or_else(|| panic!("missing fixture: {name}"))
}

#[test]
fn equal_vector_keeps_canonical_bytes() {
    let name = "stamped-geometric-and-equal-vector";
    let text = lookup(CASES, name);
    let (_, doc) = read(name, text.as_str().unwrap());
    let (_, kex, _): (String, String, String) = SAVE_REFERENCE
        .lines()
        .map(|row| serde_json::from_str::<(String, String, String)>(row).unwrap())
        .find(|(key, _, _)| key == name)
        .unwrap();
    assert_bytes(
        name,
        &kex,
        &save_sampled_document(&doc, FileRevision::Stamped),
    );
}

#[test]
fn canonical_v6_matches_pin_and_reopens() {
    for row in SAVE_REFERENCE.lines() {
        let (name, kex, ride): (String, String, String) = serde_json::from_str(row).unwrap();
        let text = lookup(CASES, &name);
        let expected_fields = lookup(REFERENCE, &name);
        assert_eq!(expected_fields[0], "ok", "{name}");
        let (_, doc) = read(&name, text.as_str().unwrap());
        let formats = [
            (FileRevision::Stamped, &kex),
            (FileRevision::Unmarked, &ride),
        ];
        for (revision, expected) in formats {
            let case = format!("{name} {revision:?}");
            let output = save_sampled_document(&doc, revision);
            assert_bytes(&case, expected, &output);
            let (stamp, reopened) = read(&case, &output);
            assert_eq!(stamp, revision, "{case}: reopened revision");
            assert_eq!(
                encode(&reopened),
                expected_fields[1],
                "{case}: reopened fields"
            );
            for (target, expected) in formats {
                assert_bytes(
                    &format!("{case} reopened as {target:?}"),
                    expected,
                    &save_sampled_document(&reopened, target),
                );
            }
        }
    }
}
