import { adapter } from "./adapter";
import { motionTests } from "./motion-analytic";

motionTests(adapter.evaluateRide, "", adapter);
