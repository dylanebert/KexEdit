use kexedit_trajectory_kernel::spatial::{prepare, PrepareError};
use std::{fmt::Debug, str::FromStr};

const REFERENCE: &str =
    include_str!("../../../../oracle/rust-core/spatial-preparation-reference.tsv");

fn list<T: FromStr>(field: &str) -> Vec<T>
where
    T::Err: Debug,
{
    if field == "-" {
        return Vec::new();
    }
    field.split(',').map(|s| s.parse().unwrap()).collect()
}

fn compare(row: &str) {
    let fields: Vec<_> = row.split('\t').collect();
    let [name, distances, spacing, capacity, verdict, sigma, spans, stations] = fields[..] else {
        panic!("bad spatial reference row: {row}");
    };
    let distances = list::<f32>(distances);
    let result = prepare(
        distances.len(),
        |i| distances[i],
        spacing.parse().unwrap(),
        capacity.parse().unwrap(),
    );
    match verdict {
        "nothing-marched" => assert_eq!(
            result.unwrap_err(),
            PrepareError::NothingMarched,
            "{name}: verdict"
        ),
        "pose-capacity" => assert_eq!(
            result.unwrap_err(),
            PrepareError::PoseCapacity,
            "{name}: verdict"
        ),
        "ok" => {
            let prepared =
                result.unwrap_or_else(|error| panic!("{name}: unexpected refusal: {error:?}"));
            let sigma = list::<f64>(sigma);
            assert_eq!(prepared.sigma, sigma, "{name}: cumulative distance by tick");
            assert_eq!(prepared.length(), *sigma.last().unwrap(), "{name}: length");
            assert_eq!(
                prepared.spans,
                list::<u32>(spans),
                "{name}: moving span starts"
            );
            let expected = list::<f64>(stations);
            assert_eq!(
                prepared.stations().len(),
                expected.len(),
                "{name}: pose count"
            );
            for (i, (actual, expected)) in prepared.stations().zip(expected).enumerate() {
                assert_eq!(actual, expected, "{name}: station {i}");
            }
        }
        _ => panic!("bad verdict: {verdict}"),
    }
}

#[test]
fn reversal() {
    compare(
        REFERENCE
            .lines()
            .find(|row| row.starts_with("reversal\t"))
            .unwrap(),
    );
}

#[test]
fn remaining_pin_cases() {
    for row in REFERENCE
        .lines()
        .skip(1)
        .filter(|row| !row.starts_with("reversal\t"))
    {
        compare(row);
    }
}

#[test]
fn indeterminate_travel_is_not_pose_overflow() {
    let distances = [0.0, f32::INFINITY, f32::INFINITY];
    let error = prepare(distances.len(), |i| distances[i], 0.5, 4).unwrap_err();
    assert_eq!(error, PrepareError::InvalidDistance);
}

#[test]
fn unrepresentable_pose_count_refuses() {
    let error = prepare(2, |i| i as f32, f64::MIN_POSITIVE, usize::MAX).unwrap_err();
    assert_eq!(error, PrepareError::PoseCapacity);
}
