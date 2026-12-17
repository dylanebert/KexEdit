import { resolve } from "node:path";

export type Input = string | { file: string } | { zeros: [prefix: string, count: number, suffix: string] };

export async function envelopeBytes(input: Input, source = "."): Promise<Uint8Array> {
    if (typeof input === "string") return new TextEncoder().encode(input);
    if ("zeros" in input) {
        const [prefix, count, suffix] = input.zeros;
        return new TextEncoder().encode(prefix + "0".repeat(count) + suffix);
    }
    return Bun.file(resolve(input.file.startsWith("src/") ? source : ".", input.file)).bytes();
}
