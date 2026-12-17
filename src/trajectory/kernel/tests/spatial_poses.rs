use kexedit_trajectory_kernel::spatial::prepare;

#[test]
fn departing_frame() {
    let distances = [0., 1., 1., 1., 2.];
    let distance = |i| distances[i];
    let prepared = prepare(distances.len(), distance, 0.5, 5).unwrap();
    let arriving = [0., 0., 0., 1.];
    let departing = [0., 0., 1., 0.];
    let frame = |i| {
        (
            [0., 0., -f64::from(distances[i])],
            if i < 3 { arriving } else { departing },
        )
    };
    prepared.resample(frame, distance, |i, p, q| {
        assert_eq!(p, [0., 0., -(i as f32) * 0.5], "gap station {i} position");
        assert_eq!(
            q,
            if i < 2 { arriving } else { departing }.map(|x| x as f32),
            "gap station {i} ({} m) rotation",
            i as f64 * 0.5
        );
    });
}
