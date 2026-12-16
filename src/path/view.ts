import { type Plugin, type System } from "@dylanebert/shallot";
import { drawLine, GizmoAsset, LinesPlugin } from "@dylanebert/shallot/extras";
import type { Path } from "./path";
import { visitSegments } from "./segments";
import { RideExecutions, RideHeader, RidePlugin } from "../ride";
import type { Ride } from "../trajectory/execution";

export { PATH_BYTES } from "./segments";

/** Retained orientation ticks and chords, expressed through the engine's world-owned line renderer. */
export function pathGizmo(source: Path, asset = new GizmoAsset()): GizmoAsset {
    asset.segments.count = 0;
    visitSegments(source, (start, end, color) => drawLine(asset, start, end, color));
    return asset;
}

export const PathGeometry = { create: () => new Map<number, { asset: GizmoAsset; ride?: Ride; generation: number }>() };
export const PathSyncSystem: System = {
    name: "KexEditPathSync", group: "simulation",
    update(world) {
        for (const [eid, view] of world.resource(PathGeometry)) {
            const ride = world.exists(eid) ? world.resource(RideExecutions).get(eid)?.ride : undefined;
            if (!ride) {
                view.asset.segments.count = 0;
                view.ride = undefined;
                view.generation = 0;
                continue;
            }
            if (view.ride === ride && view.generation === ride.generation()) continue;
            const published = ride.path();
            pathGizmo(published.path, view.asset);
            view.ride = ride;
            view.generation = published.generation;
            world.storage(RideHeader).generation.set(eid, published.generation);
        }
    },
};
export const PathPlugin: Plugin = {
    name: "KexEditPath", dependencies: [RidePlugin, LinesPlugin], systems: [PathSyncSystem],
};
