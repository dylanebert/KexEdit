import { pathOffsetPose } from "../../src/path/placement";
import { stationCases } from "./station-cases";

for (const { id, path, directions, stations } of stationCases) {
    for (const station of stations) {
        console.log(JSON.stringify({ id, station, ...pathOffsetPose(path, station, 0, [0, 0, 0], directions) }));
    }
}
