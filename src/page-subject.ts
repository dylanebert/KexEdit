import { Gizmo } from "@dylanebert/shallot/extras";
import { MeshMaterial, Transform, type App } from "@dylanebert/shallot";
import { PathGeometry } from "./path/view";
import { TrainAppearance } from "./presentation";
import { RideHeader, Train, readRide } from "./ride";
import { EditorScene } from "./world";

/** The built-page subject owns explicit steps; ordinary pages retain the engine's rAF loop. */
export const pageSubject = typeof location !== "undefined" && new URLSearchParams(location.search).has("stepped")
    ? { app: undefined as App | undefined,
        mount: () => {}, unmount: async () => {},
        async step(dt: number) {
            if (!this.app) throw new Error("page subject has no mounted app");
            this.app.world.step(dt);
            await this.app.world.frameFence;
        },
        adapter() { return this.app?.world.gpu.adapter; },
        inspectScene() {
            const world = this.app!.world;
            return { rides: [...world.query([RideHeader])].length, paths: [...world.query([Gizmo])].length,
                trains: [...world.query([Train])].length };
        },
        inspectRide() {
            const world = this.app!.world;
            const scene = world.resource(EditorScene);
            const { endReason, endTick, length } = readRide(world, scene.ride).header;
            return { endReason, endTick, length,
                segments: world.resource(PathGeometry).get(scene.ride)!.asset.segments.count,
                trainZ: world.storage(Transform).translation.z.get(scene.train),
                held: world.storage(MeshMaterial).material.get(scene.train) === world.resource(TrainAppearance).held?.material,
            };
        },
    } : undefined;

declare global { interface Window { kexeditSubject?: NonNullable<typeof pageSubject> } }
if (pageSubject) window.kexeditSubject = pageSubject;
