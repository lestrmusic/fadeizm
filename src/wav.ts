import * as crypto from "node:crypto";
import { RENDER_TAIL_ROUNDING_SEC, type FadedWavResult, type FadeOptions } from "./types";

export function clamp(value: number, min: number, max: number): number {
  return value < min ? min : value > max ? max : value;
}

function scaleSampleInPlace(
  buf: Buffer,
  pos: number,
  gain: number,
  audioFormat: number,
  bitsPerSample: number,
): void {
  if (audioFormat === 1 && bitsPerSample === 16) {
    const sample = buf.readInt16LE(pos);
    buf.writeInt16LE(clamp(Math.round(sample * gain), -32768, 32767), pos);
  } else if (audioFormat === 1 && bitsPerSample === 24) {
    let sample = buf[pos]! | (buf[pos + 1]! << 8) | (buf[pos + 2]! << 16);
    if (sample & 0x800000) sample |= ~0xffffff;
    const scaled = clamp(Math.round(sample * gain), -8388608, 8388607);
    buf[pos] = scaled & 0xff;
    buf[pos + 1] = (scaled >> 8) & 0xff;
    buf[pos + 2] = (scaled >> 16) & 0xff;
  } else if (audioFormat === 1 && bitsPerSample === 32) {
    const sample = buf.readInt32LE(pos);
    buf.writeInt32LE(clamp(Math.round(sample * gain), -2147483648, 2147483647), pos);
  } else if (audioFormat === 3 && bitsPerSample === 32) {
    const sample = buf.readFloatLE(pos);
    buf.writeFloatLE(sample * gain, pos);
  }
}

function writeWavHeader(
  out: Buffer,
  audioFormat: number,
  numChannels: number,
  sampleRate: number,
  bitsPerSample: number,
  dataSize: number,
  frameCount: number,
): void {
  const bytesPerSample = bitsPerSample / 8;
  const blockAlign = numChannels * bytesPerSample;
  const byteRate = sampleRate * blockAlign;

  if (audioFormat === 3) {
    out.write("RIFF", 0, 4, "ascii");
    out.writeUInt32LE(50 + dataSize, 4);
    out.write("WAVE", 8, 4, "ascii");
    out.write("fmt ", 12, 4, "ascii");
    out.writeUInt32LE(18, 16);
    out.writeUInt16LE(3, 20);
    out.writeUInt16LE(numChannels, 22);
    out.writeUInt32LE(sampleRate, 24);
    out.writeUInt32LE(byteRate, 28);
    out.writeUInt16LE(blockAlign, 32);
    out.writeUInt16LE(32, 34);
    out.writeUInt16LE(0, 36);
    out.write("fact", 38, 4, "ascii");
    out.writeUInt32LE(4, 42);
    out.writeUInt32LE(frameCount, 46);
    out.write("data", 50, 4, "ascii");
    out.writeUInt32LE(dataSize, 54);
    return;
  }

  out.write("RIFF", 0, 4, "ascii");
  out.writeUInt32LE(36 + dataSize, 4);
  out.write("WAVE", 8, 4, "ascii");
  out.write("fmt ", 12, 4, "ascii");
  out.writeUInt32LE(16, 16);
  out.writeUInt16LE(audioFormat, 20);
  out.writeUInt16LE(numChannels, 22);
  out.writeUInt32LE(sampleRate, 24);
  out.writeUInt32LE(byteRate, 28);
  out.writeUInt16LE(blockAlign, 32);
  out.writeUInt16LE(bitsPerSample, 34);
  out.write("data", 36, 4, "ascii");
  out.writeUInt32LE(dataSize, 40);
}

/**
 * Parses a WAV buffer, optionally trims <= 2 ms render-rounding tail, applies
 * fade-in / fade-out in-place into a single-allocation WAV buffer, and returns
 * the WAV bytes alongside a SHA-256 hash of format + faded PCM for deduplication.
 */
