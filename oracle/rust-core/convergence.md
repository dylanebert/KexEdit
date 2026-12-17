# Absolute error budget for the varying-intent fixture

`convergence.test.ts` starts at 10 m/s, runs for `T = 2 s`, and holds angular rate and acceleration at each tick midpoint. Let `h = 1/rate`. The test checks the unpacked endpoint; there is no binary32 packing allowance.

Taking the Euclidean norm of the componentwise sinusoid amplitude bounds gives:

| Signal | Magnitude | First derivative | Second derivative |
|---|---:|---:|---:|
| Body angular rate | `W = 1.5` | `W1 = 3.1` | `W2 = 8` |
| Acceleration | `A = 2` | `A1 = 2` | `A2 = 2` |

The angular-rate bounds follow from the amplitudes `(0.3, 1.2, 0.8)` and frequencies `(2, 1.5, 3)`. Both smooth and held speeds are bounded by `V = 10 + TA = 14`.

## Midpoint holding

For a skew generator `G(t)` with operator norm bounds `M, D, DD` on `G, G', G''`, compare its propagator with the one for `G(mid)`. The variation-of-constants difference is the integral of `G(t) - G(mid)` between two orthogonal propagators. Write this generator difference as `(t-mid)G'(mid)` plus a remainder with norm at most `DD*(t-mid)^2/2`. In the linear term, subtract the product with both propagators frozen at the midpoint: its integral is zero. The difference in the products is bounded by `2M*|t-mid|` times the inserted operator norm, since each propagator varies at rate at most `M`. Integration gives the full-tick defect `C(M,D,DD) h³`, where `C = (2MD + DD/2)/12`. Errors at tick ends add without amplification. The formula uses `(W,W1,W2)` for the rotation matrix, or half those bounds for the unit quaternion ODE.

For a partial tick starting from equal orientations the difference in forward is at most `W1 h²/4`: integrate `W1*|t-mid|` over at most the whole tick. The accumulated tick-start contribution is at most `i C h³` at tick `i`. Integrated over the ride, the forward error is bounded by `(C T²/2 + W1 T/4) h²`. For speed, midpoint quadrature gives full-tick defect `A2 h³/24`, and the partial-tick error is at most `A1 h²/4`. Thus the integrated speed error is bounded by `(A2 T²/48 + A1 T/4) h²`. The end-speed bound is `T A2 h²/24`; the distance bound is the integrated speed error.

## Position and numerical reserve

The smooth and held position derivatives are `v f`, with `f` the unit forward vector. Their difference is bounded by `V` times the forward error plus the speed error. The march also uses mean speed under held controls. On each tick its omitted term is the integral of `a (t-mid) (f(t)-f(mid))`, with magnitude at most `A W h³/12`. The resulting position bound is `54.4 h²` metres in Euclidean norm, hence also for each coordinate. With the numerical reserve below, the coordinate caps at 100, 200 and 400 Hz are `0.005441`, `0.001361`, and `0.000341` m. Quaternion components (after sign alignment), speed and distance use their own bounds above. Convergence order is checked separately.

For the RK4 comparison, a second solver advances midpoint-held speed and frame in closed form at 20 kHz, and uses the trapezoid rule on `v f`. Under held controls `||(v f)''|| ≤ 2 A W + V W²`; the added total trapezoid defect is at most `T (2 A W + V W²) h²/12`. Adding this to the midpoint-holding bound gives less than `2e-7` m at 20 kHz; the other lanes have smaller bounds in their own units. The second solver must agree with RK4 within `5e-7` on every lane. The endpoint comparisons add a fixed `1e-6` reserve for that cross-check, its truncation bound, and f64 rounding. The updates use bounded state magnitudes (positions below 32 m, speed below 15 m/s and unit quaternions), normalized rotations and no ill-conditioned small-angle subtraction in the cross-check. This reserve is not set by the measured march error.
