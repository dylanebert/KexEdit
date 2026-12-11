import type { ShapeDefinition, ShapeDefinitions } from "./shape";

const mix = (from: number, to: number, p: number) => (1 - p) * from + p * to;

const preset = (id: string, ease: (u: number) => number): ShapeDefinition => params => {
    if (params !== null) throw new Error(`${id} expects null parameters`);
    return (u, from, to) => mix(from, to, ease(u));
};

/** `null` for the presets; `[c1, c2]` in absolute property units for the cubic. */
export const builtInShapes: ShapeDefinitions = {
    linear: preset("linear", u => u),
    smoothstep: preset("smoothstep", u => u * u * (3 - 2 * u)),
    sineInOut: preset("sineInOut", u => (1 - Math.cos(Math.PI * u)) / 2),
    quadIn: preset("quadIn", u => u * u),
    quadOut: preset("quadOut", u => 1 - (1 - u) ** 2),
    smootherstep: preset("smootherstep", u => u * u * u * (10 + u * (-15 + 6 * u))),
    bezier: params => {
        if (!Array.isArray(params) || params.length !== 2 ||
            !Number.isFinite(params[0]) || !Number.isFinite(params[1]))
            throw new Error("bezier expects two finite absolute controls");
        const [c1, c2] = params;
        return (u, from, to) => {
            const a = mix(from, c1, u), b = mix(c1, c2, u), c = mix(c2, to, u);
            return mix(mix(a, b, u), mix(b, c, u), u);
        };
    },
};
