import { pathOffsetPose, stationsAtTicks } from "../../src/path/placement";
import { packedTicks, placementCases } from "./placement-cases";

for (const { id, path, distances, queries } of placementCases) {
    const { stations, order, directions } = stationsAtTicks({ ticks: packedTicks(distances), header: { count: distances.length } });
    console.log(JSON.stringify({ id, stations: [...stations], order, directions,
        poses: queries.map(({ id, tick, center, wheelbase, offset }) => ({ id,
            ...pathOffsetPose(path, stations[tick] + order * center, wheelbase, offset, directions) })) }));
}
