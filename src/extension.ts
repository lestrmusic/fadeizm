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
} from "@ableton-extensions/sdk";
import {
  DIALOG_HEIGHT,
  DIALOG_WIDTH,
  EPS,
  SESSION_STATE_TTL_MS,
  type ClipTarget,
  type FadeOptions,
  type ProcessedClip,
  type RememberedFadeState,
  type StagedClip,
} from "./types";
import { buildDialogUrl, parseDialogResult, showErrorDialog } from "./ui";
import { encodeFadedWav } from "./wav";

let isCommandRunning = false;
let rememberedState: RememberedFadeState | null = null;

function loadRememberedOptions(): FadeOptions | null {
  if (!rememberedState) return null;
  if (Date.now() - rememberedState.updatedAt > SESSION_STATE_TTL_MS) {
    rememberedState = null;
    return null;
  }
  return rememberedState.options;
}

function saveRememberedOptions(options: FadeOptions): void {
  rememberedState = {
    options: { ...options },
    updatedAt: Date.now(),
  };
}

function sanitizeFileName(name: string): string {
  const cleaned = name.replace(/[<>:"/\\|?*\x00-\x1f]/g, "_").trim();
  return cleaned.length > 0 ? cleaned.slice(0, 60) : "clip";
}

function getModeLabel(options: FadeOptions): string {
  if (options.fadeInOnly && !options.fadeOutOnly) return "In Only";
  if (options.fadeOutOnly && !options.fadeInOnly) return "Out Only";
  return "In+Out";
}

function getModeTag(options: FadeOptions): string {
  if (options.fadeInOnly && !options.fadeOutOnly) return "in";
  if (options.fadeOutOnly && !options.fadeInOnly) return "out";
  return "inout";
}

async function applyFadesToTargets(
  context: ExtensionContext<"1.0.0">,
  targets: ClipTarget[],
  options: FadeOptions,
): Promise<void> {
  if (targets.length === 0) {
    console.log("Fadeizm: no active audio clips in selection.");
    return;
  }

  const tempo = context.application.song.tempo;
  const modeLabel = getModeLabel(options);
  const modeTag = getModeTag(options);
  const shapeLabel = options.shape === "s-style" ? "S-Style" : "Default";
  const shapeTag = options.shape === "s-style" ? "s" : "def";
  let fatalError: string | null = null;

  await context.ui.withinProgressDialog(
    `Fadeizm (${options.fadeMs} ms, ${modeLabel}, ${shapeLabel})`,
    { progress: 0 },
    async (update, abortSignal) => {
      const staged: StagedClip[] = [];
      const uniqueTempByHash = new Map<string, { outPath: string; label: string }>();
      const importedByHash = new Map<string, string>();
      const processed: ProcessedClip[] = [];
      const tempFilesToClean: string[] = [];
      const importedFilesToClean: string[] = [];
      let committed = false;

      const safeUpdate = async (message: string, progress: number): Promise<void> => {
        if (abortSignal.aborted) return;
        try {
          await update(message, progress);
        } catch {
          if (!abortSignal.aborted) {
            throw new Error("Progress dialog update failed.");
          }
        }
      };

      try {
        // Stage 1: Render each clip, apply fades, and deduplicate identical WAVs by SHA-256 hash
        for (let i = 0; i < targets.length; i++) {
          if (abortSignal.aborted) return;

          const { track, clip } = targets[i]!;
          const progress = Math.round((i / targets.length) * 60);
          await safeUpdate(`Processing ${i + 1}/${targets.length}: ${clip.name || "Audio Clip"}`, progress);
          if (abortSignal.aborted) return;

          const startTime = clip.startTime;
          const endTime = clip.endTime;
          const duration = clip.duration;
          const name = clip.name;
          const color = clip.color;
          const isWarped = clip.warping;
          const warpMode = clip.warpMode;

          const renderedPath = await context.resources.renderPreFxAudio(track, startTime, endTime);
          tempFilesToClean.push(renderedPath);

          if (abortSignal.aborted) return;

          if (!renderedPath.toLowerCase().endsWith(".wav")) {
            fatalError =
              "Record File Type must be set to WAV in Live Settings (Settings → Record, Warp & Launch → File Type).";
            console.error(`Fadeizm: ${fatalError}`);
            return;
          }

          const expectedDurationSec = tempo > 0 ? (duration * 60) / tempo : undefined;
          const rawWav = await fs.readFile(renderedPath);
          const { wavBuffer, contentHash } = encodeFadedWav(rawWav, options, expectedDurationSec);

          if (!uniqueTempByHash.has(contentHash)) {
            const tempDir = context.environment.tempDirectory ?? path.dirname(renderedPath);
            const outFileName = `${sanitizeFileName(name)}_Fadeizm_${options.fadeMs}ms_${modeTag}_${shapeTag}_${Date.now()}_${uniqueTempByHash.size}.wav`;
            const outPath = path.join(tempDir, outFileName);
            await fs.writeFile(outPath, wavBuffer);
            tempFilesToClean.push(outPath);
            uniqueTempByHash.set(contentHash, { outPath, label: name || "Audio Clip" });
          }

          staged.push({
            track,
            clip,
            contentHash,
            startTime,
            duration,
            name,
            color,
            isWarped,
            warpMode,
          });
        }

        if (abortSignal.aborted || staged.length === 0) return;

        // Stage 2: Import each unique WAV once into the Live project
        const uniqueEntries = Array.from(uniqueTempByHash.entries());
        for (let i = 0; i < uniqueEntries.length; i++) {
          if (abortSignal.aborted) return;

          const [contentHash, info] = uniqueEntries[i]!;
          const progress = 60 + Math.round((i / uniqueEntries.length) * 25);
          await safeUpdate(`Importing ${i + 1}/${uniqueEntries.length}: ${info.label}`, progress);
          if (abortSignal.aborted) return;

          const importedPath = await context.resources.importIntoProject(info.outPath);
          importedFilesToClean.push(importedPath);
          importedByHash.set(contentHash, importedPath);
        }

        if (abortSignal.aborted) return;

        for (const item of staged) {
          const importedPath = importedByHash.get(item.contentHash);
          if (!importedPath) {
            throw new Error(`Missing imported file for clip "${item.name}".`);
          }
          processed.push({
            track: item.track,
            clip: item.clip,
            importedPath,
            startTime: item.startTime,
            duration: item.duration,
            name: item.name,
            color: item.color,
            isWarped: item.isWarped,
            warpMode: item.warpMode,
          });
        }

        if (abortSignal.aborted || processed.length === 0) return;

        await safeUpdate("Replacing clips on timeline...", 90);
        if (abortSignal.aborted) return;

        // withinTransaction is strictly synchronous in SDK 1.0.0-beta.1: group delete+create in
        // one transaction, then apply metadata to resolved clips in a follow-up transaction.
        const created = await context.withinTransaction(() =>
          Promise.all(
            processed.map((item) => {
              const deletePromise = item.track.deleteClip(item.clip);
              const createPromise = item.track.createAudioClip({
                filePath: item.importedPath,
                startTime: item.startTime,
                duration: item.duration,
                isWarped: item.isWarped,
              });
              return Promise.all([deletePromise, createPromise]).then(([, newClip]) => ({
                newClip,
                name: item.name,
                color: item.color,
                isWarped: item.isWarped,
                warpMode: item.warpMode,
              }));
            }),
          ),
        );

        committed = true;

        context.withinTransaction(() => {
          for (const item of created) {
            item.newClip.name = item.name;
            item.newClip.color = item.color;
            if (item.isWarped) {
              item.newClip.warpMode = item.warpMode;
            }
          }
        });

        await safeUpdate("Done", 100);
      } catch (e) {
        if (abortSignal.aborted) return;
        fatalError = e instanceof Error ? e.message : String(e);
        console.error("Fadeizm error:", e);
      } finally {
        await Promise.all(
          tempFilesToClean.map((filePath) => fs.unlink(filePath).catch(() => undefined)),
        );
        if (!committed && importedFilesToClean.length > 0) {
          await Promise.all(
            importedFilesToClean.flatMap((filePath) => [
              fs.unlink(filePath).catch(() => undefined),
              fs.unlink(`${filePath}.asd`).catch(() => undefined),
            ]),
          );
        }
      }
    },
  );

  if (fatalError) {
    await showErrorDialog(context, fatalError);
  }
}

export function activate(activation: ActivationContext): void {
  const context = initialize(activation, "1.0.0");

  context.commands.registerCommand("fadeizm.openDialog", (arg: unknown) => {
    if (isCommandRunning) return;
    isCommandRunning = true;

    void (async () => {
      try {
        const selection = arg as ArrangementSelection;
        const tracks = selection.selected_lanes
          .map((handle) => context.getObjectFromHandle(handle, DataModelObject))
          .filter((obj): obj is AudioTrack<"1.0.0"> => obj instanceof AudioTrack);

        const targets: ClipTarget[] = [];
        for (const track of tracks) {
          for (const clip of track.arrangementClips) {
            if (
              clip instanceof AudioClip &&
              !clip.muted &&
              clip.duration > EPS &&
              clip.endTime > selection.time_selection_start + EPS &&
              clip.startTime < selection.time_selection_end - EPS
            ) {
              targets.push({ track, clip });
            }
          }
        }

        const initialOptions = loadRememberedOptions();
        let result: string;
        try {
          result = await context.ui.showModalDialog(
            buildDialogUrl(targets.length, initialOptions),
            DIALOG_WIDTH,
            DIALOG_HEIGHT,
          );
        } catch {
          return;
        }

        if (targets.length === 0) {
          return;
        }

        const options = parseDialogResult(result);
        if (!options) {
          return;
        }

        saveRememberedOptions(options);
        await applyFadesToTargets(context, targets, options);
      } catch (e) {
        console.error("Fadeizm error:", e);
        const msg = e instanceof Error ? e.message : String(e);
        void showErrorDialog(context, msg);
      } finally {
        isCommandRunning = false;
      }
    })();
  });

  void context.ui
    .registerContextMenuAction(
      "AudioTrack.ArrangementSelection",
      "Go!",
      "fadeizm.openDialog",
    )
    .catch((e) => console.error("Fadeizm menu registration error:", e));
}
