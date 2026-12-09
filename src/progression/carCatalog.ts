import type { VehicleConfig } from '../contracts/index';

export type CarVisualVariant = 'glb-992-gt3r' | 'procedural-992-weissach' | 'glb-992-gt3r-evo';

export interface CarStatsSpec {
  powerPs: number;
  weightKg: number;
  topSpeedKmh: number;
  powerScore: number;
  accelScore: number;
  handlingScore: number;
  aeroScore: number;
}

export interface CarCatalogEntry {
  readonly id: string;
  readonly name: string;
  readonly subtitle: string;
  readonly brand: string;
  readonly year: number;
  readonly category: string;
  readonly priceCr: number;
  readonly visualVariant: CarVisualVariant;
  readonly physicsOverrides: Partial<VehicleConfig>;
  readonly stats: CarStatsSpec;
  readonly description: string;
}

export const CAR_CATALOG: readonly CarCatalogEntry[] = [
  {
    id: 'porsche-992-gt3-r',
    name: '911 GT3 R #91',
    subtitle: 'E-TECK MANTHEY FIA GT3 SPEC',
    brand: 'PORSCHE MOTORSPORT',
    year: 2024,
    category: 'GT3 CLASS',
    priceCr: 0,
    visualVariant: 'glb-992-gt3r',
    physicsOverrides: {},
    stats: {
      powerPs: 565,
      weightKg: 1250,
      topSpeedKmh: 296,
      powerScore: 84,
      accelScore: 86,
      handlingScore: 89,
      aeroScore: 88,
    },
    description: 'Manthey EMA #91 官方厂队涂装，4.2L 水平对置六缸均衡调校，兼顾高速稳定性与弯心抓地力。',
  },
  {
    id: 'porsche-992-gt3-rs-weissach',
    name: '911 GT3 RS Weissach',
    subtitle: 'LIGHTWEIGHT TRACK EDITION',
    brand: 'PORSCHE AG',
    year: 2025,
    category: 'TRACK CLUB',
    priceCr: 18000,
    visualVariant: 'procedural-992-weissach',
    physicsOverrides: {
      massKg: 1180,
      downforceCoefficientArea: 1.62,
      maxSteerRad: 0.55,
    },
    stats: {
      powerPs: 525,
      weightKg: 1180,
      topSpeedKmh: 296,
      powerScore: 79,
      accelScore: 88,
      handlingScore: 95,
      aeroScore: 94,
    },
    description: 'Weissach 轻量化碳纤空力套件与冰灰涂装，更大有效转向角与高下压力设定，连续 S 弯灵动敏捷。',
  },
  {
    id: 'porsche-992-gt3-r-evo',
    name: '911 GT3 R Endurance Evo',
    subtitle: 'LOW-DRAG 24H FACTORY SPEC',
    brand: 'PORSCHE MOTORSPORT',
    year: 2026,
    category: 'GT3 EVO',
    priceCr: 65000,
    visualVariant: 'glb-992-gt3r-evo',
    physicsOverrides: {
      massKg: 1160,
      downforceCoefficientArea: 1.72,
      dragCoefficientArea: 0.68,
      finalDriveRatio: 4.32,
    },
    stats: {
      powerPs: 610,
      weightKg: 1160,
      topSpeedKmh: 312,
      powerScore: 95,
      accelScore: 96,
      handlingScore: 93,
      aeroScore: 97,
    },
    description: '24 小时耐力赛终极演化版：减重底盘、密齿比终传与低风阻高下压力空力包，直线极速与弯道全制霸。',
  },
];

export function getCarById(id: string): CarCatalogEntry {
  return CAR_CATALOG.find((car) => car.id === id) ?? CAR_CATALOG[0];
}
