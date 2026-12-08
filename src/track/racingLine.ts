import { clamp, wrapArcLength } from '../contracts/math';
import type { BrakeBoardPose, CenterlineSample, RacingLinePoint } from '../contracts/track';
import type { ClosedSpline } from './spline';

export interface RacingLineSample extends RacingLinePoint {
  targetSpeedMps: number;
  brakeIntensity: number;
}

export interface RacingLineOptions {
  stepMeters?: number;
  maxSpeedMps?: number;
  lateralGripG?: number;
  maxAccelMps2?: number;
  maxBrakeMps2?: number;
  apexUsageRatio?: number;
}

export interface RacingLineResult {
  points: RacingLineSample[];
  brakeBoards: BrakeBoardPose[];
}

const GRAVITY = 9.81;

/**
 * Generate a curvature-based racing line with target speeds, brake intensity,
 * and 150m/100m/50m brake boards before major braking zones.
 */
export function generateRacingLine(
  spline: ClosedSpline,
  options: RacingLineOptions = {}
): RacingLineResult {
  const stepMeters = options.stepMeters ?? 5;
  const maxSpeedMps = options.maxSpeedMps ?? 72;
  const lateralGripG = options.lateralGripG ?? 1.55;
  const maxAccelMps2 = options.maxAccelMps2 ?? 10.5;
  const maxBrakeMps2 = options.maxBrakeMps2 ?? 18.0;
  const apexUsageRatio = options.apexUsageRatio ?? 0.72;

  const totalLength = spline.totalLength;
  const count = Math.max(32, Math.round(totalLength / stepMeters));
  const ds = totalLength / count;

  const samples: CenterlineSample[] = new Array(count);
  for (let i = 0; i < count; i++) {
    samples[i] = spline.sampleAt(i * ds);
  }

  // Compute lateral offset d using difference-of-Gaussians on signed curvature:
  // swings wide on entry/exit and clips the inside apex at peak curvature.
  const dOffsets = new Array<number>(count);
  const innerRadius = Math.max(2, Math.round(14 / ds));
  const outerRadius = Math.max(4, Math.round(38 / ds));

  for (let i = 0; i < count; i++) {
    let innerSum = 0;
    let innerWeight = 0;
    for (let k = -innerRadius; k <= innerRadius; k++) {
      const idx = ((i + k) % count + count) % count;
      const w = Math.exp(-(k * k) / (2 * (innerRadius * 0.45) ** 2));
      innerSum += samples[idx].curvature * w;
      innerWeight += w;
    }
    const kInner = innerSum / innerWeight;

    let outerSum = 0;
    let outerWeight = 0;
    for (let k = -outerRadius; k <= outerRadius; k++) {
      const idx = ((i + k) % count + count) % count;
      const w = Math.exp(-(k * k) / (2 * (outerRadius * 0.5) ** 2));
      outerSum += samples[idx].curvature * w;
      outerWeight += w;
    }
    const kOuter = outerSum / outerWeight;

    // Positive curvature turns toward `right` (+d); clip inside apex (+d), swing outside (-d)
    const maxOffset = samples[i].halfWidth * apexUsageRatio;
    const rawSignal = (kInner - 0.55 * kOuter) * 320;
    dOffsets[i] = clamp(rawSignal * maxOffset, -maxOffset, maxOffset);
  }

  // Smooth dOffsets slightly to guarantee smooth lateral transitions
  const smoothedD = new Array<number>(count);
  const smoothR = Math.max(1, Math.round(10 / ds));
  for (let i = 0; i < count; i++) {
    let sum = 0;
    let weight = 0;
    for (let k = -smoothR; k <= smoothR; k++) {
      const idx = ((i + k) % count + count) % count;
      const w = Math.exp(-(k * k) / (2 * (smoothR * 0.5) ** 2));
      sum += dOffsets[idx] * w;
      weight += w;
    }
    const maxOffset = samples[i].halfWidth * apexUsageRatio;
    smoothedD[i] = clamp(sum / weight, -maxOffset, maxOffset);
  }

  // World positions along the racing line
  const positions = samples.map((c, i) => ({
    x: c.position.x + c.right.x * smoothedD[i],
    y: c.position.y,
    z: c.position.z + c.right.z * smoothedD[i],
  }));

  // Compute cornering speed limit from racing-line curvature
  const speeds = new Array<number>(count);
  for (let i = 0; i < count; i++) {
    const prev = positions[(i - 1 + count) % count];
    const curr = positions[i];
    const next = positions[(i + 1) % count];

    const ax = curr.x - prev.x;
    const az = curr.z - prev.z;
    const bx = next.x - curr.x;
    const bz = next.z - curr.z;
    const cx = next.x - prev.x;
    const cz = next.z - prev.z;

    const la = Math.hypot(ax, az);
    const lb = Math.hypot(bx, bz);
    const lc = Math.hypot(cx, cz);
    const area2 = Math.abs(ax * bz - az * bx);
    const kLine = la * lb * lc > 1e-6 ? area2 / (la * lb * lc) : 0;

    // Blend centerline curvature and racing-line curvature for stability
    const kEff = Math.max(kLine, Math.abs(samples[i].curvature) * 0.75);
    const vCorner = kEff > 1e-5 ? Math.sqrt((lateralGripG * GRAVITY) / kEff) : maxSpeedMps;
    speeds[i] = Math.min(maxSpeedMps, vCorner);
  }

  // Forward acceleration pass (2 laps for wraparound convergence)
  for (let pass = 0; pass < 2; pass++) {
    for (let i = 0; i < count; i++) {
      const nextIdx = (i + 1) % count;
      const segLen = Math.hypot(
        positions[nextIdx].x - positions[i].x,
        positions[nextIdx].z - positions[i].z
      );
      const vMaxNext = Math.sqrt(speeds[i] * speeds[i] + 2 * maxAccelMps2 * segLen);
      if (vMaxNext < speeds[nextIdx]) {
        speeds[nextIdx] = vMaxNext;
      }
    }
  }

  // Backward braking pass (2 laps for wraparound convergence)
  for (let pass = 0; pass < 2; pass++) {
    for (let i = count - 1; i >= 0; i--) {
      const nextIdx = (i + 1) % count;
      const segLen = Math.hypot(
        positions[nextIdx].x - positions[i].x,
        positions[nextIdx].z - positions[i].z
      );
      const vMaxCurr = Math.sqrt(speeds[nextIdx] * speeds[nextIdx] + 2 * maxBrakeMps2 * segLen);
      if (vMaxCurr < speeds[i]) {
        speeds[i] = vMaxCurr;
      }
    }
  }

  // Compute brakeIntensity (0..1) and RacingLineSample list
  const points: RacingLineSample[] = new Array(count);
  for (let i = 0; i < count; i++) {
    const nextIdx = (i + 1) % count;
    const segLen = Math.max(
      0.5,
      Math.hypot(positions[nextIdx].x - positions[i].x, positions[nextIdx].z - positions[i].z)
    );
    const decel = (speeds[i] * speeds[i] - speeds[nextIdx] * speeds[nextIdx]) / (2 * segLen);
    const brakeIntensity = decel > 1.5 ? clamp(decel / maxBrakeMps2, 0, 1) : 0;

    points[i] = {
      s: samples[i].s,
      d: smoothedD[i],
      position: positions[i],
      targetSpeed: speeds[i],
      targetSpeedMps: speeds[i],
      brakeZone: brakeIntensity > 0.15,
      brakeIntensity,
    };
  }

  // Identify major braking zones and place 150m / 100m / 50m BrakeBoardPoses
  const brakeBoards: BrakeBoardPose[] = [];
  const boardDistances = [150, 100, 50];

  for (let i = 0; i < count; i++) {
    const prevIdx = (i - 1 + count) % count;
    if (!points[prevIdx].brakeZone && points[i].brakeZone) {
      // Measure speed drop across this braking zone
      let endIdx = i;
      let minSpeed = points[i].targetSpeed;
      let steps = 0;
      while (points[endIdx].brakeZone && steps < count) {
        if (points[endIdx].targetSpeed < minSpeed) {
          minSpeed = points[endIdx].targetSpeed;
        }
        endIdx = (endIdx + 1) % count;
        steps++;
      }

      const speedDrop = points[i].targetSpeed - minSpeed;
      if (speedDrop < 12 || steps * ds < 15) continue;

      // Determine turn direction near apex to place boards on the outside edge
      const apexSample = samples[(i + Math.min(steps + 2, count - 1)) % count];
      const outsideSign = apexSample.curvature >= 0 ? -1 : 1;

      for (const dist of boardDistances) {
        const boardS = wrapArcLength(points[i].s - dist, totalLength);
        const boardCenter = spline.sampleAt(boardS);
        const boardD = outsideSign * (boardCenter.halfWidth + 2.2);
        const boardPos = {
          x: boardCenter.position.x + boardCenter.right.x * boardD,
          y: boardCenter.position.y,
          z: boardCenter.position.z + boardCenter.right.z * boardD,
        };
        // Face oncoming traffic (-tangent)
        const yaw = Math.atan2(-boardCenter.tangent.x, -boardCenter.tangent.z);

        brakeBoards.push({
          s: boardS,
          d: boardD,
          distanceMeters: dist,
          position: boardPos,
          yaw,
        });
      }
    }
  }

  return { points, brakeBoards };
}