export function encodeFadedWav(
  buffer: Buffer,
  options: FadeOptions,
  expectedDurationSec?: number,
): FadedWavResult {
  if (
    buffer.length < 44 ||
    buffer.toString("ascii", 0, 4) !== "RIFF" ||
    buffer.toString("ascii", 8, 12) !== "WAVE"
  ) {
    throw new Error("Unsupported file format (WAV expected).");
  }

  let audioFormat = 0;
  let numChannels = 0;
  let sampleRate = 0;
  let blockAlign = 0;
  let bitsPerSample = 0;
  let dataOffset = -1;
  let dataSize = 0;

  let offset = 12;
  while (offset + 8 <= buffer.length) {
    const chunkId = buffer.toString("ascii", offset, offset + 4);
    const chunkSize = buffer.readUInt32LE(offset + 4);
    const chunkDataStart = offset + 8;
    const remaining = buffer.length - chunkDataStart;

    if (remaining < 0) break;
    const safeChunkSize = Math.min(chunkSize, remaining);

    if (chunkId === "fmt ") {
      if (safeChunkSize < 16) {
        throw new Error("Corrupted WAV fmt chunk.");
      }
      audioFormat = buffer.readUInt16LE(chunkDataStart);
      numChannels = buffer.readUInt16LE(chunkDataStart + 2);
      sampleRate = buffer.readUInt32LE(chunkDataStart + 4);
      blockAlign = buffer.readUInt16LE(chunkDataStart + 12);
      bitsPerSample = buffer.readUInt16LE(chunkDataStart + 14);

      if (audioFormat === 0xfffe && safeChunkSize >= 26) {
        audioFormat = buffer.readUInt16LE(chunkDataStart + 24);
      }
    } else if (chunkId === "data" && dataOffset === -1) {
      dataOffset = chunkDataStart;
      dataSize = safeChunkSize;
    }

    if (chunkSize > remaining) break;
    const nextOffset = chunkDataStart + chunkSize + (chunkSize % 2);
    if (nextOffset <= offset) break;
    offset = nextOffset;
  }

  if (dataOffset === -1 || sampleRate <= 0 || numChannels <= 0 || blockAlign <= 0) {
    throw new Error("Failed to parse WAV headers.");
  }

  const isPcm =
    audioFormat === 1 && (bitsPerSample === 16 || bitsPerSample === 24 || bitsPerSample === 32);
  const isFloat = audioFormat === 3 && bitsPerSample === 32;

  if (!isPcm && !isFloat) {
    throw new Error(`Unsupported WAV format (format=${audioFormat}, bits=${bitsPerSample}).`);
  }

  const bytesPerSample = bitsPerSample / 8;
  if (blockAlign !== numChannels * bytesPerSample) {
    throw new Error("Invalid WAV block alignment.");
  }

  const totalFrames = Math.floor(dataSize / blockAlign);

  // Trim only tiny buffer-rounding tails (<= 2 ms) so tempo automation never truncates real audio
  let effectiveFrames = totalFrames;
  if (expectedDurationSec !== undefined && expectedDurationSec > 0) {
    const expectedFrames = Math.round(expectedDurationSec * sampleRate);
    const diffFrames = totalFrames - expectedFrames;
    if (
      expectedFrames > 0 &&
      diffFrames > 0 &&
      diffFrames <= Math.round(sampleRate * RENDER_TAIL_ROUNDING_SEC)
    ) {
      effectiveFrames = expectedFrames;
    }
  }

  const headerSize = audioFormat === 3 ? 58 : 44;
  const dataOutSize = effectiveFrames * blockAlign;
  const out = Buffer.allocUnsafe(headerSize + dataOutSize);

  writeWavHeader(out, audioFormat, numChannels, sampleRate, bitsPerSample, dataOutSize, effectiveFrames);
  if (dataOutSize > 0) {
    buffer.copy(out, headerSize, dataOffset, dataOffset + dataOutSize);
  }

  const applyFadeIn = options.fadeInOnly || !options.fadeOutOnly;
  const applyFadeOut = options.fadeOutOnly || !options.fadeInOnly;
  const requestedFadeFrames = Math.round((sampleRate * options.fadeMs) / 1000);
  const maxFadeFrames =
    applyFadeIn && applyFadeOut ? Math.floor(effectiveFrames / 2) : effectiveFrames;
  const fadeFrames = effectiveFrames > 1 ? Math.min(requestedFadeFrames, maxFadeFrames) : 0;

  if (fadeFrames > 0) {
    for (let i = 0; i < fadeFrames; i++) {
      const t = i / fadeFrames;
      const gain =
        options.shape === "s-style"
          ? 0.5 * (1 - Math.cos(Math.PI * t))
          : t * t;

      const inFrameOffset = headerSize + i * blockAlign;
      const outFrameOffset = headerSize + (effectiveFrames - 1 - i) * blockAlign;

      for (let ch = 0; ch < numChannels; ch++) {
        if (applyFadeIn) {
          scaleSampleInPlace(
            out,
            inFrameOffset + ch * bytesPerSample,
            gain,
            audioFormat,
            bitsPerSample,
          );
        }
        if (applyFadeOut) {
          scaleSampleInPlace(
            out,
            outFrameOffset + ch * bytesPerSample,
            gain,
            audioFormat,
            bitsPerSample,
          );
        }
      }
    }
  }

  const formatKey = `${audioFormat}|${bitsPerSample}|${numChannels}|${sampleRate}`;
  const contentHash = crypto
    .createHash("sha256")
    .update(formatKey)
    .update(out.subarray(headerSize))
    .digest("hex");

  return { wavBuffer: out, contentHash };
}

export function applyWavFades(
  buffer: Buffer,
  options: FadeOptions,
  expectedDurationSec?: number,
): Buffer {
  return encodeFadedWav(buffer, options, expectedDurationSec).wavBuffer;
}
