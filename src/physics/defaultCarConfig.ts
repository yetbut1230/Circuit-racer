import type { VehicleConfig } from '../contracts/vehicle';

/**
 * Balanced Simcade GT / Formula circuit car configuration.
 */
export const DEFAULT_CAR_CONFIG: VehicleConfig = {
  massKg: 1180,
  wheelbaseM: 2.75,
  trackWidthM: 1.68,
  cgHeightM: 0.36,
  frontWeightBias: 0.46,
  wheelRadiusM: 0.33,
  maxSteerRad: 0.52,
  maxBrakeTorqueNm: 4200,
  idleRpm: 1600,
  redlineRpm: 9000,
  gearRatios: [3.75, 2.38, 1.72, 1.34, 1.08, 0.88, 0.74],
  finalDriveRatio: 4.18,
  dragCoefficientArea: 0.72,
  downforceCoefficientArea: 1.45,
};
