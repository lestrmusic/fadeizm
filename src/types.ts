import type { AudioClip, AudioTrack } from "@ableton-extensions/sdk";

export const EPS = 1e-6;
export const RENDER_TAIL_ROUNDING_SEC = 0.002;
export const DIALOG_WIDTH = 380;
export const DIALOG_HEIGHT = 430;
export const ERROR_DIALOG_WIDTH = 360;
export const ERROR_DIALOG_HEIGHT = 200;
export const MIN_FADE_MS = 1;
export const MAX_FADE_MS = 500;
export const SESSION_STATE_TTL_MS = 5 * 60 * 1000;

export type ClipWarpMode = AudioClip<"1.0.0">["warpMode"];
export type FadeShape = "default" | "s-style";

export interface FadeOptions {
  fadeMs: number;
  fadeInOnly: boolean;
  fadeOutOnly: boolean;
  shape: FadeShape;
}

export interface RememberedFadeState {
  options: FadeOptions;
  updatedAt: number;
}

export interface ClipTarget {
  track: AudioTrack<"1.0.0">;
  clip: AudioClip<"1.0.0">;
}

export interface FadedWavResult {
  wavBuffer: Buffer;
  contentHash: string;
}

export interface StagedClip {
  track: AudioTrack<"1.0.0">;
  clip: AudioClip<"1.0.0">;
  contentHash: string;
  startTime: number;
  duration: number;
  name: string;
  color: number;
  isWarped: boolean;
  warpMode: ClipWarpMode;
}

export interface ProcessedClip {
  track: AudioTrack<"1.0.0">;
  clip: AudioClip<"1.0.0">;
  importedPath: string;
  startTime: number;
  duration: number;
  name: string;
  color: number;
  isWarped: boolean;
  warpMode: ClipWarpMode;
}
