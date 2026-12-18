import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { directReplacement, documents, initial, inputs } from "./workloads";

const out = process.argv[2];
mkdirSync(out, { recursive: true });
for (const size of ["short", "long"] as const) {
    const [base, edited] = documents(size);
    writeFileSync(join(out, `${size}.kex`), base);
    writeFileSync(join(out, `${size}-edited.kex`), edited);
}

// Preserve the reference driver's binary64 values, including the initial frame
// and edited acceleration. Do not re-evaluate the trigonometry in Rust.
const rows = inputs();
const controls = ({ omega, a }: typeof rows[number]) => [...omega, a];
const values = [
    ...initial.position, ...initial.rotation, initial.speed, initial.distance,
    ...rows.flatMap(controls),
    ...[3500, 2047].flatMap(row => controls(directReplacement(rows[row]))),
];
const bytes = Buffer.alloc(values.length * 8);
values.forEach((v, i) => bytes.writeDoubleLE(v, i * 8));
writeFileSync(join(out, "direct.bin"), bytes);
