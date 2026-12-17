use crate::{
    AccelerationLimit, Energy, FileRevision, Lane, LaneDocument, RegionSamples, RideState,
    SampledDocument, Shape,
};

/// Emit canonical v5 JSON from a validated lane document. `Stamped` writes the
/// native `.kex` revision; `Unmarked` writes legacy `.ride.json` bytes.
pub fn save_lane_document(doc: &LaneDocument, revision: FileRevision) -> String {
    save_document(revision, 5.0, &doc.state, |w| {
        w.number_field("length", doc.length);
        w.field("initialLanes");
        w.object(|w| {
            for (lane, seed) in Lane::ALL.into_iter().zip(&doc.initial_lanes) {
                if let Some(seed) = seed {
                    w.field(lane.name());
                    w.object(|w| {
                        w.enum_field("quantity", seed.quantity);
                        w.number_field("value", seed.value);
                    });
                }
            }
        });
        w.field("transitions");
        w.group('[', ']', |w| {
            for entry in &doc.transitions {
                w.entry();
                w.object(|w| {
                    w.enum_field("lane", entry.lane.name());
                    w.enum_field("quantity", entry.quantity);
                    w.number_field("start", entry.start);
                    w.number_field("end", entry.end);
                    w.number_field("to", entry.to);
                    w.field("shape");
                    w.object(|w| match &entry.shape {
                        Shape::Preset(id) => {
                            w.enum_field("id", id);
                            w.field("params");
                            w.text.push_str("null");
                        }
                        Shape::Bezier(params) => {
                            w.enum_field("id", "bezier");
                            w.field("params");
                            w.numbers(params);
                        }
                    });
                });
            }
        });
        save_energy(w, &doc.energy);
    })
}

/// Emit canonical v6 JSON from a validated sampled document. `Stamped` writes
/// the native `.kex` revision; `Unmarked` writes legacy `.ride.json` bytes.
pub fn save_sampled_document(doc: &SampledDocument, revision: FileRevision) -> String {
    save_document(revision, 6.0, &doc.state, |w| {
        w.number_field("length", doc.length);
        w.field("lanes");
        w.object(|w| {
            for (lane, regions) in Lane::ALL.into_iter().zip(&doc.lanes) {
                w.field(lane.name());
                w.group('[', ']', |w| {
                    for region in regions {
                        w.entry();
                        w.object(|w| {
                            w.number_field("start", region.start);
                            w.number_field("end", region.end);
                            match &region.samples {
                                RegionSamples::Free => w.enum_field("quantity", "free"),
                                RegionSamples::Values { quantity, values } => {
                                    w.enum_field("quantity", quantity);
                                    w.field("values");
                                    w.numbers(values);
                                }
                                RegionSamples::Driven {
                                    values,
                                    acceleration_limit,
                                } => {
                                    w.enum_field("quantity", "speedMps");
                                    w.field("values");
                                    w.numbers(values);
                                    w.field("accelerationLimit");
                                    match acceleration_limit {
                                        AccelerationLimit::Scalar(limit) => w.number(*limit),
                                        AccelerationLimit::PerTick(limits) => w.numbers(limits),
                                    }
                                }
                            }
                        });
                    }
                });
            }
        });
    })
}

pub(crate) fn save_energy(w: &mut Writer, energy: &Energy) {
    w.field("energy");
    w.object(|w| match *energy {
        Energy::Free => w.enum_field("kind", "free"),
        Energy::Driven { target, accel } => {
            w.enum_field("kind", "driven");
            w.number_field("target", target);
            w.number_field("accel", accel);
        }
    });
}

pub(crate) fn save_document(
    revision: FileRevision,
    version: f64,
    state: &RideState,
    motion: impl FnOnce(&mut Writer),
) -> String {
    let mut out = Writer::default();
    out.object(|w| {
        if revision == FileRevision::Stamped {
            w.number_field("kex", 1.0);
        }
        w.number_field("version", version);
        let i = &state.initial;
        w.field("initial");
        w.object(|w| {
            w.field("position");
            w.numbers(&i.position);
            w.field("rotation");
            w.numbers(&i.rotation);
            w.number_field("speed", i.speed);
        });
        let c = &state.constants;
        w.field("constants");
        w.object(|w| {
            w.number_field("g", c.g);
            w.number_field("heartToCom", c.heart_to_com);
            w.number_field("mass", c.mass);
            w.number_field("friction", c.friction);
            w.number_field("drag", c.drag);
            if let Some(offset) = c.heart_to_rail {
                w.number_field("heartToRail", offset);
            }
        });
        motion(w);
    });
    out.text.push('\n');
    out.text
}

#[derive(Default)]
pub(crate) struct Writer {
    text: String,
    depth: usize,
    has_entry: bool,
    decimal: ryu_js::Buffer,
}

impl Writer {
    fn newline(&mut self) {
        self.text.push('\n');
        for _ in 0..self.depth {
            self.text.push_str("  ");
        }
    }

    fn entry(&mut self) {
        if self.has_entry {
            self.text.push(',');
        }
        self.newline();
        self.has_entry = true;
    }

    fn group(&mut self, open: char, close: char, entries: impl FnOnce(&mut Self)) {
        let outer_has_entry = self.has_entry;
        self.has_entry = false;
        self.text.push(open);
        self.depth += 1;
        entries(self);
        self.depth -= 1;
        if self.has_entry {
            self.newline();
        }
        self.text.push(close);
        self.has_entry = outer_has_entry;
    }

    pub(crate) fn object(&mut self, fields: impl FnOnce(&mut Self)) {
        self.group('{', '}', fields);
    }

    pub(crate) fn field(&mut self, key: &str) {
        self.entry();
        self.text.push('"');
        self.text.push_str(key);
        self.text.push_str("\": ");
    }

    pub(crate) fn enum_field(&mut self, key: &str, name: &str) {
        // The validated schemas have only built-in enum strings, no user text.
        self.field(key);
        self.text.push('"');
        self.text.push_str(name);
        self.text.push('"');
    }

    fn number(&mut self, value: f64) {
        // ECMAScript formatting drops the sign of zero; the pin's saver keeps it.
        if value.to_bits() == (-0.0_f64).to_bits() {
            self.text.push_str("-0");
        } else {
            self.text.push_str(self.decimal.format_finite(value));
        }
    }

    pub(crate) fn number_field(&mut self, key: &str, value: f64) {
        self.field(key);
        self.number(value);
    }

    pub(crate) fn objects_field<T>(
        &mut self,
        key: &str,
        values: &[T],
        fields: impl Fn(&mut Self, &T),
    ) {
        self.field(key);
        self.group('[', ']', |w| {
            for value in values {
                w.entry();
                w.object(|w| fields(w, value));
            }
        });
    }

    pub(crate) fn numbers(&mut self, values: &[f64]) {
        self.group('[', ']', |w| {
            for &value in values {
                w.entry();
                w.number(value);
            }
        });
    }
}
