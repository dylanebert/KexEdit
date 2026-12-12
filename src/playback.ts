import { type Plugin, type System } from "@dylanebert/shallot";
import { readRide, RideHeader, RidePlugin, Transport } from "./ride";
import { advance } from "./trajectory/transport";

/** World-owned tick advancement; presentation and UI observation run after placement. */
export const TransportSystem: System = {
    name: "KexEditTransport", group: "simulation",
    update(world) {
        const transport = world.storage(Transport);
        for (const eid of world.query([RideHeader, Transport])) {
            const ride = readRide(world, eid);
            const next = advance(ride.transport, ride.header, world.time.deltaTime);
            transport.playhead.set(eid, next.playhead);
            transport.playing.set(eid, +next.playing);
        }
    },
};

export const MotionPlugin: Plugin = {
    name: "KexEditMotion", dependencies: [RidePlugin], systems: [TransportSystem],
};
