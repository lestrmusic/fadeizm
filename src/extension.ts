import * as fs from "node:fs/promises";
import * as path from "node:path";
import * as zlib from "node:zlib";
import {
  AudioClip,
  AudioTrack,
  DataModelObject,
  initialize,
  type ActivationContext,
  type ArrangementSelection,
  type ExtensionContext,
} from "@ableton-extensions/sdk";

const EPS = 1e-6;
const CLIP_TIME_TOLERANCE = 1e-3;
const DUAL_MONO_TOLERANCE = 1e-4;
const DIALOG_WIDTH = 380;
const DIALOG_HEIGHT = 360;
const ALLOWED_FADES_MS = new Set([1, 3, 10, 20]);

interface ClipTarget {
  track: AudioTrack<"1.0.0">;
  clip: AudioClip<"1.0.0">;
  audioTrackIndex: number;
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

interface AlsClipInfo {
  start: number;
  end: number;
  sampleVolume: number;
  name: string;
  disabled: boolean;
}

interface AlsTrackInfo {
  audioTrackIndex: number;
  userName: string;
  effectiveName: string;
  clips: AlsClipInfo[];
}

function clamp(value: number, min: number, max: number): number {
  return value < min ? min : value > max ? max : value;
}

function sanitizeFileName(name: string): string {
  const cleaned = name.replace(/[<>:"/\\|?*\x00-\x1f]/g, "_").trim();
  return cleaned.length > 0 ? cleaned.slice(0, 60) : "clip";
}

function unescapeXml(value: string): string {
  return value
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'");
}

function buildDialogUrl(): string {
  const html = `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8" />
<title>fadeizm</title>
<style>
  * {
    box-sizing: border-box;
    margin: 0;
    padding: 0;
    user-select: none;
    -webkit-user-select: none;
  }

  html, body {
    width: 100%;
    height: 100%;
    overflow: hidden;
    background: #2c353c;
    color: #e6edf2;
    font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Helvetica, Arial, sans-serif;
    font-size: 13px;
  }

  .app {
    display: flex;
    flex-direction: column;
    height: 100%;
  }

  .topbar {
    height: 34px;
    background: #232b31;
    border-bottom: 1px solid #3b464f;
    display: flex;
    align-items: center;
    justify-content: center;
    flex-shrink: 0;
  }

  .topbar-title {
    font-size: 14px;
    font-weight: 600;
    letter-spacing: 0.4px;
    color: #ecf2f6;
  }

  .content {
    flex: 1;
    padding: 12px 16px 10px 16px;
    display: flex;
    flex-direction: column;
    justify-content: space-between;
    gap: 8px;
  }

  fieldset.group {
    border: 1px solid #7d8991;
    border-radius: 6px;
    padding: 8px 14px 10px 14px;
  }

  fieldset.group legend {
    margin: 0 auto;
    padding: 0 8px;
    text-align: center;
    font-size: 12px;
    color: #dce4ea;
    letter-spacing: 0.2px;
  }

  .options-grid {
    display: grid;
    grid-template-columns: 1fr 1fr;
    gap: 8px 16px;
    margin-top: 2px;
  }

  .option {
    display: flex;
    align-items: center;
    gap: 10px;
    padding: 6px 8px;
    border-radius: 5px;
    cursor: pointer;
    transition: background 0.12s ease;
  }

  .option:hover {
    background: rgba(255, 255, 255, 0.05);
  }

  .checkbox {
    width: 18px;
    height: 18px;
    border: 1.5px solid #8a969e;
    border-radius: 4px;
    background: #252d33;
    display: flex;
    align-items: center;
    justify-content: center;
    flex-shrink: 0;
    transition: border-color 0.12s ease, background 0.12s ease;
  }

  .checkbox svg {
    width: 12px;
    height: 12px;
    opacity: 0;
    stroke: #1b2227;
    stroke-width: 2.8;
    stroke-linecap: round;
    stroke-linejoin: round;
    fill: none;
    transition: opacity 0.1s ease;
  }

  .option.selected .checkbox {
    background: #59b4d9;
    border-color: #59b4d9;
  }

  .option.selected .checkbox svg {
    opacity: 1;
  }

  .option-label {
    font-size: 13px;
    color: #e6edf2;
    font-weight: 500;
  }

  .notice-box {
    border: 1.5px solid #e3b256;
    border-radius: 7px;
    background: #363329;
    box-shadow: inset 0 0 0 1px rgba(227, 178, 86, 0.18);
    padding: 11px 14px;
    font-size: 13px;
    font-weight: 700;
    line-height: 1.44;
    letter-spacing: 0.15px;
    color: #f7f2e6;
    text-align: center;
  }

  .notice-hotkey {
    color: #ffd166;
    font-weight: 800;
  }

  .actions {
    display: flex;
    justify-content: center;
    gap: 11px;
    width: 88%;
    margin: 0 auto;
  }

  .btn {
    flex: 1;
    height: 30px;
    border-radius: 5px;
    border: 1px solid #8a969e;
    background: #2c353c;
    color: #eef3f7;
    font-size: 12.2px;
    font-weight: 600;
    cursor: pointer;
    transition: background 0.12s ease, border-color 0.12s ease;
  }

  .btn:hover {
    background: #37434d;
  }

  .btn:active {
    background: #232b31;
  }

  .btn-primary {
    border-color: #59b4d9;
    background: #2f4450;
  }

  .btn-primary:hover {
    background: #395564;
    border-color: #74c5e6;
  }

  .footer {
    display: flex;
    align-items: center;
    justify-content: center;
    gap: 7px;
    padding-top: 2px;
    color: #96a3ac;
    font-size: 13.2px;
    letter-spacing: 0.2px;
    pointer-events: none;
    cursor: default;
  }

  .footer svg {
    width: 16px;
    height: 16px;
    flex-shrink: 0;
  }
</style>
</head>
<body>
  <div class="app">
    <div class="topbar">
      <div class="topbar-title">fadeizm</div>
    </div>
    <div class="content">
      <fieldset class="group">
        <legend align="center">Fade Duration</legend>
        <div class="options-grid" id="options">
          <div class="option selected" data-ms="1" role="checkbox" aria-checked="true" tabindex="0">
            <div class="checkbox">
              <svg viewBox="0 0 14 14"><polyline points="2.5 7.5 5.8 10.5 11.5 3.5"></polyline></svg>
            </div>
            <span class="option-label">1 ms</span>
          </div>
          <div class="option" data-ms="3" role="checkbox" aria-checked="false" tabindex="0">
            <div class="checkbox">
              <svg viewBox="0 0 14 14"><polyline points="2.5 7.5 5.8 10.5 11.5 3.5"></polyline></svg>
            </div>
            <span class="option-label">3 ms</span>
          </div>
          <div class="option" data-ms="10" role="checkbox" aria-checked="false" tabindex="0">
            <div class="checkbox">
              <svg viewBox="0 0 14 14"><polyline points="2.5 7.5 5.8 10.5 11.5 3.5"></polyline></svg>
            </div>
            <span class="option-label">10 ms</span>
          </div>
          <div class="option" data-ms="20" role="checkbox" aria-checked="false" tabindex="0">
            <div class="checkbox">
              <svg viewBox="0 0 14 14"><polyline points="2.5 7.5 5.8 10.5 11.5 3.5"></polyline></svg>
            </div>
            <span class="option-label">20 ms</span>
          </div>
        </div>
      </fieldset>

      <div class="notice-box">
        Please save the project <span class="notice-hotkey">[CTRL(CMD)+S]</span>. All audios will be consolidated with fades applied.
      </div>

      <div class="actions">
        <button type="button" class="btn btn-primary" id="applyBtn">Apply</button>
        <button type="button" class="btn" id="cancelBtn">Cancel</button>
      </div>

      <div class="footer">
        <svg viewBox="0 0 24 24" aria-hidden="true">
          <defs>
            <radialGradient id="igGrad" cx="30%" cy="107%" r="150%">
              <stop offset="0%" stop-color="#fdf497" />
              <stop offset="5%" stop-color="#fdf497" />
              <stop offset="45%" stop-color="#fd5949" />
              <stop offset="60%" stop-color="#d6249f" />
              <stop offset="90%" stop-color="#285AEB" />
            </radialGradient>
          </defs>
          <rect x="1" y="1" width="22" height="22" rx="5.5" ry="5.5" fill="url(#igGrad)" />
          <rect x="5" y="5" width="14" height="14" rx="3.8" ry="3.8" fill="none" stroke="#ffffff" stroke-width="1.8" />
          <circle cx="12" cy="12" r="3.3" fill="none" stroke="#ffffff" stroke-width="1.8" />
          <circle cx="16.3" cy="7.7" r="1.05" fill="#ffffff" />
        </svg>
        <span>instagram.com/lestrmusic</span>
      </div>
    </div>
  </div>

  <script>
    (function () {
      var selectedMs = "1";
      var options = Array.prototype.slice.call(document.querySelectorAll(".option"));

      function selectOption(ms) {
        selectedMs = String(ms);
        options.forEach(function (el) {
          var isSelected = el.getAttribute("data-ms") === selectedMs;
          el.classList.toggle("selected", isSelected);
          el.setAttribute("aria-checked", isSelected ? "true" : "false");
        });
      }

      function sendResult(resultString) {
        var msg = { method: "close_and_send", params: [String(resultString)] };
        if (window.chrome && window.chrome.webview && typeof window.chrome.webview.postMessage === "function") {
          window.chrome.webview.postMessage(msg);
        } else if (
          window.webkit &&
          window.webkit.messageHandlers &&
          window.webkit.messageHandlers.live &&
          typeof window.webkit.messageHandlers.live.postMessage === "function"
        ) {
          window.webkit.messageHandlers.live.postMessage(msg);
        }
      }

      options.forEach(function (el) {
        el.addEventListener("click", function () {
          selectOption(el.getAttribute("data-ms"));
        });
        el.addEventListener("keydown", function (e) {
          if (e.key === " " || e.key === "Spacebar") {
            e.preventDefault();
            selectOption(el.getAttribute("data-ms"));
          }
        });
      });

      document.getElementById("applyBtn").addEventListener("click", function () {
        sendResult(selectedMs);
      });

      document.getElementById("cancelBtn").addEventListener("click", function () {
        sendResult("cancel");
      });

      document.addEventListener("keydown", function (e) {
        if (e.key === "Escape") {
          e.preventDefault();
          sendResult("cancel");
        } else if (e.key === "Enter") {
          e.preventDefault();
          sendResult(selectedMs);
        }
      });
    })();
  </script>
</body>
</html>`;

  return `data:text/html;charset=utf-8,${encodeURIComponent(html)}`;
}

/**
 * Finds the index of the matching closing tag </tagName> starting immediately
 * after an opening <tagName ...> tag, properly handling nested tags of the same name.
 */
function findMatchingCloseTag(xml: string, searchFrom: number, tagName: string): number {
  const openPrefix = `<${tagName}`;
  const closeToken = `</${tagName}>`;
  let depth = 1;
  let pos = searchFrom;

  while (depth > 0) {
    const nextClose = xml.indexOf(closeToken, pos);
    if (nextClose === -1) return -1;

    let nextOpen = xml.indexOf(openPrefix, pos);
    while (nextOpen !== -1 && nextOpen < nextClose) {
      const charAfter = xml[nextOpen + openPrefix.length];
      if (charAfter === " " || charAfter === ">" || charAfter === "/" || charAfter === "\t" || charAfter === "\n" || charAfter === "\r") {
        break;
      }
      nextOpen = xml.indexOf(openPrefix, nextOpen + openPrefix.length);
    }

    if (nextOpen !== -1 && nextOpen < nextClose) {
      const tagEnd = xml.indexOf(">", nextOpen);
      if (tagEnd === -1) return -1;
      if (xml[tagEnd - 1] !== "/") {
        depth++;
      }
      pos = tagEnd + 1;
    } else {
      depth--;
      if (depth === 0) return nextClose;
      pos = nextClose + closeToken.length;
    }
  }

  return -1;
}

function extractElementSlice(xml: string, tagName: string, searchFrom = 0): { inner: string; endPos: number } | null {
  const openPrefix = `<${tagName}`;
  let openStart = xml.indexOf(openPrefix, searchFrom);

  while (openStart !== -1) {
    const charAfter = xml[openStart + openPrefix.length];
    if (charAfter === " " || charAfter === ">" || charAfter === "/" || charAfter === "\t" || charAfter === "\n" || charAfter === "\r") {
      break;
    }
    openStart = xml.indexOf(openPrefix, openStart + openPrefix.length);
  }

  if (openStart === -1) return null;

  const openEnd = xml.indexOf(">", openStart);
  if (openEnd === -1) return null;
  if (xml[openEnd - 1] === "/") {
    return { inner: "", endPos: openEnd + 1 };
  }

  const closeStart = findMatchingCloseTag(xml, openEnd + 1, tagName);
  if (closeStart === -1) return null;

  return {
    inner: xml.slice(openEnd + 1, closeStart),
    endPos: closeStart + tagName.length + 3,
  };
}

function parseAlsAudioTracks(xml: string): AlsTrackInfo[] {
  const liveSetIdx = xml.indexOf("<LiveSet");
  const tracksSection = extractElementSlice(xml, "Tracks", liveSetIdx !== -1 ? liveSetIdx : 0);
  if (!tracksSection) return [];

  const tracksXml = tracksSection.inner;
  const result: AlsTrackInfo[] = [];
  let cursor = 0;
  let audioTrackIndex = 0;

  while (cursor < tracksXml.length) {
    const trackSlice = extractElementSlice(tracksXml, "AudioTrack", cursor);
    if (!trackSlice) break;
    cursor = trackSlice.endPos;

    const trackXml = trackSlice.inner;
    const deviceChainPos = trackXml.indexOf("<DeviceChain");
    const headerXml = deviceChainPos !== -1 ? trackXml.slice(0, deviceChainPos) : trackXml.slice(0, 2000);

    const effMatch = /<EffectiveName\s+Value="([^"]*)"/.exec(headerXml);
    const userMatch = /<UserName\s+Value="([^"]*)"/.exec(headerXml);
    const effectiveName = effMatch ? unescapeXml(effMatch[1]!) : "";
    const userName = userMatch ? unescapeXml(userMatch[1]!) : "";

