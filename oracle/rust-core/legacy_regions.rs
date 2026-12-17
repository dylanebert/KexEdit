mod legacy_fields;
#[path = "../../src/authoring/legacy_keys.rs"]
mod legacy_keys;
#[path = "../../src/authoring/legacy_regions.rs"]
mod legacy_regions;
mod legacy_spans;

fn main() {
    for (cases, reference) in [
        (
            include_str!("legacy-region-cases.tsv"),
            include_str!("legacy-region-reference.tsv"),
        ),
        (
            include_str!("legacy-span-cases.tsv"),
            include_str!("legacy-span-reference.tsv"),
        ),
    ] {
        let mut reference = reference.lines();
        for case in cases.split("\ncase\t").skip(1) {
            let (header, rows) = case.split_once('\n').unwrap();
            let fields: Vec<_> = header.split('\t').collect();
            let [name, version, motion @ ..] = fields.as_slice() else {
                panic!("invalid header")
            };
            let length = rows
                .lines()
                .filter_map(|line| {
                    let mut parts = line.split('\t');
                    match parts.next().unwrap() {
                        "T" | "R" => None,
                        _ => Some(parts.nth(1).unwrap().parse::<usize>().unwrap()),
                    }
                })
                .last()
                .unwrap();
            let (payload, title) = match motion {
                [] => (format!("{version}\n{rows}"), name.to_string()),
                [_, energy @ ..] => (
                    format!("{version}\t{}\n{rows}", energy.join("\t")),
                    format!("{name}\t{length}"),
                ),
            };
            assert_eq!(reference.next(), Some(title.as_str()));
            let (actual, intents) = match legacy_fields::decode(&payload, length) {
                Ok(result) => result,
                Err(error) => {
                    assert_eq!(
                        reference.next(),
                        Some(format!("error {error}").as_str()),
                        "{name}"
                    );
                    continue;
                }
            };
            for row in actual.lines() {
                assert_eq!(
                    reference.next(),
                    Some(row),
                    "{name}: first differing row (left: pin; right: native)"
                );
            }
            if let [speed, ..] = motion {
                legacy_spans::check_policy_boundary(name, speed.parse().unwrap(), &intents);
            }
        }
        assert_eq!(reference.next(), None);
    }
    println!("v1–v4: native regions and intents match pin; span policy checks pass");
}
