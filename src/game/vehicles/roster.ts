import type { VehicleAudioProfile, VehicleConfig } from '../../contracts/index';

export interface VehicleModelSpec {
  readonly id: string;
  readonly modelUrl: string;
  readonly targetLengthM: number;
  readonly visualVariant: string;
}

export interface VehicleStatsSpec {
  readonly powerPs: number;
  readonly weightKg: number;
  readonly topSpeedKmh: number;
  readonly topSpeedScore: number;
  readonly accelScore: number;
  readonly handlingScore: number;
}

export interface VehicleRosterEntry {
  readonly id: string;
  readonly name: string;
  readonly subtitle: string;
  readonly brand: string;
  readonly year: number;
  readonly category: string;
  readonly layoutBadge: string;
  readonly engineSpec: string;
  readonly priceCr: number;
  readonly model: VehicleModelSpec;
  readonly visualVariant: string;
  readonly physicsOverrides: Partial<VehicleConfig>;
  readonly audioProfile: VehicleAudioProfile;
  readonly stats: VehicleStatsSpec;
  readonly description: string;
}

export const VEHICLE_ROSTER: readonly VehicleRosterEntry[] = [
  {
    id: 'porsche-992-gt3-r',
    name: 'Porsche 992 GT3 R',
    subtitle: 'E-TECK MANTHEY #91 · FIA GT3',
    brand: 'PORSCHE MOTORSPORT',
    year: 2024,
    category: 'GT3 CLASS',
    layoutBadge: 'GT3 R · RWD',
    engineSpec: '4.2L FLAT-6 · 9,000 RPM',
    priceCr: 0,
    model: {
      id: 'porsche-992-gt3-r',
      modelUrl: '/models/car.glb',
      targetLengthM: 4.55,
      visualVariant: 'glb-992-gt3r',
    },
    visualVariant: 'glb-992-gt3r',
    physicsOverrides: {},
    audioProfile: {
      id: 'gt3r-flat6',
      lowSampleUrl: '/audio/gt3rs_low.wav',
      highSampleUrl: '/audio/gt3rs_high.wav',
      fallbackLowSampleUrl: '/audio/gt3rs_low.wav',
      fallbackHighSampleUrl: '/audio/gt3rs_high.wav',
      lowBaseRpm: 2320,
      highBaseRpm: 5360,
      crossfadeStartRpm: 3200,
      crossfadeEndRpm: 5800,
      pitchScale: 1.0,
      lowpassBoostHz: 0,
      resonanceFilterHz: 900,
      resonanceGainDb: 0,
    },
    stats: {
      powerPs: 565,
      weightKg: 1180,
      topSpeedKmh: 296,
      topSpeedScore: 82,
      accelScore: 84,
      handlingScore: 96,
    },
    description:
      'Manthey EMA #91 官方厂队涂装，4.2L 高转水平对置六缸后驱调校，转向犀利精准，弯心机械抓地力与平衡感极佳。',
  },
  {
    id: 'lamborghini-aventador-svj',
    name: 'Lamborghini Aventador SVJ',
    subtitle: '6.5L V12 · ALA 2.0 ACTIVE AERO',
    brand: 'AUTOMOBILI LAMBORGHINI',
    year: 2019,
    category: 'HYPERCAR',
    layoutBadge: 'SVJ · AWD V12',
    engineSpec: '6.5L V12 · 8,500 RPM',
    priceCr: 0,
    model: {
      id: 'lamborghini-aventador-svj',
      modelUrl: '/models/svj.glb',
      targetLengthM: 4.94,
      visualVariant: 'glb-aventador-svj',
    },
    visualVariant: 'glb-aventador-svj',
    physicsOverrides: {
      massKg: 1525,
      wheelbaseM: 2.70,
      trackWidthM: 1.72,
      cgHeightM: 0.34,
      frontWeightBias: 0.43,
      wheelRadiusM: 0.345,
      maxSteerRad: 0.50,
      maxBrakeTorqueNm: 4850,
      idleRpm: 1450,
      redlineRpm: 8500,
      gearRatios: [3.65, 2.34, 1.68, 1.30, 1.04, 0.84, 0.69],
      finalDriveRatio: 3.78,
      dragCoefficientArea: 0.66,
      downforceCoefficientArea: 1.58,
      drivetrainLayout: 'awd',
      frontTorqueSplit: 0.34,
      peakEngineTorqueNm: 720,
      yawInertiaScale: 1.14,
      rearGripBonus: 1.06,
    },
    audioProfile: {
      id: 'svj-v12',
      lowSampleUrl: '/audio/svj_low.wav',
      highSampleUrl: '/audio/svj_high.wav',
      fallbackLowSampleUrl: '/audio/gt3rs_low.wav',
      fallbackHighSampleUrl: '/audio/gt3rs_high.wav',
      lowBaseRpm: 2150,
      highBaseRpm: 6150,
      crossfadeStartRpm: 3500,
      crossfadeEndRpm: 6000,
      pitchScale: 1.24,
      lowpassBoostHz: 950,
      resonanceFilterHz: 920,
      resonanceGainDb: 5.5,
    },
    stats: {
      powerPs: 770,
      weightKg: 1525,
      topSpeedKmh: 350,
      topSpeedScore: 92,
      accelScore: 92,
      handlingScore: 87,
    },
    description:
      '6.5L 自然吸气 V12 配合四轮驱动与 ALA 2.0 主动空力套件，直线推背与出弯四驱牵引力凶猛，高速巡航极其稳定。',
  },
  {
    id: 'bugatti-chiron',
    name: 'Bugatti Chiron',
    subtitle: '8.0L QUAD-TURBO W16 · 420 KM/H',
    brand: 'BUGATTI AUTOMOBILES',
    year: 2022,
    category: 'HYPERCAR',
    layoutBadge: 'W16 · AWD · 1500 PS',
    engineSpec: '8.0L W16 · 6,700 RPM',
    priceCr: 0,
    model: {
      id: 'bugatti-chiron',
      modelUrl: '/models/chiron.glb',
      targetLengthM: 4.54,
      visualVariant: 'glb-bugatti-chiron',
    },
    visualVariant: 'glb-bugatti-chiron',
    physicsOverrides: {
      massKg: 1995,
      wheelbaseM: 2.711,
      trackWidthM: 1.72,
      cgHeightM: 0.35,
      frontWeightBias: 0.44,
      wheelRadiusM: 0.355,
      maxSteerRad: 0.47,
      maxBrakeTorqueNm: 5400,
      idleRpm: 1100,
      redlineRpm: 6700,
      gearRatios: [3.48, 2.28, 1.66, 1.28, 1.02, 0.82, 0.66],
      finalDriveRatio: 3.12,
      dragCoefficientArea: 0.62,
      downforceCoefficientArea: 1.68,
      drivetrainLayout: 'awd',
      frontTorqueSplit: 0.36,
      peakEngineTorqueNm: 1480,
      yawInertiaScale: 1.26,
      rearGripBonus: 1.09,
    },
    audioProfile: {
      id: 'chiron-w16',
      lowSampleUrl: '/audio/chiron_low.wav',
      highSampleUrl: '/audio/chiron_high.wav',
      fallbackLowSampleUrl: '/audio/gt3rs_low.wav',
      fallbackHighSampleUrl: '/audio/gt3rs_high.wav',
      lowBaseRpm: 2000,
      highBaseRpm: 5200,
      crossfadeStartRpm: 2800,
      crossfadeEndRpm: 4800,
      pitchScale: 0.82,
      lowpassBoostHz: -200,
      resonanceFilterHz: 420,
      resonanceGainDb: 3.0,
    },
    stats: {
      powerPs: 1500,
      weightKg: 1995,
      topSpeedKmh: 420,
      topSpeedScore: 100,
      accelScore: 99,
      handlingScore: 78,
    },
    description:
      '8.0L 四涡轮增压 W16 与 7 速双离合四驱系统，1,500 PS 暴力出弯弹射与三车最强直线极速；1,995 kg 沉稳底盘入弯需更早重刹，高速稳定性极强。',
  },
];

export function getVehicleById(id: string): VehicleRosterEntry {
  return VEHICLE_ROSTER.find((car) => car.id === id) ?? VEHICLE_ROSTER[0];
}
