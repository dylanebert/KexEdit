import { test } from "bun:test";
import { advance, scrub } from "./transport";

const header = { length: 100, count: 11, rate: 10 };
const transport = (overrides: Partial<Parameters<typeof advance>[0]> = {}) => ({
    playhead: 0,
    playing: true,
    rate: 1,
    loop: false,
    ...overrides,
});

test(
    "transport advances from elapsed or ignores either authored or playback rate",
    () => {
        const one = advance(transport(), header, 0.25);
        const slow = advance(transport({ rate: 0.25 }), header, 0.25);
        const fast = advance(transport({ rate: 4 }), header, 0.25);
        if (one.playhead !== 2.5 || slow.playhead !== 0.625 || fast.playhead !== 10) {
            throw new Error(`playheads ${one.playhead}, ${slow.playhead}, ${fast.playhead}`);
        }
    }
);

test(
    "transport makes its reserved loop bit an optional stop control",
    () => {
        for (const loop of [false, true]) {
            const exact = advance(transport({ playhead: 95, loop }), header, 0.5);
            const multiple = advance(transport({ playhead: 95, loop }), header, 10.5);
            if (exact.playhead !== 0 || !exact.playing) throw new Error(`exact wrap ${JSON.stringify(exact)}`);
            if (multiple.playhead !== 0 || !multiple.playing) throw new Error(`multi-duration wrap ${JSON.stringify(multiple)}`);
        }
    }
);

test(
    "scrub writes a playhead outside the authored length",
    () => {
        if (scrub(-1, header) !== 0 || scrub(101, header) !== 100 || scrub(37.5, header) !== 37.5) {
            throw new Error("scrub did not clamp to the authored interval");
        }
    }
);
