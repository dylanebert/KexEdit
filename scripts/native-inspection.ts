// Native inspection stdout; document and edit artifacts still use JSON.
function fields(text: string) {
    if (!text.endsWith("\n")) throw new Error("Incomplete inspection result");
    const rows = new Map<string, string>();
    for (const line of text.slice(0, -1).split("\n")) {
        const split = line.indexOf(": ");
        const key = line.slice(0, split);
        if (split < 1 || rows.has(key)) throw new Error(`Invalid inspection field: ${line}`);
        rows.set(key, line.slice(split + 2));
    }
    if (rows.keys().next().value !== "Verdict") throw new Error("Missing initial verdict");
    function take(key: string) {
        const value = rows.get(key);
        if (value === undefined) throw new Error(`Missing inspection field: ${key}`);
        rows.delete(key);
        return value;
    }
    return {
        take,
        tick: (label: string) => tick(take(`${label} [tick]`)),
        scalar: (label: string, unit: string) => decimal(take(`${label} [${unit}]`)),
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
    const length = f.tick("Length"), endTick = f.tick("End");
    if (endReason === "complete") return { length, endTick, endReason, refusal: null };
    if (endReason !== "stalled" && endReason !== "unsatisfiable") throw new Error(`Invalid solve verdict: ${endReason}`);
    const tick = f.tick("Refusal"), lane = f.take("Refusal lane");
    if (lane !== "energy" && lane !== "forces") throw new Error(`Invalid refusal lane: ${lane}`);
    const quantity = lane === "forces" ? f.take("Refusal quantity") : undefined;
    const unit = quantity === undefined || quantity === "speed magnitude" ? "m/s" : "m²/s²";
    return { length, endTick, endReason, refusal: {
        reason: endReason, tick, lane, ...(quantity === undefined ? {} : { quantity }),
        need: f.scalar("Need", unit), have: f.scalar("Have", unit),
    } };
}

export function parseSolve(text: string) {
    const f = fields(text), result = verdict(f);
    const components = (label: string, axes: string, unit: string) =>
        [...axes].map(axis => f.scalar(`${label} ${axis}`, unit));
    const endpoint = {
        position: components("End position", "xyz", "m"),
        rotation: components("End rotation", "xyzw", "1"),
        omega: components("End omega", "xyz", "rad/s"),
        speed: f.scalar("End speed", "m/s"), distance: f.scalar("End distance", "m"),
        a: f.scalar("End acceleration", "m/s²"),
    };
    function range(label: string, unit: string) {
        const point = (bound: string) => {
            const [value, at, extra] = f.take(`${label} ${bound} [${unit}]`).split(" at tick ");
            if (at === undefined || extra !== undefined) throw new Error(`Missing or invalid ${label} ${bound} tick`);
            return { value: decimal(value), tick: tick(at) };
        };
        return { min: point("min"), max: point("max") };
    }
    const extremes = { height: range("Height", "m"), speed: range("Speed", "m/s"),
        normal: range("Normal", "g"), lateral: range("Lateral", "g") };
    f.done();
    return { ...result, endpoint, extremes };
}

export function parseSample(text: string) {
    const f = fields(text);
    if (f.take("Verdict") !== "prescribed") throw new Error("Invalid sample verdict");
    const tick = f.tick("Tick");
    const lane = (label: string) => {
        const quantity = f.take(label);
        if (quantity === "free") return { quantity };
        if (quantity === "speedMps") return { quantity, value: f.scalar(label, "m/s"), accelerationLimit: f.scalar("Acceleration limit", "m/s²") };
        if (quantity === "normalG" || quantity === "lateralG") return { quantity, value: f.scalar(label, "g") };
        if (/^(pitch|yaw|roll)RadPerSecond$/.test(quantity)) return { quantity, value: f.scalar(label, "rad/s") };
        if (/^(pitch|yaw|roll)RadPerMeter$/.test(quantity)) return { quantity, value: f.scalar(label, "rad/m") };
        throw new Error(`Invalid sample quantity: ${quantity}`);
    };
    const lanes = { pitch: lane("Pitch"), yaw: lane("Yaw"), roll: lane("Roll"), speed: lane("Speed") };
    f.done();
    return { tick, lanes };
}

export function parseObserve(text: string) {
    const f = fields(text), result = verdict(f);
    const tick = f.tick("Tick"), offsetMeters = f.scalar("Offset", "m");
    const availability = f.take("Observation");
    if (availability !== "unavailable" && availability !== "realized") throw new Error(`Invalid observation status: ${availability}`);
    const observation = availability === "unavailable" ? null : {
        normal: f.scalar("Normal", "g"), lateral: f.scalar("Lateral", "g"), longitudinal: f.scalar("Longitudinal", "g"),
        rollRadPerSecond: f.scalar("Roll rate", "rad/s"), speedMps: f.scalar("Speed", "m/s"),
    };
    f.done();
    return { ...result, tick, offsetMeters, observation };
}
