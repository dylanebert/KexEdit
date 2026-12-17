// Two-argument Math.hypot varies by host. One bit can change a Coulomb
// refusal or rebase a held rate at constant speed. Use the non-FMA Borges
// correction (arXiv:1904.09481), as in kernel/policy.rs work_norm.
export function norm2(x: number, y: number): number {
    const large = Math.max(Math.abs(x), Math.abs(y));
    const small = Math.min(Math.abs(x), Math.abs(y));
    if (!Number.isFinite(large)) return Math.hypot(x, y);

    // Scale by exact powers of two to keep squares in range. Compare by
    // division at the small end so the ratio test itself cannot underflow.
    const ratio = Number.EPSILON / 4;
    const tiny = small < 2 ** -459;
    if (tiny ? large >= small / ratio : small <= large * ratio) return large + small;
    const scale = large > 2 ** 511 ? 2 ** -600 : tiny ? 2 ** 600 : 1;
    const a = large * scale, b = small * scale;
    const h = Math.sqrt(a * a + b * b);
    // Recover h² − a² − b² without subtracting rounded squares.
    let residual: number;
    if (h <= 2 * b) {
        const d = h - b;
        residual = a * (2 * d - a) + (d - 2 * (a - b)) * d;
    } else {
        const d = h - a;
        residual = 2 * d * (a - 2 * b) + ((4 * d - b) * b + d * d);
    }
    return (h - residual / (2 * h)) / scale;
}
