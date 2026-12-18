//! Small release probes for direct execution and logical layout guards.

use super::{first_difference, march, state_bits};
use crate::{
    execution::{EndReason, Execution},
    motion::capacities,
    path_execution::PathExecution,
    policy::Constants,
    publication::{floats, validate, Header, VERSION},
    Input, State,
};

#[path = "validation_fixture.rs"]
mod validation_fixture;

/// Trusted fixture text in the source buffer; diagnostic (or `ok`) in message.
#[no_mangle]
unsafe extern "C" fn validatePackedFixture(
    source: *const u8,
    bytes: u32,
    _output: *mut f64,
    message: *mut u8,
) -> u32 {
    let input = std::str::from_utf8(std::slice::from_raw_parts(source, bytes as usize)).unwrap();
    copy_diagnostic(validation_fixture::run(input), message)
}

const ZERO: Input = Input {
    omega: [0.0; 3],
    a: 0.0,
};
const CHANGE: Input = Input {
    omega: [0.125; 3],
    a: 1.0,
};
const INITIAL: State = State {
    position: [0.0; 3],
    rotation: [0.0, 0.0, 0.0, 1.0],
    speed: 2.0,
    distance: 0.0,
};

fn input_operation(case: u32, pinned: Option<&[f64]>) -> Result<String, String> {
    const RATE: f64 = 1.0;
    let mut ride = PathExecution::new(
        Execution::new(8, 4.try_into().unwrap(), 1.0 / RATE),
        64,
        0.5,
    );
    let exec = ride.execution_mut();
    exec.set_initial(INITIAL);
    let rows = [Input { a: 1.0, ..ZERO }, ZERO, ZERO, ZERO, ZERO, ZERO];
    exec.set_inputs(&rows, EndReason::Stalled, 6.0)?;
    ride.pass()?;

    let front = |ride: &PathExecution| -> Result<_, String> {
        let path = ride.raw_path()?;
        let h = &path.header;
        Ok((
            path.generation,
            h.version,
            h.count,
            h.spacing.to_bits(),
            h.length.to_bits(),
            path.poses
                .iter()
                .map(|p| p.map(f32::to_bits))
                .collect::<Vec<_>>(),
        ))
    };
    let published = front(&ride)?;
    let exec = ride.execution_mut();
    let ticks = floats(exec.ticks()).to_vec();
    let checkpoints = |exec: &Execution| {
        exec.checkpoints()
            .iter()
            .flat_map(state_bits)
            .collect::<Vec<_>>()
    };
    let boundaries = checkpoints(exec);
    let error = match case {
        0 => exec.edit_inputs(20, &[]),
        1 => exec.edit_inputs(7, &[CHANGE; 2]),
        2 => exec.edit_inputs(6, &[CHANGE; 2]),
        3 => exec.edit_inputs(0, &[CHANGE; 8]),
        4 => exec.set_inputs(&[CHANGE], EndReason::Complete, 0.5),
        5 => exec.set_inputs(&[], EndReason::Complete, 1.0),
        6 => exec.set_inputs(&[CHANGE; 8], EndReason::Complete, 7.0),
        7 => exec.set_inputs(&[], EndReason::Complete, 0.0),
        8 => exec.set_inputs(&[CHANGE; 8], EndReason::Complete, 8.0),
        9 => exec.set_inputs(&[CHANGE], EndReason::Complete, f64::NAN),
        10 => exec.set_inputs(&[CHANGE], EndReason::Complete, f64::INFINITY),
        13 => exec.set_inputs(&[CHANGE; 2], EndReason::Complete, 2.0),
        _ => return Err("unknown input fixture".into()),
    };
    let shrink = case == 13;
    let result = if shrink {
        error?;
        "ok".into()
    } else {
        error.err().ok_or("operation unexpectedly accepted")?
    };
    let cleared = matches!(case, 7 | 8);
    let expected: &[Input] = if shrink {
        &[CHANGE; 2]
    } else if cleared {
        &[]
    } else {
        &rows
    };
    let raw = floats(exec.ticks());
    let reason = match exec.end_reason() {
        EndReason::Complete => 0.0,
        EndReason::Stalled => 1.0,
        EndReason::Unsatisfiable => 2.0,
    };
    let view = [
        VERSION as f64,
        exec.count() as f64,
        RATE,
        exec.end_tick() as f64,
        reason,
        raw.len() as f64,
    ];
    let unchanged = [VERSION as f64, 7.0, RATE, 6.0, 1.0, ticks.len() as f64];
    let pinned = pinned.unwrap_or(&unchanged);
    if view != pinned {
        return Err(format!("raw view before march (version, count, rate, endTick, reason, floats): expected {pinned:?}, got {view:?}"));
    }
    if !exec
        .inputs()
        .iter()
        .map(|i| (i.omega, i.a))
        .eq(expected.iter().map(|i| (i.omega, i.a)))
    {
        return Err("operation changed input rows out of order".into());
    }
    if first_difference(raw, &ticks[..raw.len()]).is_some()
        || checkpoints(exec) != boundaries
        || front(&ride)? != published
    {
        return Err("operation changed visible tick bytes, checkpoints, or published path".into());
    }
    if shrink {
        return Ok(result);
    }
    let expected = if cleared { (0, 0) } else { (1, 2) };
    let actual = march(ride.execution_mut())?;
    if actual != expected {
        return Err(format!(
            "next march: restart {}, steps {}; expected restart {}, steps {}",
            actual.0, actual.1, expected.0, expected.1
        ));
    }
    let exec = ride.execution_mut();
    if cleared {
        if !exec.ticks().is_empty() || !exec.checkpoints().is_empty() {
            return Err("failed replacement left an active prefix after march".into());
        }
        if ride.pass().err().as_deref() != Some("ride resample: nothing marched")
            || front(&ride)? != published
        {
            return Err("pass after failed replacement did not retain the published path".into());
        }
        ride.execution_mut()
            .set_inputs(&rows, EndReason::Complete, 6.0)?;
    } else if first_difference(floats(exec.ticks()), &ticks).is_some()
        || checkpoints(exec) != boundaries
    {
        return Err("next march changed unchanged ticks or checkpoints".into());
    }
    let pass = ride.pass()?;
    let after = front(&ride)?;
    let expected_restart = if cleared { 0 } else { 1 };
    // Boundary tick 4 is at 11.5 m, station index 23, pose chunk 5.
    let dirty_start = if cleared { 0 } else { 5 };
    if pass.restart != expected_restart
        || pass.dirty != (dirty_start..published.2.div_ceil(4))
        || after
            != (
                published.0 + 1,
                published.1,
                published.2,
                published.3,
                published.4,
                published.5,
            )
    {
        return Err(format!("next publication: {pass:?}; expected restart {expected_restart}, dirty start {dirty_start}, and identical path at generation 2"));
    }
    Ok(result)
}

