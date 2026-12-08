import { clamp } from '../contracts/math';

export interface TireInput {
  loadN: number;
  slipRatio: number;
  slipAngleRad: number;
  gripMultiplier: number;
  rollingResistance: number;
  forwardSpeedMs: number;
}

export interface TireForces {
  longitudinalN: number;
  lateralN: number;
  rollingResistanceN: number;
}

const PEAK_MU_LONG = 1.48;
const PEAK_MU_LAT = 1.56;

// Simplified Pacejka Magic Formula shape parameters
const B_LONG = 12.0;
const C_LONG = 1.65;
const E_LONG = 0.40;

const B_LAT = 10.5;
const C_LAT = 1.55;
const E_LAT = 0.25;

function magicFormula(x: number, b: number, c: number, e: number): number {
  const bx = b * x;
  return Math.sin(c * Math.atan(bx - e * (bx - Math.atan(bx))));
}

/**
 * Compute longitudinal, lateral, and rolling-resistance tire forces using a
 * simplified Pacejka curve, load sensitivity, surface grip, and a friction ellipse.
 */
export function computeTireForces(input: TireInput): TireForces {
  const loadN = Math.max(0, input.loadN);
  const grip = Math.max(0, input.gripMultiplier);

  if (loadN <= 0 || grip <= 0) {
    return { longitudinalN: 0, lateralN: 0, rollingResistanceN: 0 };
  }

  // Mild load sensitivity: grip efficiency tapers slightly under heavy vertical load.
  const loadSensitivity = 1 - 0.08 * clamp(loadN / 6000, 0, 1);
  const effectiveLoad = loadN * loadSensitivity * grip;

  const fxMax = PEAK_MU_LONG * effectiveLoad;
  const fyMax = PEAK_MU_LAT * effectiveLoad;

  const slipRatio = clamp(input.slipRatio, -1.5, 1.5);
  const slipAngle = clamp(input.slipAngleRad, -Math.PI * 0.5, Math.PI * 0.5);

  let fx = fxMax * magicFormula(slipRatio, B_LONG, C_LONG, E_LONG);
  // Lateral force opposes slip angle direction.
  let fy = -fyMax * magicFormula(slipAngle, B_LAT, C_LAT, E_LAT);

  // Combined-slip friction ellipse clamp
  const normSq = (fx / Math.max(fxMax, 1e-6)) ** 2 + (fy / Math.max(fyMax, 1e-6)) ** 2;
  if (normSq > 1) {
    const scale = 1 / Math.sqrt(normSq);
    fx *= scale;
    fy *= scale;
  }

  // Smooth rolling resistance opposing wheel forward motion
  const rollingMag = Math.max(0, input.rollingResistance) * loadN;
  const rollingResistanceN = -rollingMag * Math.tanh(input.forwardSpeedMs / 0.5);

  return {
    longitudinalN: fx,
    lateralN: fy,
    rollingResistanceN,
  };
}