    const clips: AlsClipInfo[] = [];
    const mainSeq = extractElementSlice(trackXml, "MainSequencer");
    if (mainSeq) {
      const sampleSection = extractElementSlice(mainSeq.inner, "Sample");
      const arrAuto = sampleSection ? extractElementSlice(sampleSection.inner, "ArrangerAutomation") : null;
      const eventsSection = arrAuto ? extractElementSlice(arrAuto.inner, "Events") : null;

      if (eventsSection) {
        const eventsXml = eventsSection.inner;
        let clipCursor = 0;

        while (clipCursor < eventsXml.length) {
          const clipStartTag = eventsXml.indexOf("<AudioClip", clipCursor);
          if (clipStartTag === -1) break;

          const clipOpenEnd = eventsXml.indexOf(">", clipStartTag);
          if (clipOpenEnd === -1) break;

          const clipClose = findMatchingCloseTag(eventsXml, clipOpenEnd + 1, "AudioClip");
          if (clipClose === -1) break;

          const openTagText = eventsXml.slice(clipStartTag, clipOpenEnd + 1);
          const clipBody = eventsXml.slice(clipOpenEnd + 1, clipClose);
          clipCursor = clipClose + "</AudioClip>".length;

          const startMatch = /<CurrentStart\s+Value="([^"]+)"/.exec(clipBody);
          const timeAttrMatch = /\bTime="([^"]+)"/.exec(openTagText);
          const endMatch = /<CurrentEnd\s+Value="([^"]+)"/.exec(clipBody);
          const volMatch = /<SampleVolume\s+Value="([^"]+)"/.exec(clipBody);
          const nameMatch = /<Name\s+Value="([^"]*)"/.exec(clipBody);
          const disabledMatch = /<Disabled\s+Value="([^"]+)"/.exec(clipBody);

          const start = Number(startMatch ? startMatch[1] : timeAttrMatch ? timeAttrMatch[1] : NaN);
          const end = Number(endMatch ? endMatch[1] : NaN);
          const rawVol = volMatch ? Number(volMatch[1]) : 1.0;

          if (Number.isFinite(start) && Number.isFinite(end) && Number.isFinite(rawVol)) {
            clips.push({
              start,
              end,
              sampleVolume: rawVol <= 0.00032 ? 0 : rawVol,
              name: nameMatch ? unescapeXml(nameMatch[1]!) : "",
              disabled: disabledMatch ? disabledMatch[1] === "true" : false,
            });
          }
        }
      }
    }

    result.push({
      audioTrackIndex,
      userName,
      effectiveName,
      clips,
    });
    audioTrackIndex++;
  }

  return result;
}