fn raw_lifecycle(mut pin: &[f64]) -> Result<String, String> {
    let mut exec = Execution::new(8, 4.try_into().unwrap(), 1.0);
    exec.set_initial(INITIAL);
    let mut snap = |name: &str, exec: &Execution| -> Result<(), String> {
        let word_count = pin[1] as usize * 16;
        let (expected, rest) = pin.split_at(6 + word_count);
        pin = rest;
        let raw = floats(exec.ticks());
        let header = [
            VERSION as f64,
            exec.count() as f64,
            1.0,
            exec.end_tick() as f64,
            (exec.end_reason() == EndReason::Stalled) as u32 as f64,
            exec.restart_chunk() as f64,
        ];
        if header != expected[..6] || raw.len() != word_count {
            return Err(format!(
                "{name}: header/restart {header:?}, {} words; expected {:?}, {word_count} words",
                raw.len(),
                &expected[..6]
            ));
        }
        if let Some(word) = raw
            .iter()
            .zip(&expected[6..])
            .position(|(a, b)| a.to_bits() != *b as u32)
        {
            return Err(format!(
                "{name}: tick {} lane {} changed: got {:08x}, expected {:08x}",
                word / 16,
                word % 16,
                raw[word].to_bits(),
                expected[6 + word] as u32
            ));
        }
        Ok(())
    };
    snap("empty", &exec)?;
    exec.set_inputs(&[Input { a: 1.0, ..ZERO }, ZERO], EndReason::Stalled, 2.0)?;
    snap("first set", &exec)?;
    exec.march()?;
    snap("short march", &exec)?;
    exec.edit_inputs(2, &[ZERO; 5])?;
    snap("append exact fit", &exec)?;
    exec.march()?;
    snap("first march", &exec)?;
    exec.set_inputs(&[ZERO; 2], EndReason::Complete, 2.0)?;
    snap("shrink", &exec)?;
    exec.march()?;
    snap("shrunken march", &exec)?;
    exec.set_inputs(&[ZERO; 7], EndReason::Complete, 7.0)?;
    snap("regrow old slots", &exec)?;
    exec.march()?;
    snap("regrown march", &exec)?;
    if exec.edit_inputs(7, &[ZERO]).err().as_deref() != Some("ride capacity: 9 ticks exceed 8") {
        return Err("refused edit: expected capacity error".into());
    }
    snap("refused edit", &exec)?;
    exec.edit_inputs(5, &[Input { a: 2.0, ..ZERO }])?;
    snap("late edit pending", &exec)?;
    if march(&mut exec)? != (1, 3) {
        return Err("late restart: expected chunk 1 and 3 steps".into());
    }
    snap("late restart", &exec)?;
    if exec
        .set_inputs(&[], EndReason::Complete, 0.0)
        .err()
        .as_deref()
        != Some("ride inputs: expected at least one row")
    {
        return Err("failed replacement: expected empty-batch error".into());
    }
    snap("failed replacement", &exec)?;
    exec.march()?;
    snap("empty march", &exec)?;
    exec.set_inputs(&[ZERO; 7], EndReason::Complete, 7.0)?;
    snap("regrow after failure", &exec)?;
    exec.march()?;
    snap("recovery march", &exec)?;
    Ok("ok".into())
}

