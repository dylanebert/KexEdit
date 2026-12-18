import { component, f32, type Plugin, type World, u8, u32 } from "@dylanebert/shallot";
import type { Ride as ExecutionRide } from "./trajectory/execution";
import type { Refusal } from "./trajectory/policies";
import type { SolvedRide } from "./authoring/view-wasm";
import type { PrescriptionLanes } from "./authoring/prescriptions";
import { type DisplayRanges, type LaneSpan, projectLanes } from "./timeline/lanes";
import type { TransportValue } from "./trajectory/transport";
import { END_REASONS, type EndReason, type Trajectory } from "./trajectory/trajectory";

/** Authored tick length and derived last-good prefix, never a length inferred from geometry. */
export const RideHeader = component("KexEditRide", {
    length: u32, count: u32, rate: f32, endReason: u8, endTick: u32, generation: u32,
});
/** Playback is measured in authored ticks; rate 1 means real time. */
export const Transport = component("KexEditTransport", {
    playhead: f32, playing: u8, rate: f32, loop: u8,
}, { defaults: () => ({ playhead: 0, playing: 0, rate: 1, loop: 1 }) });

export type PathSource = Pick<ExecutionRide, "path" | "generation">;
export type RideFrame = Pick<SolvedRide, "length" | "trajectory" | "refusal" | "lanes"> & {
    ride?: ExecutionRide;
    pathSource?: PathSource;
    publication?: SolvedRide;
};
type RideRecord = Omit<RideFrame, "lanes"> & { lanes: LaneSpan[][] };

/** Evaluations belong to the world, including when eids coincide across apps. */
export const RideExecutions = { create(world: World) {
    const records = new Map<number, RideRecord>();
    world.onDispose(() => {
        for (const record of records.values()) record.publication?.dispose();
        records.clear();
    });
    return records;
} };
export const RidePlugin: Plugin = { name: "KexEditRide", components: [RideHeader, Transport] };

export interface RideHeaderValue {
    length: number; count: number; rate: number; endReason: EndReason; endTick: number; generation: number;
}

export interface RideEntity {
    eid: number; header: RideHeaderValue; transport: TransportValue;
    ride?: ExecutionRide; pathSource?: PathSource; trajectory: Trajectory;
    observe?: SolvedRide["observe"]; refusal?: Refusal; lanes: LaneSpan[][];
}

export const LaneDisplay = { create: (): { ranges: DisplayRanges } => ({ ranges: {} }) };

export function publicationFrame(publication: SolvedRide): RideFrame {
    const { path, trajectory, length, refusal, lanes } = publication;
    return { trajectory, length, refusal, lanes, publication,
        pathSource: path && { path: () => path, generation: () => path.generation } };
}

function displayLanes(world: World, lanes: PrescriptionLanes) {
    return projectLanes(lanes, world.resource(LaneDisplay).ranges);
}

/** Attach an already solved frame to a new entity. */
export function createRideEntity(world: World, frame: RideFrame): number {
    const lanes = displayLanes(world, frame.lanes);
    const eid = world.create();
    attachFrame(world, eid, { ...frame, lanes });
    world.add(eid, Transport);
    return eid;
}

/** Keep transport when replacing a successfully solved frame. */
export function replaceRideEntity(world: World, eid: number, frame: RideFrame): void {
    if (!world.exists(eid) || !world.has(eid, RideHeader) || !world.has(eid, Transport))
        throw new Error(`ride ${eid}: expected a live ride with transport`);
    attachFrame(world, eid, { ...frame, lanes: displayLanes(world, frame.lanes) });
}

function attachFrame(world: World, eid: number, frame: RideRecord): void {
    const { trajectory, length, pathSource } = frame;
    world.add(eid, RideHeader, {
        length, count: trajectory.header.count, rate: trajectory.header.rate,
        endReason: END_REASONS.indexOf(trajectory.header.endReason), endTick: trajectory.header.endTick,
        generation: pathSource?.generation() ?? 0,
    });
    const records = world.resource(RideExecutions);
    const previous = records.get(eid)?.publication;
    records.set(eid, frame);
    if (previous !== frame.publication) previous?.dispose();
}

export function readRide(world: World, eid: number): RideEntity {
    if (!world.exists(eid) || !world.has(eid, RideHeader) || !world.has(eid, Transport))
        throw new Error(`ride ${eid}: expected a live ride with transport`);
    const record = world.resource(RideExecutions).get(eid);
    if (!record) throw new Error(`ride ${eid}: no execution memory`);
    const h = world.storage(RideHeader), t = world.storage(Transport);
    const endReason = END_REASONS[h.endReason.get(eid)];
    if (!endReason) throw new Error(`ride ${eid}: unknown end reason`);
    return {
        eid, header: { length: h.length.get(eid), count: h.count.get(eid), rate: h.rate.get(eid),
            endReason, endTick: h.endTick.get(eid), generation: h.generation.get(eid) },
        transport: { playhead: t.playhead.get(eid), playing: t.playing.get(eid) !== 0,
            rate: t.rate.get(eid), loop: t.loop.get(eid) !== 0 },
        ride: record.ride, pathSource: record.pathSource, observe: record.publication?.observe,
        trajectory: record.ride ? record.ride.trajectory() : record.trajectory,
        refusal: record.refusal, lanes: record.lanes,
    };
}
