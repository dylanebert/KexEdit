// Native inspection stdout; document and edit artifacts still use JSON.
function fields(text: string, first = "Verdict") {
    if (!text.endsWith("\n")) throw new Error("Incomplete inspection result");
    const rows = new Map<string, string>();
    for (const line of text.slice(0, -1).split("\n")) {
        const split = line.indexOf(": ");
        const key = line.slice(0, split);
        if (split < 1 || rows.has(key)) throw new Error(`Invalid inspection field: ${line}`);
        rows.set(key, line.slice(split + 2));
    }
    if (rows.keys().next().value !== first) throw new Error(`Missing initial ${first} field`);
    function take(key: string) {
        const value = rows.get(key);
        if (value === undefined) throw new Error(`Missing inspection field: ${key}`);
        rows.delete(key);
        return value;
    }
    const unit = (label: string, symbol: string) => take(`${label} [${symbol}]`);
    return {
        take, unit,
        scalar: (label: string, symbol: string) => decimal(unit(label, symbol)),
        done() {
            if (rows.size) throw new Error(`Unexpected inspection fields: ${[...rows.keys()].join(", ")}`);
        },
    };
}

function decimal(text: string) {
    const value = Number(text);
    if (!/^-?\d+(?:\.\d+)?(?:e[+-]?\d+)?$/.test(text) || !Number.isFinite(value))
        throw new Error(`Invalid inspection number: ${text}`);
    return value;
}

function tick(text: string) {
    const value = Number(text);
    if (!/^\d+$/.test(text) || !Number.isSafeInteger(value)) throw new Error(`Invalid tick: ${text}`);
    return value;
}

type Fields = ReturnType<typeof fields>;

function verdict(f: Fields) {
    const endReason = f.take("Verdict");
    const ticks = /^([0-9]+) of ([0-9]+)$/.exec(f.take("Ticks"));
    if (!ticks) throw new Error("Invalid solved/authored ticks");
    const endTick = tick(ticks[1]), length = tick(ticks[2]);
    if (endReason === "complete") return { length, endTick, endReason, refusal: null };
    if (endReason !== "stalled" && endReason !== "unsatisfiable") throw new Error(`Invalid solve verdict: ${endReason}`);
    const refusalTick = tick(f.take("Refusal tick")), lane = f.take("Refusal lane");
    if (lane !== "energy" && lane !== "forces") throw new Error(`Invalid refusal lane: ${lane}`);
    const quantity = lane === "forces" ? f.take("Refusal quantity") : undefined;
    const threshold = quantity === undefined ? ["m/s", ""] :
        quantity === "speed magnitude" ? ["m/s", ">= "] :
        quantity === "normal discriminant" ? ["m²/s²", ">= "] :
        quantity === "lateral denominator × speed" ? ["m²/s²", "> "] : undefined;
    if (!threshold) throw new Error(`Invalid refusal quantity: ${quantity}`);
    const [unit, comparison] = threshold;
    const need = f.unit("Need", unit);
    if (!need.startsWith(comparison)) throw new Error(`Invalid comparison for ${quantity}: ${need}`);
    return { length, endTick, endReason, refusal: {
        reason: endReason, tick: refusalTick, lane, ...(quantity === undefined ? {} : { quantity }),
        need: decimal(need.slice(comparison.length)), have: f.scalar("Have", unit),
    } };
}

export function parseSolve(text: string) {
    const f = fields(text), result = verdict(f);
    function components(label: string, unit: string, count: number) {
        const values = f.unit(label, unit).split(" ");
        if (values.length !== count) throw new Error(`Expected ${count} ${label} components`);
        return values.map(decimal);
    }
    const endpoint = {
        position: components("Position", "m", 3),
        rotation: components("Rotation", "xyzw", 4),
        omega: components("Omega", "rad/s", 3),
        speed: f.scalar("End speed", "m/s"), distance: f.scalar("Signed distance", "m"),
        a: f.scalar("End acceleration", "m/s²"),
    };
    function range(label: string, unit: string) {
        const bounds = /^min (\S+) @(\d+) max (\S+) @(\d+)$/.exec(f.unit(label, unit));
        if (!bounds) throw new Error(`Invalid ${label} extrema`);
        const [, min, minTick, max, maxTick] = bounds;
        return { min: { value: decimal(min), tick: tick(minTick) }, max: { value: decimal(max), tick: tick(maxTick) } };
    }
    const extremes = { height: range("Height", "m"), speed: range("Speed", "m/s"),
        normal: range("Normal", "g"), lateral: range("Lateral", "g") };
    f.done();
    return { ...result, endpoint, extremes };
}

export function parseSample(text: string) {
    const f = fields(text, "Input step");
    const input = /^(\d+) \(starts at tick \1\)$/.exec(f.take("Input step"));
    if (!input) throw new Error("Invalid input step");
    const step = tick(input[1]);
    const lane = (label: string) => {
        const row = f.take(label);
        if (row === "free") return { quantity: "free" };
        const driven = /^speedMps (\S+) m\/s; accel limit (\S+) m\/s²$/.exec(row);
        if (driven) return { quantity: "speedMps", value: decimal(driven[1]), accelerationLimit: decimal(driven[2]) };
        const angular = /^(\S+) (\S+) (\S+)$/.exec(row);
        if (angular) {
            const [, quantity, value, unit] = angular;
            const expected = quantity === "normalG" || quantity === "lateralG" ? "g" :
                /^(pitch|yaw|roll)RadPerSecond$/.test(quantity) ? "rad/s" :
                /^(pitch|yaw|roll)RadPerMeter$/.test(quantity) ? "rad/m" : null;
            if (unit === expected) return { quantity, value: decimal(value) };
        }
        throw new Error(`Invalid ${label} prescription: ${row}`);
    };
    const lanes = { pitch: lane("Pitch"), yaw: lane("Yaw"), roll: lane("Roll"), speed: lane("Speed") };
    f.done();
    return { step, lanes };
}

export function parseObserve(text: string) {
    const f = fields(text), result = verdict(f);
    const observedTick = tick(f.take("Observation tick")), offsetMeters = f.scalar("Offset", "m");
    const availability = f.take("Observation");
    if (availability !== "unavailable" && availability !== "realized") throw new Error(`Invalid observation status: ${availability}`);
    const observation = availability === "unavailable" ? null : {
        normal: f.scalar("Normal", "g"), lateral: f.scalar("Lateral", "g"), longitudinal: f.scalar("Longitudinal", "g"),
        rollRadPerSecond: f.scalar("Roll rate", "rad/s"), speedMps: f.scalar("Speed", "m/s"),
    };
    f.done();
    return { ...result, tick: observedTick, offsetMeters, observation };
}