async function findNewestAlsInParentDirs(startDir: string, maxLevels: number): Promise<string | null> {
  let currentDir = path.resolve(startDir);

  for (let level = 0; level <= maxLevels; level++) {
    if (path.basename(currentDir).toLowerCase() !== "backup") {
      try {
        const entries = await fs.readdir(currentDir, { withFileTypes: true });
        let newestPath: string | null = null;
        let newestMtime = -1;

        for (const entry of entries) {
          if (entry.isFile() && entry.name.toLowerCase().endsWith(".als")) {
            const fullPath = path.join(currentDir, entry.name);
            try {
              const stat = await fs.stat(fullPath);
              if (stat.mtimeMs > newestMtime) {
                newestMtime = stat.mtimeMs;
                newestPath = fullPath;
              }
            } catch {
              // Ignore unreadable file
            }
          }
        }

        if (newestPath) {
          return newestPath;
        }
      } catch {
        // Ignore unreadable directory
      }
    }

    const parentDir = path.dirname(currentDir);
    if (parentDir === currentDir) break;
    currentDir = parentDir;
  }

  return null;
}

async function discoverCurrentAlsPath(
  context: ExtensionContext<"1.0.0">,
  targets: ClipTarget[],
): Promise<string | null> {
  // Primary method: resolve the active Live project folder via a tiny temporary WAV probe
  const tempDir = context.environment.tempDirectory;
  if (tempDir) {
    const probeTempPath = path.join(tempDir, `_fadeizm_probe_${Date.now()}.wav`);
    let importedProbePath: string | null = null;
    try {
      const tinySilentWav = buildWav(1, 1, 44100, 16, Buffer.alloc(2), 1);
      await fs.writeFile(probeTempPath, tinySilentWav);
      importedProbePath = await context.resources.importIntoProject(probeTempPath);
      const alsPath = await findNewestAlsInParentDirs(path.dirname(importedProbePath), 5);
      if (alsPath) {
        return alsPath;
      }
    } catch {
      // Fallback to clip file paths below
    } finally {
      await fs.unlink(probeTempPath).catch(() => undefined);
      if (importedProbePath) {
        await fs.unlink(importedProbePath).catch(() => undefined);
        await fs.unlink(`${importedProbePath}.asd`).catch(() => undefined);
      }
    }
  }

  // Fallback: inspect parent folders of existing clip file paths
  for (const target of targets) {
    const clipPath = target.clip.filePath;
    if (clipPath) {
      const alsPath = await findNewestAlsInParentDirs(path.dirname(clipPath), 4);
      if (alsPath) {
        return alsPath;
      }
    }
  }

  return null;
}

