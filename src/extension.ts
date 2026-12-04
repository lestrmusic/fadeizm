import * as fs from "node:fs/promises";
import * as path from "node:path";
import {
  AudioClip,
  AudioTrack,
  DataModelObject,
  initialize,
  type ActivationContext,
  type ArrangementSelection,
  type ExtensionContext,
  type Handle,
} from "@ableton-extensions/sdk";

const FADE_MS = 3;
const EPS = 1e-6;

interface ClipTarget {
  track: AudioTrack<"1.0.0">;
  clip: AudioClip<"1.0.0">;
}

interface ProcessedClip {
  track: AudioTrack<"1.0.0">;
  clip: AudioClip<"1.0.0">;
  importedPath: string;
  startTime: number;
  duration: number;
  name: string;
  color: number;
}

function clamp(value: number, min: number, max: number): number {
  return value < min ? min : value > max ? max : value;
}

function sanitizeFileName(name: string): string {
  const cleaned = name.replace(/[<>:"/\\|?*\x00-\x1f]/g, "_").trim();
  return cleaned.length > 0 ? cleaned.slice(0, 60) : "clip";
}

/**
 * Применяет плавный косинусный fade-in и fade-out (3 мс) напрямую к WAV-буферу.
 * Поддерживает 16-bit PCM, 24-bit PCM, 32-bit PCM, 32-bit IEEE Float и WAVE_FORMAT_EXTENSIBLE.
 */
function applyWavFades(buffer: Buffer, fadeMs: number): Buffer {
  if (
    buffer.length < 44 ||
    buffer.toString("ascii", 0, 4) !== "RIFF" ||
    buffer.toString("ascii", 8, 12) !== "WAVE"
  ) {
    throw new Error("fadeizm: неподдерживаемый формат файла (ожидается WAV).");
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

    if (chunkId === "fmt " && chunkDataStart + 16 <= buffer.length) {
      audioFormat = buffer.readUInt16LE(chunkDataStart);
      numChannels = buffer.readUInt16LE(chunkDataStart + 2);
      sampleRate = buffer.readUInt32LE(chunkDataStart + 4);
      blockAlign = buffer.readUInt16LE(chunkDataStart + 12);
      bitsPerSample = buffer.readUInt16LE(chunkDataStart + 14);

      if (audioFormat === 0xfffe && chunkSize >= 40 && chunkDataStart + 26 <= buffer.length) {
        audioFormat = buffer.readUInt16LE(chunkDataStart + 24);
      }
    } else if (chunkId === "data") {
      dataOffset = chunkDataStart;
      dataSize = Math.min(chunkSize, buffer.length - chunkDataStart);
      break;
    }

    offset = chunkDataStart + chunkSize + (chunkSize % 2);
  }

  if (dataOffset === -1 || sampleRate <= 0 || numChannels <= 0 || blockAlign <= 0) {
    throw new Error("fadeizm: не удалось прочитать заголовки WAV.");
  }

  const isPcm = audioFormat === 1 && (bitsPerSample === 16 || bitsPerSample === 24 || bitsPerSample === 32);
  const isFloat = audioFormat === 3 && bitsPerSample === 32;

  if (!isPcm && !isFloat) {
    throw new Error(`fadeizm: неподдерживаемый формат WAV (format=${audioFormat}, bits=${bitsPerSample}).`);
  }

  const bytesPerSample = bitsPerSample / 8;
  const totalFrames = Math.floor(dataSize / blockAlign);
  const requestedFadeFrames = Math.round((sampleRate * fadeMs) / 1000);
  const fadeFrames = Math.min(requestedFadeFrames, Math.floor(totalFrames / 2));

  if (fadeFrames <= 0) {
    return buffer;
  }

  const out = Buffer.from(buffer);

  const scaleSample = (pos: number, gain: number): void => {
    if (audioFormat === 1 && bitsPerSample === 16) {
      const sample = out.readInt16LE(pos);
      out.writeInt16LE(clamp(Math.round(sample * gain), -32768, 32767), pos);
    } else if (audioFormat === 1 && bitsPerSample === 24) {
      let sample = out[pos]! | (out[pos + 1]! << 8) | (out[pos + 2]! << 16);
      if (sample & 0x800000) sample |= ~0xffffff;
      const scaled = clamp(Math.round(sample * gain), -8388608, 8388607);
      out[pos] = scaled & 0xff;
      out[pos + 1] = (scaled >> 8) & 0xff;
      out[pos + 2] = (scaled >> 16) & 0xff;
    } else if (audioFormat === 1 && bitsPerSample === 32) {
      const sample = out.readInt32LE(pos);
      out.writeInt32LE(clamp(Math.round(sample * gain), -2147483648, 2147483647), pos);
    } else if (audioFormat === 3 && bitsPerSample === 32) {
      const sample = out.readFloatLE(pos);
      out.writeFloatLE(sample * gain, pos);
    }
  };

  for (let i = 0; i < fadeFrames; i++) {
    // Плавная кривая без щелчков на краях (0 в самом первом/последнем сэмпле)
    const t = i / fadeFrames;
    const gain = 0.5 * (1 - Math.cos(Math.PI * t));

    const inFrameOffset = dataOffset + i * blockAlign;
    const outFrameOffset = dataOffset + (totalFrames - 1 - i) * blockAlign;

    for (let ch = 0; ch < numChannels; ch++) {
      scaleSample(inFrameOffset + ch * bytesPerSample, gain);
      scaleSample(outFrameOffset + ch * bytesPerSample, gain);
    }
  }

  return out;
}

async function processTargets(
  context: ExtensionContext<"1.0.0">,
  targets: ClipTarget[],
): Promise<void> {
  const activeTargets = targets.filter((t) => !t.clip.muted && t.clip.duration > EPS);
  if (activeTargets.length === 0) {
    console.log("fadeizm: нет активных аудиоклипов для обработки.");
    return;
  }

  await context.ui.withinProgressDialog(
    "fadeizm: Apply 3ms Fades",
    { progress: 0 },
    async (update, abortSignal) => {
      const processed: ProcessedClip[] = [];
      const tempFilesToClean: string[] = [];

      try {
        for (let i = 0; i < activeTargets.length; i++) {
          if (abortSignal.aborted) return;

          const { track, clip } = activeTargets[i]!;
          const progress = Math.round((i / activeTargets.length) * 80);
          await update(`Обработка ${i + 1}/${activeTargets.length}: ${clip.name || "Audio Clip"}`, progress);

          const startTime = clip.startTime;
          const endTime = clip.endTime;
          const duration = clip.duration;
          const name = clip.name;
          const color = clip.color;

          const renderedPath = await context.resources.renderPreFxAudio(track, startTime, endTime);
          if (abortSignal.aborted) return;

          if (!renderedPath.toLowerCase().endsWith(".wav")) {
            console.error(
              "fadeizm: в настройках Live (Settings → Record, Warp & Launch → File Type) должен быть выбран WAV.",
            );
            return;
          }

          const rawWav = await fs.readFile(renderedPath);
          const fadedWav = applyWavFades(rawWav, FADE_MS);

          const tempDir = context.environment.tempDirectory ?? path.dirname(renderedPath);
          const outFileName = `${sanitizeFileName(name)}_fadeizm_${Date.now()}_${i}.wav`;
          const outPath = path.join(tempDir, outFileName);

          await fs.writeFile(outPath, fadedWav);
          tempFilesToClean.push(outPath);

          if (abortSignal.aborted) return;

          const importedPath = await context.resources.importIntoProject(outPath);
          processed.push({
            track,
            clip,
            importedPath,
            startTime,
            duration,
            name,
            color,
          });
        }

        if (abortSignal.aborted || processed.length === 0) return;

        await update("Замена клипов на таймлайне…", 90);

        const created = await context.withinTransaction(() =>
          Promise.all(
            processed.map(async (item) => {
              await item.track.deleteClip(item.clip);
              const newClip = await item.track.createAudioClip({
                filePath: item.importedPath,
                startTime: item.startTime,
                duration: item.duration,
                isWarped: false,
              });
              return { newClip, name: item.name, color: item.color };
            }),
          ),
        );

        context.withinTransaction(() => {
          for (const item of created) {
            item.newClip.name = item.name;
            item.newClip.color = item.color;
          }
        });

        await update("Готово", 100);
      } finally {
        await Promise.all(
          tempFilesToClean.map((filePath) => fs.unlink(filePath).catch(() => undefined)),
        );
      }
    },
  );
}

export function activate(activation: ActivationContext): void {
  const context = initialize(activation, "1.0.0");

  context.commands.registerCommand("fadeizm.applyToSelection", (arg: unknown) => {
    void (async () => {
      const selection = arg as ArrangementSelection;
      const tracks = selection.selected_lanes
        .map((handle) => context.getObjectFromHandle(handle, DataModelObject))
        .filter((obj): obj is AudioTrack<"1.0.0"> => obj instanceof AudioTrack);

      const targets: ClipTarget[] = [];
      for (const track of tracks) {
        for (const clip of track.arrangementClips) {
          if (
            clip instanceof AudioClip &&
            clip.endTime > selection.time_selection_start + EPS &&
            clip.startTime < selection.time_selection_end - EPS
          ) {
            targets.push({ track, clip });
          }
        }
      }

      await processTargets(context, targets);
    })().catch((e) => console.error("fadeizm error:", e));
  });

  context.commands.registerCommand("fadeizm.applyToClip", (arg: unknown) => {
    void (async () => {
      const clip = context.getObjectFromHandle(arg as Handle, AudioClip);
      const parent = clip.parent;
      if (!(parent instanceof AudioTrack)) {
        console.log("fadeizm: поддерживаются только аудиоклипы в Arrangement View.");
        return;
      }
      await processTargets(context, [{ track: parent, clip }]);
    })().catch((e) => console.error("fadeizm error:", e));
  });

  void context.ui.registerContextMenuAction(
    "AudioTrack.ArrangementSelection",
    "fadeizm: Apply 3ms Fades",
    "fadeizm.applyToSelection",
  );

  void context.ui.registerContextMenuAction(
    "AudioClip",
    "fadeizm: Apply 3ms Fades",
    "fadeizm.applyToClip",
  );
}
