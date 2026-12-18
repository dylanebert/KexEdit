//! Restartable resolved-input march. This does not resolve policies or publish poses.

use super::{march, publication::Row, Input, State};
use std::num::NonZeroUsize;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum EndReason {
    Complete,
    Stalled,
    Unsatisfiable,
}

pub struct Execution {
    tick_capacity: usize,
    chunk: NonZeroUsize,
    dt: f64,
    initial: Option<State>,
    inputs: Vec<Input>,
    pending: usize,
    unpublished: usize,
    end_reason: EndReason,
    end_tick: usize,
    ticks: Vec<Row>,
    checkpoints: Vec<State>,
}

impl Execution {
    /// The tick duration is fixed for the lifetime of the checkpoints.
    pub fn new(tick_capacity: usize, chunk: NonZeroUsize, dt: f64) -> Self {
        Self {
            tick_capacity,
            chunk,
            dt,
            initial: None,
            inputs: Vec::new(),
            pending: 0,
            unpublished: 0,
            end_reason: EndReason::Complete,
            end_tick: 0,
            ticks: Vec::new(),
            checkpoints: Vec::new(),
        }
    }

    pub fn set_initial(&mut self, state: State) {
        self.initial = Some(state);
        self.invalidate_from(0);
    }

    pub fn initial(&self) -> Option<State> {
        self.initial
    }

    pub fn inputs(&self) -> &[Input] {
        &self.inputs
    }

    pub fn count(&self) -> usize {
        if self.inputs.is_empty() {
            0
        } else {
            self.inputs.len() + 1
        }
    }

    pub fn end_tick(&self) -> usize {
        self.end_tick
    }

    pub fn end_reason(&self) -> EndReason {
        self.end_reason
    }

    /// Endpoint validation precedes replacement. Like the reference, once replacement
    /// starts, an empty or oversized batch leaves no active rows.
    pub fn set_inputs(
        &mut self,
        rows: &[Input],
        reason: EndReason,
        end_tick: f64,
    ) -> Result<(), String> {
        if end_tick != rows.len() as f64 {
            let mut number = ryu_js::Buffer::new();
            return Err(format!(
                "ride inputs: endTick {} does not match count {}",
                number.format(end_tick),
                rows.len() + 1
            ));
        }
        self.inputs.clear();
        self.edit_inputs(0, rows)?;
        self.end_reason = reason;
        Ok(())
    }

    /// Overwrite at an existing row or append at the end. A rejection changes nothing.
    /// Extending the table advances its endpoint, not the caller-supplied end reason.
    pub fn edit_inputs(&mut self, from: usize, rows: &[Input]) -> Result<(), String> {
        if rows.is_empty() {
            return Err("ride inputs: expected at least one row".into());
        }
        if from > self.inputs.len() {
            let last = self.count() as i128 - 1;
            return Err(format!("ride inputs: row {from} leaves a gap after {last}"));
        }
        // Both terms are bounded by slice lengths of multi-byte Input values.
        let end = from + rows.len();
        let next = self.count().max(end + 1);
        if next > self.tick_capacity {
            return Err(format!(
                "ride capacity: {next} ticks exceed {}",
                self.tick_capacity
            ));
        }
        let overwrite = (self.inputs.len() - from).min(rows.len());
        self.inputs[from..from + overwrite].copy_from_slice(&rows[..overwrite]);
        self.inputs.extend_from_slice(&rows[overwrite..]);
        // New slots start zeroed; inactive slots retain their last packed bytes.
        if next > self.ticks.len() {
            self.ticks.resize_with(next, Row::default);
        }
        self.end_tick = self.inputs.len();
        // Tick zero carries row zero as well as tick one. Other rows first appear
        // in their outgoing step's destination tick.
        self.invalidate_from(if from == 0 { 0 } else { from + 1 });
        Ok(())
    }

    fn invalidate_from(&mut self, tick: usize) {
        self.pending = self.pending.min(tick);
        self.unpublished = self.unpublished.min(tick);
    }

    fn restart_for(&self, tick: usize) -> usize {
        // An edit at the boundary's incoming step must restart before the boundary.
        tick.min(self.count()).saturating_sub(1) / self.chunk.get()
    }

    pub fn restart_chunk(&self) -> usize {
        self.restart_for(self.pending)
    }

    pub(crate) fn publication_boundary(&self) -> (usize, usize) {
        let chunk = self.chunk.get();
        (self.restart_for(self.unpublished) * chunk, chunk)
    }

    pub(crate) fn mark_published(&mut self) {
        self.unpublished = usize::MAX;
    }

    /// Active raw slots: zero until first written, then retained until marched again.
    pub fn ticks(&self) -> &[Row] {
        &self.ticks[..self.count()]
    }

    /// Full-precision states from the most recent march, at ticks 0, chunk, ...
    pub fn checkpoints(&self) -> &[State] {
        &self.checkpoints
    }

    /// Refresh the active tick range and return the restart chunk used.
    pub fn march(&mut self) -> Result<usize, &'static str> {
        let initial = self.initial.ok_or("ride march: no initial state")?;
        let restart = self.restart_chunk();
        let chunk = self.chunk.get();
        let start = restart * chunk;
        let state = if restart == 0 {
            initial
        } else {
            self.checkpoints[restart]
        };
        self.checkpoints.truncate(restart);
        let count = self.count();
        if count != 0 {
            let slots = &mut self.ticks[start..count];
            for (offset, (slot, state)) in slots
                .iter_mut()
                .zip(march(state, &self.inputs[start..], self.dt))
                .enumerate()
            {
                let tick = start + offset;
                if tick % chunk == 0 {
                    self.checkpoints.push(state);
                }
                *slot = Row::pack(state, self.inputs[tick.saturating_sub(1)]);
            }
        }
        self.pending = usize::MAX;
        Ok(restart)
    }
}

#[cfg(test)]
#[path = "execution_test.rs"]
mod tests;