async function loadAlsTrackGains(
  context: ExtensionContext<"1.0.0">,
  targets: ClipTarget[],
): Promise<AlsTrackInfo[]> {
  try {
    const alsPath = await discoverCurrentAlsPath(context, targets);
    if (!alsPath) {
      console.log("fadeizm: no saved .als project file found; proceeding with 0 dB clip gain.");
      return [];
    }

    const rawBytes = await fs.readFile(alsPath);
    const isGzip = rawBytes.length >= 2 && rawBytes[0] === 0x1f && rawBytes[1] === 0x8b;
    const xml = (isGzip ? zlib.gunzipSync(rawBytes) : rawBytes).toString("utf8");
    const tracks = parseAlsAudioTracks(xml);
    console.log(`fadeizm: loaded clip gain data from ${path.basename(alsPath)} (${tracks.length} audio tracks).`);
    return tracks;
  } catch (e) {
    console.error("fadeizm: failed to read .als project file, proceeding with 0 dB clip gain:", e);
    return [];
  }
}

function resolveClipGainFromAls(
  alsTracks: AlsTrackInfo[],
  target: ClipTarget,
): number {
  if (alsTracks.length === 0) return 1.0;

  const findBestClip = (clips: AlsClipInfo[]): AlsClipInfo | undefined => {
    const matches = clips.filter(
      (c) =>
        Math.abs(c.start - target.clip.startTime) <= CLIP_TIME_TOLERANCE &&
        Math.abs(c.end - target.clip.endTime) <= CLIP_TIME_TOLERANCE,
    );
    if (matches.length === 0) return undefined;
    if (matches.length === 1) return matches[0];

    const exact = matches.find((c) => !c.disabled && c.name === target.clip.name);
    if (exact) return exact;

    return matches.find((c) => !c.disabled) ?? matches[0];
  };

  // 1. Match by exact AudioTrack index in song.tracks
  if (target.audioTrackIndex >= 0 && target.audioTrackIndex < alsTracks.length) {
    const matched = findBestClip(alsTracks[target.audioTrackIndex]!.clips);
    if (matched) return matched.sampleVolume;
  }

  // 2. Fallback: match by track name
  const trackName = target.track.name;
  for (const alsTrack of alsTracks) {
    if (alsTrack.userName === trackName || alsTrack.effectiveName === trackName) {
      const matched = findBestClip(alsTrack.clips);
      if (matched) return matched.sampleVolume;
    }
  }

  return 1.0;
}

