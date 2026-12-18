import type { Plugin, System, World } from "@dylanebert/shallot";
import { LaneDisplay, readRide, RideHeader, Transport, type RideEntity } from "./ride";
import { scrub } from "./trajectory/transport";
import { MotionPlugin, TransportSystem } from "./playback";
import type { LaneSpan } from "./timeline/lanes";
import { observationSeries, projectObservations, type ObservationSeries, type ObservationTrace } from "./timeline/observations";
import type { Trajectory } from "./trajectory/trajectory";
import { RiderView } from "./rider-view";

type ReadSeries = (trajectory: Trajectory, offset: number) => ObservationSeries;
type Observations = { traces: ObservationTrace[]; error?: undefined } | { traces?: undefined; error: string };

export interface TransportSnapshot {
    playhead: number; length: number; headerRate: number; playing: boolean; rate: number;
    loop: boolean; endReason: string; endTick: number; refusal?: RideEntity["refusal"]; held: boolean;
    lanes: LaneSpan[][]; observations?: Observations; riderView?: boolean;
}
type Listener = (snapshot: TransportSnapshot | null) => void;
export const TransportObservers = { create: () => new Set<() => void>() };
const TransportObservationSystem: System = {
    name: "KexEditTransportObservation", group: "simulation", after: [TransportSystem],
    update(world) {
        for (const publish of world.resource(TransportObservers)) publish();
    },
};
export const TransportObservationPlugin: Plugin = {
    name: "KexEditTransportObservation", dependencies: [MotionPlugin], systems: [TransportObservationSystem],
};
export const TRANSPORT_CONTEXT = Symbol("KexEdit transport");

/** One editor's UI bridge. Disposal releases its World; no app shares state or subscriptions. */
export function createTransport(readSeries?: ReadSeries) {
    let world: World | undefined;
    let toggleRider: (() => boolean) | undefined;
    let snapshot: TransportSnapshot | null = null;
    const listeners = new Set<Listener>();
    let offset = 0;
    let cached: { source: RideEntity["ride"] | LaneSpan[][]; generation: number; offset: number; result: Observations } | undefined;
    function observations(world: World, ride: RideEntity): Observations | undefined {
        if (!ride.observe && !readSeries) return;
        const source = ride.ride ?? ride.lanes;
        const generation = ride.ride?.generation() ?? 0;
        if (cached?.source === source && cached.generation === generation && cached.offset === offset) return cached.result;
        let result: Observations;
        try {
            const series = ride.observe ? observationSeries(ride.observe(offset)) : readSeries!(ride.trajectory, offset);
            result = { traces: projectObservations(series, ride.trajectory.header.endTick, world.resource(LaneDisplay).ranges) };
        } catch (error) {
            result = { error: error instanceof Error ? error.message : String(error) };
        }
        cached = { source, generation, offset, result };
        return result;
    }
    const publish = () => {
        const eid = world && [...world.query([RideHeader, Transport])][0];
        if (world && eid !== undefined) {
            const ride = readRide(world, eid);
            snapshot = { ...ride.transport, length: ride.header.length, headerRate: ride.header.rate,
                endReason: ride.header.endReason, endTick: ride.header.endTick, refusal: ride.refusal,
                lanes: ride.lanes, observations: observations(world, ride),
                riderView: toggleRider && world.resource(RiderView).active,
                held: ride.header.endReason !== "complete" && ride.transport.playhead > ride.header.endTick };
        } else {
            cached = undefined;
            snapshot = null;
        }
        for (const listener of listeners) listener(snapshot);
    };
    const write = (action: (world: World, eid: number) => void) => {
        const eid = world && [...world.query([RideHeader, Transport])][0];
        if (world && eid !== undefined) { action(world, eid); publish(); }
    };
    return {
        bind(next: World, toggle?: () => boolean) {
            if (world) throw new Error("transport is already bound");
            world = next;
            toggleRider = toggle;
            const observers = next.resource(TransportObservers);
            observers.add(publish);
            next.onDispose(() => {
                observers.delete(publish);
                world = undefined;
                toggleRider = undefined;
                publish();
            });
            publish();
        },
        subscribe(listener: Listener) { listeners.add(listener); listener(snapshot); return () => { listeners.delete(listener); }; },
        snapshot: () => snapshot,
        toggleRiderView() {
            if (toggleRider?.()) publish();
        },
        setObservationOffset(meters: number) {
            if (offset === meters) return;
            offset = meters;
            publish();
        },
        togglePlaying() { write((w, eid) => w.storage(Transport).playing.set(eid, snapshot?.playing ? 0 : 1)); },
        setPlaying(playing: boolean) { write((w, eid) => w.storage(Transport).playing.set(eid, +playing)); },
        setRate(rate: number) {
            if (!Number.isFinite(rate) || rate < 0) throw new Error("transport rate: expected finite >= 0");
            write((w, eid) => w.storage(Transport).rate.set(eid, rate));
        },
        scrub(playhead: number) { write((w, eid) => w.storage(Transport).playhead.set(eid, scrub(playhead, readRide(w, eid).header))); },
    };
}
export type EditorTransport = ReturnType<typeof createTransport>;
