export function requireHostAdapter(expected: string, adapter: { class: string; identity: string }) {
    const matches = expected === "paravirtual"
        ? adapter.class === "real" && /apple paravirtual/i.test(adapter.identity)
        : expected === "warp"
            ? adapter.class === "fallback" && /\bwarp\b|microsoft basic render/i.test(adapter.identity)
            : expected === "swiftshader"
                ? adapter.class === "fallback" && /swiftshader/i.test(adapter.identity)
                : expected === "llvmpipe" && adapter.class === "fallback" && /llvmpipe/i.test(adapter.identity);
    if (!matches) throw new Error(`Expected ${expected} rendering adapter, got ${adapter.class}: ${adapter.identity}`);
}
