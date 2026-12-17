//! Edit state for a resolved-input march. This does not resolve policies or publish poses.

use super::{Input, State};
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
    initial: Option<State>,
    inputs: Vec<Input>,
    pending: usize,
    end_reason: EndReason,
    end_tick: usize,
}

impl Execution {
    pub fn new(tick_capacity: usize, chunk: NonZeroUsize) -> Self {
        Self {
            tick_capacity,
            chunk,
            initial: None,
            inputs: Vec::new(),
            pending: 0,
            end_reason: EndReason::Complete,
            end_tick: 0,
        }
    }

    pub fn set_initial(&mut self, state: State) {
        self.initial = Some(state);
        self.pending = 0;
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
        self.end_tick = self.inputs.len();
        // Tick zero carries row zero as well as tick one. Other rows first appear
        // in their outgoing step's destination tick.
        self.pending = self.pending.min(if from == 0 { 0 } else { from + 1 });
        Ok(())
    }

    pub fn restart_chunk(&self) -> usize {
        self.pending.min(self.count()).saturating_sub(1) / self.chunk.get()
    }
}

#[cfg(test)]
#[path = "execution_test.rs"]
mod tests;