fn raw_overflow() -> Result<String, String> {
    let rate = 1e40;
    let mut ride = PathExecution::new(Execution::new(2, 4.try_into().unwrap(), 1.0 / rate), 4, 0.5);
    ride.execution_mut().set_initial(State {
        speed: rate,
        ..INITIAL
    });
    ride.execution_mut()
        .set_inputs(&[ZERO], EndReason::Complete, 1.0)?;
    let pass = ride.pass()?;
    let header = Header {
        version: VERSION,
        count: ride.execution().count(),
        rate,
        end_tick: ride.execution().end_tick(),
        constants: Constants {
            g: 10.0,
            heart_to_com: 0.0,
            heart_to_rail: None,
            mass: 1.0,
            friction: 0.0,
            drag: 0.0,
        },
    };
    let raw = ride.execution().ticks();
    if pass.generation != 1
        || ride.path()?.header.count != 3
        || header.count != 2
        || raw.len() != 2
        || raw[0].speed != f32::INFINITY
        || raw[1].speed != f32::INFINITY
        || raw[1].distance != 1.0
    {
        return Err("expected raw +Infinity speeds with finite travel and a published path".into());
    }
    let error = validate(&header, floats(raw))
        .err()
        .ok_or("validated read accepted overflow")?;
    Ok(error)
}

#[no_mangle]
unsafe extern "C" fn executionGuard(
    source: *const f64,
    case: u32,
    _output: *mut f64,
    message: *mut u8,
) -> u32 {
    let result = match case {
        3 | 7 | 8 | 13 => input_operation(case, Some(std::slice::from_raw_parts(source, 6))),
        0..=10 => input_operation(case, None),
        11 => raw_overflow(),
        12 => Ok(capacities(*source as usize, *source.add(1), 0.5)
            .map(|(ticks, poses)| format!("{ticks} ticks, {poses} poses"))
            .unwrap_or_else(|error| error)),
        14 => raw_lifecycle(std::slice::from_raw_parts(source.add(1), *source as usize)),
        _ => Err("unknown execution guard".into()),
    };
    copy_diagnostic(
        result.unwrap_or_else(|error| format!("probe failed: {error}")),
        message,
    )
}

unsafe fn copy_diagnostic(text: String, message: *mut u8) -> u32 {
    let len = text.len().min(256);
    message.copy_from_nonoverlapping(text.as_ptr(), len);
    len as u32
}
