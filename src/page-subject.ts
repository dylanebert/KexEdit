import { Gizmo } from "@dylanebert/shallot/extras";
import { GlobalTransform, type App } from "@dylanebert/shallot";
import { PathGeometry } from "./path/view";
import { TrainCar } from "./presentation";
import { RideHeader, readRide } from "./ride";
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
            return { rides: [...world.query([RideHeader])].length, paths: world.resource(PathGeometry).size,
                cars: [...world.query([TrainCar, Gizmo])].length };
        },
        inspectCamera() {
            const world = this.app!.world;
            const { camera } = world.resource(EditorScene);
            const transform = world.storage(GlobalTransform);
            const { translation: p, rotation: q } = transform;
            return { position: [p.x.get(camera), p.y.get(camera), p.z.get(camera)],
                rotation: [q.x.get(camera), q.y.get(camera), q.z.get(camera), q.w.get(camera)] };
        },
        inspectRide() {
            const world = this.app!.world;
            const scene = world.resource(EditorScene);
            const { header: { endReason, endTick, length }, transport } = readRide(world, scene.ride);
            return { endReason, endTick, length,
                segments: world.resource(PathGeometry).get(scene.ride)!.asset.segments.count,
                carOpacities: scene.cars.map(eid => world.storage(Gizmo).opacity.get(eid)),
                held: endReason !== "complete" && transport.playhead > endTick,
            };
        },
    } : undefined;

declare global { interface Window { kexeditSubject?: NonNullable<typeof pageSubject> } }
if (pageSubject) window.kexeditSubject = pageSubject;