function readSampleNormalized(
  buf: Buffer,
  pos: number,
  audioFormat: number,
  bitsPerSample: number,
): number {
  if (audioFormat === 1 && bitsPerSample === 16) {
    return buf.readInt16LE(pos) / 32768;
  }
  if (audioFormat === 1 && bitsPerSample === 24) {
    let sample = buf[pos]! | (buf[pos + 1]! << 8) | (buf[pos + 2]! << 16);
    if (sample & 0x800000) sample |= ~0xffffff;
    return sample / 8388608;
  }
  if (audioFormat === 1 && bitsPerSample === 32) {
    return buf.readInt32LE(pos) / 2147483648;
  }
  return buf.readFloatLE(pos);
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

function buildWav(
  audioFormat: number,
  numChannels: number,
  sampleRate: number,
  bitsPerSample: number,
  pcmData: Buffer,
  frameCount: number,
): Buffer {
  const bytesPerSample = bitsPerSample / 8;
  const blockAlign = numChannels * bytesPerSample;
  const byteRate = sampleRate * blockAlign;

  if (audioFormat === 3) {
    // Spec-compliant 32-bit IEEE Float WAV header (18-byte fmt + fact chunk)
    const header = Buffer.alloc(58);
    header.write("RIFF", 0, 4, "ascii");
    header.writeUInt32LE(50 + pcmData.length, 4);
    header.write("WAVE", 8, 4, "ascii");
    header.write("fmt ", 12, 4, "ascii");
    header.writeUInt32LE(18, 16);
    header.writeUInt16LE(3, 20);
    header.writeUInt16LE(numChannels, 22);
    header.writeUInt32LE(sampleRate, 24);
    header.writeUInt32LE(byteRate, 28);
    header.writeUInt16LE(blockAlign, 32);
    header.writeUInt16LE(32, 34);
    header.writeUInt16LE(0, 36);
    header.write("fact", 38, 4, "ascii");
    header.writeUInt32LE(4, 42);
    header.writeUInt32LE(frameCount, 46);
    header.write("data", 50, 4, "ascii");
    header.writeUInt32LE(pcmData.length, 54);
    return Buffer.concat([header, pcmData]);
  }

  const header = Buffer.alloc(44);
  header.write("RIFF", 0, 4, "ascii");
  header.writeUInt32LE(36 + pcmData.length, 4);
  header.write("WAVE", 8, 4, "ascii");
  header.write("fmt ", 12, 4, "ascii");
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(audioFormat, 20);
  header.writeUInt16LE(numChannels, 22);
  header.writeUInt32LE(sampleRate, 24);
  header.writeUInt32LE(byteRate, 28);
  header.writeUInt16LE(blockAlign, 32);
  header.writeUInt16LE(bitsPerSample, 34);
  header.write("data", 36, 4, "ascii");
  header.writeUInt32LE(pcmData.length, 40);

  return Buffer.concat([header, pcmData]);
}

function applyWavGainAndFades(
  buffer: Buffer,
  fadeMs: number,
  clipGain: number,
  expectedDurationSec?: number,
): Buffer {
  if (
    buffer.length < 44 ||
    buffer.toString("ascii", 0, 4) !== "RIFF" ||
    buffer.toString("ascii", 8, 12) !== "WAVE"
  ) {
    throw new Error("fadeizm: unsupported file format (WAV expected).");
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
    } else if (chunkId === "data" && dataOffset === -1) {
      dataOffset = chunkDataStart;
      dataSize = Math.min(chunkSize, buffer.length - chunkDataStart);
    }

    offset = chunkDataStart + chunkSize + (chunkSize % 2);
  }

  if (dataOffset === -1 || sampleRate <= 0 || numChannels <= 0 || blockAlign <= 0) {
    throw new Error("fadeizm: failed to parse WAV headers.");
  }

  const isPcm = audioFormat === 1 && (bitsPerSample === 16 || bitsPerSample === 24 || bitsPerSample === 32);
  const isFloat = audioFormat === 3 && bitsPerSample === 32;

  if (!isPcm && !isFloat) {
    throw new Error(`fadeizm: unsupported WAV format (format=${audioFormat}, bits=${bitsPerSample}).`);
  }

  const inBytesPerSample = bitsPerSample / 8;
  const totalFrames = Math.floor(dataSize / blockAlign);

  let effectiveFrames = totalFrames;
  if (expectedDurationSec !== undefined && expectedDurationSec > 0) {
    const expectedFrames = Math.round(expectedDurationSec * sampleRate);
    const diffFrames = totalFrames - expectedFrames;
    if (expectedFrames > 0 && diffFrames > 0 && diffFrames <= Math.round(sampleRate * 0.1)) {
      effectiveFrames = expectedFrames;
    }
  }

  // Collapse dual-mono (L === R) back to 1-channel mono
  let collapseToMono = false;
  if (numChannels === 2 && effectiveFrames > 0) {
    collapseToMono = true;
    const stride = Math.max(1, Math.floor(effectiveFrames / 2000));
    for (let f = 0; f < effectiveFrames; f += stride) {
      const framePos = dataOffset + f * blockAlign;
      const left = readSampleNormalized(buffer, framePos, audioFormat, bitsPerSample);
      const right = readSampleNormalized(buffer, framePos + inBytesPerSample, audioFormat, bitsPerSample);
      if (Math.abs(left - right) > DUAL_MONO_TOLERANCE) {
        collapseToMono = false;
        break;
      }
    }
  }

  const normalizedGain = Math.abs(clipGain - 1.0) < 1e-5 ? 1.0 : Math.max(0, clipGain);
  const promoteToFloat = normalizedGain > 1.0 && audioFormat === 1;

  const outAudioFormat = promoteToFloat ? 3 : audioFormat;
  const outBitsPerSample = promoteToFloat ? 32 : bitsPerSample;
  const outBytesPerSample = outBitsPerSample / 8;
  const outChannels = collapseToMono ? 1 : numChannels;
  const outBlockAlign = outChannels * outBytesPerSample;
  const pcmOut = Buffer.alloc(effectiveFrames * outBlockAlign);

  const requestedFadeFrames = Math.round((sampleRate * fadeMs) / 1000);
  const fadeFrames = Math.min(requestedFadeFrames, Math.floor(effectiveFrames / 2));

  if (promoteToFloat) {
    // Convert integer PCM to 32-bit float with full headroom above 0 dBFS
    for (let f = 0; f < effectiveFrames; f++) {
      let fadeGain = 1.0;
      if (fadeFrames > 0) {
        if (f < fadeFrames) {
          const t = f / fadeFrames;
          fadeGain = t * t;
        } else if (f >= effectiveFrames - fadeFrames) {
          const t = (effectiveFrames - 1 - f) / fadeFrames;
          fadeGain = t * t;
        }
      }

      const totalGain = normalizedGain * fadeGain;
      const srcFrameOffset = dataOffset + f * blockAlign;
      const dstFrameOffset = f * outBlockAlign;

      for (let ch = 0; ch < outChannels; ch++) {
        const sample = readSampleNormalized(
          buffer,
          srcFrameOffset + ch * inBytesPerSample,
          audioFormat,
          bitsPerSample,
        );
        pcmOut.writeFloatLE(sample * totalGain, dstFrameOffset + ch * outBytesPerSample);
      }
    }
  } else {
    // Keep original sample format
    if (collapseToMono) {
      for (let f = 0; f < effectiveFrames; f++) {
        const srcPos = dataOffset + f * blockAlign;
        const dstPos = f * outBlockAlign;
        buffer.copy(pcmOut, dstPos, srcPos, srcPos + inBytesPerSample);
      }
    } else {
      buffer.copy(pcmOut, 0, dataOffset, dataOffset + effectiveFrames * blockAlign);
    }

    if (normalizedGain !== 1.0) {
      for (let f = 0; f < effectiveFrames; f++) {
        const frameOffset = f * outBlockAlign;
        for (let ch = 0; ch < outChannels; ch++) {
          scaleSampleInPlace(
            pcmOut,
            frameOffset + ch * outBytesPerSample,
            normalizedGain,
            outAudioFormat,
            outBitsPerSample,
          );
        }
      }
    }

    if (fadeFrames > 0) {
      for (let i = 0; i < fadeFrames; i++) {
        const t = i / fadeFrames;
        const gain = t * t;

        const inFrameOffset = i * outBlockAlign;
        const outFrameOffset = (effectiveFrames - 1 - i) * outBlockAlign;

        for (let ch = 0; ch < outChannels; ch++) {
          scaleSampleInPlace(pcmOut, inFrameOffset + ch * outBytesPerSample, gain, outAudioFormat, outBitsPerSample);
          scaleSampleInPlace(pcmOut, outFrameOffset + ch * outBytesPerSample, gain, outAudioFormat, outBitsPerSample);
        }
      }
    }
  }

  return buildWav(
    outAudioFormat,
    outChannels,
    sampleRate,
    outBitsPerSample,
    pcmOut,
    effectiveFrames,
  );
}

