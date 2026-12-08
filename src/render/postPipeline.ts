import * as THREE from 'three';
import { EffectComposer } from 'three/examples/jsm/postprocessing/EffectComposer.js';
import { OutputPass } from 'three/examples/jsm/postprocessing/OutputPass.js';
import { RenderPass } from 'three/examples/jsm/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/examples/jsm/postprocessing/UnrealBloomPass.js';
import type { GraphicsQuality } from '../contracts/index';
import { isTouchDevice } from '../input/index';

export class PostPipeline {
  private readonly renderer: THREE.WebGLRenderer;
  private readonly scene: THREE.Scene;
  private readonly camera: THREE.Camera;
  private readonly composer: EffectComposer;
  private readonly renderPass: RenderPass;
  private readonly bloomPass: UnrealBloomPass;
  private readonly outputPass: OutputPass;
  private readonly isTouch = isTouchDevice();

  private width: number;
  private height: number;
  private currentQuality: GraphicsQuality | null = null;
  private composerEnabled = true;

  constructor(
    renderer: THREE.WebGLRenderer,
    scene: THREE.Scene,
    camera: THREE.Camera,
    width: number,
    height: number,
  ) {
    this.renderer = renderer;
    this.scene = scene;
    this.camera = camera;
    this.width = Math.max(1, width);
    this.height = Math.max(1, height);

    const initialQuality: GraphicsQuality = this.isTouch ? 'medium' : 'high';
    const dpr = this.computeDpr(initialQuality);
    this.renderer.setPixelRatio(dpr);
    this.renderer.setSize(this.width, this.height, false);

    const rtWidth = Math.max(1, Math.floor(this.width * dpr));
    const rtHeight = Math.max(1, Math.floor(this.height * dpr));
    const renderTarget = new THREE.WebGLRenderTarget(rtWidth, rtHeight, {
      type: THREE.HalfFloatType,
      samples: !this.isTouch && this.renderer.capabilities.isWebGL2 ? 2 : 0,
    });
    renderTarget.texture.name = 'PostPipeline.msaaTarget';

    this.composer = new EffectComposer(this.renderer, renderTarget);
    this.composer.setPixelRatio(dpr);
    this.composer.setSize(this.width, this.height);

    this.renderPass = new RenderPass(this.scene, this.camera);
    this.bloomPass = new UnrealBloomPass(
      new THREE.Vector2(Math.max(1, Math.floor(this.width * 0.5)), Math.max(1, Math.floor(this.height * 0.5))),
      0.32,
      0.35,
      1.22,
    );
    this.outputPass = new OutputPass();

    this.composer.addPass(this.renderPass);
    this.composer.addPass(this.bloomPass);
    this.composer.addPass(this.outputPass);

    this.setQuality(initialQuality);
  }

  private computeDpr(quality: GraphicsQuality): number {
    const rawDpr = typeof window !== 'undefined' ? window.devicePixelRatio || 1 : 1;
    if (quality === 'low') return 1;
    if (this.isTouch || quality === 'medium') return Math.min(rawDpr, 1.25);
    return Math.min(rawDpr, 1.5);
  }

  public setQuality(quality: GraphicsQuality): void {
    if (this.currentQuality === quality) return;
    this.currentQuality = quality;

    const dpr = this.computeDpr(quality);
    this.renderer.setPixelRatio(dpr);
    this.renderer.setSize(this.width, this.height, false);

    if (quality === 'low' || (this.isTouch && quality === 'medium')) {
      this.composerEnabled = false;
      this.bloomPass.enabled = false;
      return;
    }

    this.composerEnabled = true;
    this.bloomPass.enabled = true;
    this.composer.setPixelRatio(dpr);
    this.composer.setSize(this.width, this.height);
  }

  public resize(width: number, height: number): void {
    if (width <= 0 || height <= 0) return;
    this.width = width;
    this.height = height;
    this.renderer.setSize(width, height, false);
    this.composer.setSize(width, height);
  }

  public render(): void {
    if (this.composerEnabled) {
      this.composer.render();
      return;
    }
    this.renderer.render(this.scene, this.camera);
  }

  public dispose(): void {
    this.renderPass.dispose();
    this.bloomPass.dispose();
    this.outputPass.dispose();
    this.composer.dispose();
  }
}
