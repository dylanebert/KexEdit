import { Camera, Transform } from "@dylanebert/shallot";
import { attachTexture, CAPTURE_CONTRACT, captureTexture } from "@dylanebert/shallot/rendering";
import { openGpuApp } from "@dylanebert/shallot/testing/gpu";
import { link, lstat, mkdtemp, rename, rm, stat, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { PNG } from "pngjs";
import { EditorScene, editorWorld, openSceneRide } from "../world";
import { loadHeadlessRideReader } from "./view-module-headless";

/** Draw the editor's initial view and publish only a complete PNG. */
export async function captureRide(text: string, ride: string, output: string, replace: boolean) {
    const exists = () => new Error("artifact already exists; pass --replace or choose another --output path");
    const checkOutput = async () => {
        const entry = await lstat(output).catch(error => {
            if (error.code !== "ENOENT") throw error;
        });
        if (!entry) return;
        if (!replace) throw exists();
        if (!entry.isFile()) throw new Error("capture can only replace a regular file");
        const source = await stat(ride);
        if (source.dev === entry.dev && source.ino === entry.ino) throw new Error("capture cannot replace its ride");
    };
    await checkOutput();
    const { png, ...receipt } = await renderRide(text);
    const staging = await mkdtemp(join(dirname(output), ".kexedit-"));
    try {
        const staged = join(staging, "capture.png");
        await writeFile(staged, png);
        if (replace) {
            await checkOutput();
            await rename(staged, output);
        } else {
            await link(staged, output).catch(error => {
                if (error.code === "EEXIST") throw exists();
                throw error;
            });
        }
    } finally {
        await rm(staging, { recursive: true, force: true }).catch(() => {});
    }
    return { output, ...receipt };
}

/** Render saved bytes with view WASM, without opening or publishing a ride file. */
export async function renderRide(text: string) {
    const read = await loadHeadlessRideReader();
    const { width, height } = CAPTURE_CONTRACT;
    const app = await openGpuApp({ plugins: [editorWorld()] });
    let png: Buffer;
    let camera;
    try {
        const { world } = app;
        const eid = world.resource(EditorScene).camera;
        attachTexture(world, eid, { width, height });
        // Like the browser, open the ride into an already-running view. The paused
        // transport stays at tick zero while simulation places the train and the orbit snaps.
        world.step(0);
        await world.frameFence;
        openSceneRide(world, read, text);
        world.step(1 / 60);
        const { rgba } = await captureTexture(world, eid);
        await world.frameFence;
        const { translation, rotation } = world.storage(Transform);
        camera = {
            position: [translation.x.get(eid), translation.y.get(eid), translation.z.get(eid)],
            rotation: [rotation.x.get(eid), rotation.y.get(eid), rotation.z.get(eid), rotation.w.get(eid)],
            fov: world.storage(Camera).fov.get(eid),
        };
        const image = new PNG({ width, height });
        image.data.set(rgba);
        png = PNG.sync.write(image);
    } finally {
        app.dispose();
    }
    return { png, width, height, camera };
}