async function applyFadesToTargets(
  context: ExtensionContext<"1.0.0">,
  targets: ClipTarget[],
  fadeMs: number,
): Promise<void> {
  if (targets.length === 0) {
    console.log("fadeizm: no active audio clips in selection.");
    return;
  }

  const tempo = context.application.song.tempo;

  await context.ui.withinProgressDialog(
    `fadeizm (${fadeMs} ms)`,
    { progress: 0 },
    async (update, abortSignal) => {
      const processed: ProcessedClip[] = [];
      const tempFilesToClean: string[] = [];

      try {
        await update("Reading clip gain from project...", 5);
        const alsTracks = await loadAlsTrackGains(context, targets);
        if (abortSignal.aborted) return;

        for (let i = 0; i < targets.length; i++) {
          if (abortSignal.aborted) return;

          const target = targets[i]!;
          const { track, clip } = target;
          const progress = 10 + Math.round((i / targets.length) * 75);
          await update(`Processing ${i + 1}/${targets.length}: ${clip.name || "Audio Clip"}`, progress);

          const startTime = clip.startTime;
          const endTime = clip.endTime;
          const duration = clip.duration;
          const name = clip.name;
          const color = clip.color;
          const clipGain = resolveClipGainFromAls(alsTracks, target);

          const renderedPath = await context.resources.renderPreFxAudio(track, startTime, endTime);
          if (abortSignal.aborted) return;

          if (!renderedPath.toLowerCase().endsWith(".wav")) {
            console.error(
              "fadeizm: Record File Type must be set to WAV in Live Settings (Record, Warp & Launch).",
            );
            return;
          }

          const expectedDurationSec = tempo > 0 ? (duration * 60) / tempo : undefined;
          const rawWav = await fs.readFile(renderedPath);
          const fadedWav = applyWavGainAndFades(rawWav, fadeMs, clipGain, expectedDurationSec);

          const tempDir = context.environment.tempDirectory ?? path.dirname(renderedPath);
          const outFileName = `${sanitizeFileName(name)}_fadeizm_${fadeMs}ms_${Date.now()}_${i}.wav`;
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

        await update("Replacing clips on timeline...", 90);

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

        await update("Done", 100);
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

  context.commands.registerCommand("fadeizm.openDialog", (arg: unknown) => {
    const selection = arg as ArrangementSelection;
    const allAudioTracks = context.application.song.tracks.filter(
      (obj): obj is AudioTrack<"1.0.0"> => obj instanceof AudioTrack,
    );
    const trackIndexByHandleId = new Map<bigint, number>();
    allAudioTracks.forEach((t, idx) => trackIndexByHandleId.set(t.handle.id, idx));

    const selectedTracks = selection.selected_lanes
      .map((handle) => context.getObjectFromHandle(handle, DataModelObject))
      .filter((obj): obj is AudioTrack<"1.0.0"> => obj instanceof AudioTrack);

    const targets: ClipTarget[] = [];
    for (const track of selectedTracks) {
      const audioTrackIndex = trackIndexByHandleId.get(track.handle.id) ?? -1;
      for (const clip of track.arrangementClips) {
        if (
          clip instanceof AudioClip &&
          !clip.muted &&
          clip.duration > EPS &&
          clip.endTime > selection.time_selection_start + EPS &&
          clip.startTime < selection.time_selection_end - EPS
        ) {
          targets.push({ track, clip, audioTrackIndex });
        }
      }
    }

    void (async () => {
      let result: string;
      try {
        result = await context.ui.showModalDialog(
          buildDialogUrl(),
          DIALOG_WIDTH,
          DIALOG_HEIGHT,
        );
      } catch {
        return;
      }

      if (!result || result === "cancel") {
        return;
      }

      const fadeMs = Number(result);
      if (!ALLOWED_FADES_MS.has(fadeMs)) {
        return;
      }

      await applyFadesToTargets(context, targets, fadeMs);
    })().catch((e) => console.error("fadeizm error:", e));
  });

  void context.ui
    .registerContextMenuAction(
      "AudioTrack.ArrangementSelection",
      "apply fades",
      "fadeizm.openDialog",
    )
    .catch((e) => console.error("fadeizm menu registration error:", e));
}
