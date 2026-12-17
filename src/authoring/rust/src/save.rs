use crate::{
    AccelerationLimit, Energy, FileRevision, HandoffParameters, KeyEase, Lane, LaneDocument,
    LegacySpan, LegacyV1Document, LegacyV2Document, LegacyV3Document, LegacyV4Document,
    RegionSamples, RideState, SampledDocument, Shape, TargetShape,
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

/// Emit canonical v1 JSON from a validated document in the requested file revision.
pub fn save_legacy_v1_document(doc: &LegacyV1Document, revision: FileRevision) -> String {
    save_document(revision, 1.0, &doc.state, |w| save_key_spans(w, &doc.spans))
}

/// Emit canonical v2 JSON, retaining the presence of optional transition fields.
pub fn save_legacy_v2_document(doc: &LegacyV2Document, revision: FileRevision) -> String {
    save_document(revision, 2.0, &doc.state, |w| {
        save_key_spans(w, &doc.spans);
        w.objects_field("targetTransitions", &doc.target_transitions, |w, entry| {
            w.number_field("start", entry.start);
            w.number_field("end", entry.end);
            w.number_field("destination", entry.destination);
            if let Some(shape) = entry.shape {
                w.enum_field(
                    "shape",
                    match shape {
                        TargetShape::Linear => "linear",
                        TargetShape::Cubic => "cubic",
                        TargetShape::Custom => "custom",
                    },
                );
            }
            if let Some(bias) = entry.bias {
                w.number_field("bias", bias);
            }
            if let Some(seed) = &entry.seed {
                w.field("seed");
                w.numbers(seed);
            }
            if let Some(keys) = &entry.keys {
                w.objects_field("keys", keys, |w, key| {
                    w.number_field("offset", key.offset);
                    w.number_field("value", key.value);
                });
            }
        });
        if let Some(roll) = &doc.roll_transitions {
            w.objects_field("rollTransitions", roll, |w, entry| {
                w.number_field("start", entry.start);
                w.number_field("end", entry.end);
                w.number_field("destination", entry.destination);
                w.enum_field("shape", "cubic");
            });
        }
    })
}

/// Emit canonical v3 JSON without converting the body-rate span or energy.
pub fn save_legacy_v3_document(doc: &LegacyV3Document, revision: FileRevision) -> String {
    save_document(revision, 3.0, &doc.state, |w| {
        let span = &doc.span;
        w.field("span");
        w.object(|w| {
            w.enum_field("definition", "body-rates");
            w.number_field("start", span.start);
            w.number_field("end", span.end);
            w.field("parameters");
            w.object(|w| {
                w.number_field("pitchRadPerSecond", span.pitch_rad_per_second);
                w.number_field("yawRadPerSecond", span.yaw_rad_per_second);
                w.number_field("rollRadPerSecond", span.roll_rad_per_second);
            });
        });
        save_energy(w, &doc.energy);
    })
}

/// Emit canonical v4 JSON in authored span order and units.
pub fn save_legacy_v4_document(doc: &LegacyV4Document, revision: FileRevision) -> String {
    save_document(revision, 4.0, &doc.state, |w| {
        w.objects_field("spans", &doc.spans, |w, span| {
            w.enum_field(
                "definition",
                match span.parameters {
                    HandoffParameters::Forces { .. } => "forces",
                    HandoffParameters::Geometry { .. } => "geometry",
                },
            );
            w.number_field("start", span.start);
            w.number_field("end", span.end);
            w.field("parameters");
            w.object(|w| match span.parameters {
                HandoffParameters::Forces {
                    normal_g,
                    lateral_g,
                    roll_rad_per_second,
                } => {
                    w.number_field("normalG", normal_g);
                    w.number_field("lateralG", lateral_g);
                    w.number_field("rollRadPerSecond", roll_rad_per_second);
                }
                HandoffParameters::Geometry {
                    pitch_rad_per_meter,
                    yaw_rad_per_meter,
                    roll_rad_per_meter,
                } => {
                    w.number_field("pitchRadPerMeter", pitch_rad_per_meter);
                    w.number_field("yawRadPerMeter", yaw_rad_per_meter);
                    w.number_field("rollRadPerMeter", roll_rad_per_meter);
                }
            });
        });
        save_energy(w, &doc.energy);
    })
}

fn save_key_spans(w: &mut Writer, spans: &[LegacySpan]) {
    w.objects_field("spans", spans, |w, span| {
        w.number_field("start", span.start);
        w.number_field("end", span.end);
        for (channel, keys) in [
            ("normal", &span.normal),
            ("lateral", &span.lateral),
            ("roll", &span.roll),
            ("target", &span.target),
            ("accel", &span.accel),
        ] {
            w.objects_field(channel, keys, |w, key| {
                w.number_field("tick", key.tick);
                w.number_field("value", key.value);
                w.enum_field(
                    "ease",
                    match key.ease {
                        KeyEase::Hold => "hold",
                        KeyEase::Linear => "linear",
                    },
                );
            });
        }
    });
}

fn save_energy(w: &mut Writer, energy: &Energy) {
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

fn save_document(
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
struct Writer {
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

    fn object(&mut self, fields: impl FnOnce(&mut Self)) {
        self.group('{', '}', fields);
    }

    fn field(&mut self, key: &str) {
        self.entry();
        self.text.push('"');
        self.text.push_str(key);
        self.text.push_str("\": ");
    }

    fn enum_field(&mut self, key: &str, name: &str) {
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

    fn number_field(&mut self, key: &str, value: f64) {
        self.field(key);
        self.number(value);
    }

    fn objects_field<T>(&mut self, key: &str, values: &[T], fields: impl Fn(&mut Self, &T)) {
        self.field(key);
        self.group('[', ']', |w| {
            for value in values {
                w.entry();
                w.object(|w| fields(w, value));
            }
        });
    }

    fn numbers(&mut self, values: &[f64]) {
        self.group('[', ']', |w| {
            for &value in values {
                w.entry();
                w.number(value);
            }
        });
    }
}
