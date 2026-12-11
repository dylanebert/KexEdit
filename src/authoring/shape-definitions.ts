import type { ShapeDefinitions } from "./shape";

/** `null` for the presets; `[c1, c2]` in absolute property units for the cubic. */
export const builtInShapes: ShapeDefinitions = {
    linear: params => {
        if (params !== null) throw new Error("linear expects null parameters");
        return (u, from, to) => (1 - u) * from + u * to;
    },
    smooth: params => {
        if (params !== null) throw new Error("smooth expects null parameters");
        return (u, from, to) => {
            const p = u * u * (3 - 2 * u);
            return (1 - p) * from + p * to;
        };
    },
    bezier: params => {
        if (!Array.isArray(params) || params.length !== 2 ||
            !Number.isFinite(params[0]) || !Number.isFinite(params[1]))
            throw new Error("bezier expects two finite absolute controls");
        const [c1, c2] = params;
        const mix = (u: number, a: number, b: number) => (1 - u) * a + u * b;
        return (u, from, to) => {
            const a = mix(u, from, c1), b = mix(u, c1, c2), c = mix(u, c2, to);
            return mix(u, mix(u, a, b), mix(u, b, c));
        };
    },
};
