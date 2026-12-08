export interface ControlInput {
  /** Throttle pedal in [0, 1]. */
  throttle: number;
  /** Brake pedal in [0, 1]. */
  brake: number;
  /** Handbrake / drift trigger in [0, 1]. */
  handbrake?: number;
  /** Steering input in [-1, 1], where -1 = left and +1 = right. */
  steer: number;
  shiftUp: boolean;
  shiftDown: boolean;
  reset: boolean;
  toggleCamera: boolean;
  toggleRacingLine: boolean;
  toggleAbs: boolean;
  toggleTc: boolean;
  toggleMute: boolean;
  toggleLighting?: boolean;
  toggleQuality?: boolean;
  toggleHud?: boolean;
  togglePause?: boolean;
}
