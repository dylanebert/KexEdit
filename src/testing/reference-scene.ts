import type { World } from "@dylanebert/shallot";
import { resolveRide, type SavedRideDocument } from "../authoring/document";
import { createRideEntity as attach } from "../ride";
import { evaluateRide } from "../trajectory/ride";
import { editorWorld as scene, projectRideFrame } from "../world";

function frame(document: SavedRideDocument) {
    const source = resolveRide(document);
    const result = evaluateRide(source);
    return { ...result, lanes: source.lanes, pathSource: result.ride };
}

export function createRideEntity(world: World, document: SavedRideDocument) {
    return attach(world, frame(document));
}

export function projectRideDocument(world: World, document: SavedRideDocument) {
    projectRideFrame(world, frame(document));
}

export function editorWorld(initial?: () => SavedRideDocument, ...options: [
    ranges?: Parameters<typeof scene>[1], train?: Parameters<typeof scene>[2],
]) {
    return scene(initial && (() => frame(initial())), ...options);
}
