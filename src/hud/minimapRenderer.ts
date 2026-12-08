import type { GhostFrame, TrackQuery, Vec3 } from '../contracts/index';

interface Point2D {
  x: number;
  y: number;
}

export class MinimapRenderer {
  public readonly canvas: HTMLCanvasElement;
  private readonly ctx: CanvasRenderingContext2D | null;
  private readonly trackLayer: HTMLCanvasElement | null = null;
  private readonly points: Point2D[] = [];
  private readonly startLineA: Point2D;
  private readonly startLineB: Point2D;
  private readonly size = 152;
  private readonly pad = 14;
  private scale = 1;
  private minX = 0;
  private minZ = 0;
  private offsetX = 0;
  private offsetY = 0;

  constructor(track: TrackQuery) {
    this.canvas = document.createElement('canvas');
    this.canvas.className = 'hud-minimap-canvas';
    const dpr = typeof window !== 'undefined' ? Math.min(window.devicePixelRatio || 1, 2) : 1;
    this.canvas.width = this.size * dpr;
    this.canvas.height = this.size * dpr;
    this.canvas.style.width = `${this.size}px`;
    this.canvas.style.height = `${this.size}px`;

    this.ctx = this.canvas.getContext('2d');
    if (this.ctx) {
      this.ctx.scale(dpr, dpr);
    }

    const total = track.definition.totalLength;
    const samples = 220;
    const raw: Vec3[] = [];
    let minX = Infinity;
    let maxX = -Infinity;
    let minZ = Infinity;
    let maxZ = -Infinity;

    for (let i = 0; i < samples; i++) {
      const s = (i / samples) * total;
      const c = track.sampleCenterline(s);
      raw.push(c.position);
      if (c.position.x < minX) minX = c.position.x;
      if (c.position.x > maxX) maxX = c.position.x;
      if (c.position.z < minZ) minZ = c.position.z;
      if (c.position.z > maxZ) maxZ = c.position.z;
    }

    const spanX = Math.max(10, maxX - minX);
    const spanZ = Math.max(10, maxZ - minZ);
    const drawSpan = this.size - this.pad * 2;
    this.scale = Math.min(drawSpan / spanX, drawSpan / spanZ);
    this.minX = minX;
    this.minZ = minZ;
    this.offsetX = this.pad + (drawSpan - spanX * this.scale) * 0.5;
    this.offsetY = this.pad + (drawSpan - spanZ * this.scale) * 0.5;

    for (const p of raw) {
      this.points.push(this.project(p.x, p.z));
    }

    const start = track.sampleCenterline(0);
    const half = start.halfWidth * 1.4;
    this.startLineA = this.project(
      start.position.x - start.right.x * half,
      start.position.z - start.right.z * half,
    );
    this.startLineB = this.project(
      start.position.x + start.right.x * half,
      start.position.z + start.right.z * half,
    );

    if (typeof document !== 'undefined' && this.points.length >= 2) {
      const layer = document.createElement('canvas');
      layer.width = this.size * dpr;
      layer.height = this.size * dpr;
      const layerCtx = layer.getContext('2d');
      if (layerCtx) {
        layerCtx.scale(dpr, dpr);
        this.drawStaticTrack(layerCtx);
        this.trackLayer = layer;
      }
    }
  }

  private drawStaticTrack(ctx: CanvasRenderingContext2D): void {
    // Borderless track outline: dark contrast halo + subtle ice glow + crisp white core
    ctx.beginPath();
    ctx.moveTo(this.points[0].x, this.points[0].y);
    for (let i = 1; i < this.points.length; i++) {
      ctx.lineTo(this.points[i].x, this.points[i].y);
    }
    ctx.closePath();
    ctx.lineJoin = 'round';
    ctx.lineCap = 'round';

    ctx.lineWidth = 5.5;
    ctx.strokeStyle = 'rgba(6, 14, 24, 0.58)';
    ctx.stroke();

    ctx.lineWidth = 4;
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.28)';
    ctx.stroke();

    ctx.lineWidth = 2;
    ctx.strokeStyle = '#ffffff';
    ctx.stroke();

    // Start/finish tick
    ctx.beginPath();
    ctx.moveTo(this.startLineA.x, this.startLineA.y);
    ctx.lineTo(this.startLineB.x, this.startLineB.y);
    ctx.lineWidth = 2.2;
    ctx.strokeStyle = '#e63946';
    ctx.stroke();

    const midX = (this.startLineA.x + this.startLineB.x) * 0.5;
    const midY = (this.startLineA.y + this.startLineB.y) * 0.5;
    ctx.beginPath();
    ctx.arc(midX, midY, 1.4, 0, Math.PI * 2);
    ctx.fillStyle = '#ffffff';
    ctx.fill();
  }

  private project(x: number, z: number): Point2D {
    return {
      x: this.offsetX + (x - this.minX) * this.scale,
      y: this.size - (this.offsetY + (z - this.minZ) * this.scale),
    };
  }

  public render(playerPos: Vec3, playerYaw: number, ghost: GhostFrame | null): void {
    const ctx = this.ctx;
    if (!ctx || this.points.length < 2) return;

    ctx.clearRect(0, 0, this.size, this.size);

    if (this.trackLayer) {
      ctx.drawImage(this.trackLayer, 0, 0, this.size, this.size);
    } else {
      this.drawStaticTrack(ctx);
    }

    // Ghost / opponent low-saturation marker
    if (ghost) {
      const gp = this.project(ghost.position.x, ghost.position.z);
      ctx.beginPath();
      ctx.arc(gp.x, gp.y, 3.5, 0, Math.PI * 2);
      ctx.fillStyle = 'rgba(164, 206, 242, 0.85)';
      ctx.fill();
      ctx.lineWidth = 1.2;
      ctx.strokeStyle = 'rgba(8, 16, 28, 0.85)';
      ctx.stroke();
    }

    // Player crimson directional chevron arrow rotated to yaw
    const pp = this.project(playerPos.x, playerPos.z);
    ctx.save();
    ctx.translate(pp.x, pp.y);
    ctx.rotate(playerYaw);

    ctx.beginPath();
    ctx.moveTo(0, -7.5);
    ctx.lineTo(5.5, 5.5);
    ctx.lineTo(0, 2.5);
    ctx.lineTo(-5.5, 5.5);
    ctx.closePath();

    ctx.fillStyle = '#ff2e43';
    ctx.fill();
    ctx.lineWidth = 1.2;
    ctx.strokeStyle = '#ffffff';
    ctx.stroke();
    ctx.restore();
  }
}
