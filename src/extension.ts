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

const EPS = 1e-6;
const DUAL_MONO_TOLERANCE = 1e-4;
const RENDER_TAIL_ROUNDING_SEC = 0.002;
const DIALOG_WIDTH = 380;
const DIALOG_HEIGHT = 430;
const ERROR_DIALOG_WIDTH = 360;
const ERROR_DIALOG_HEIGHT = 200;
const MIN_FADE_MS = 1;
const MAX_FADE_MS = 500;

type ClipWarpMode = AudioClip<"1.0.0">["warpMode"];
type FadeShape = "default" | "s-style";

interface FadeOptions {
  fadeMs: number;
  fadeOutOnly: boolean;
  shape: FadeShape;
}

interface ClipTarget {
  track: AudioTrack<"1.0.0">;
  clip: AudioClip<"1.0.0">;
}

interface StagedClip {
  track: AudioTrack<"1.0.0">;
  clip: AudioClip<"1.0.0">;
  outPath: string;
  startTime: number;
  duration: number;
  name: string;
  color: number;
  isWarped: boolean;
  warpMode: ClipWarpMode;
}

interface ProcessedClip {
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

function clamp(value: number, min: number, max: number): number {
  return value < min ? min : value > max ? max : value;
}

function sanitizeFileName(name: string): string {
  const cleaned = name.replace(/[<>:"/\\|?*\x00-\x1f]/g, "_").trim();
  return cleaned.length > 0 ? cleaned.slice(0, 60) : "clip";
}

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function parseDialogResult(raw: string): FadeOptions | null {
  if (!raw || raw === "cancel") {
    return null;
  }

  try {
    const parsed = JSON.parse(raw) as {
      fadeMs?: unknown;
      fadeOutOnly?: unknown;
      shape?: unknown;
    };
    if (!parsed || typeof parsed !== "object") {
      return null;
    }

    const msNum = Number(parsed.fadeMs);
    if (!Number.isFinite(msNum)) {
      return null;
    }

    const fadeMs = clamp(Math.round(msNum), MIN_FADE_MS, MAX_FADE_MS);
    const fadeOutOnly = Boolean(parsed.fadeOutOnly);
    const shape: FadeShape = parsed.shape === "s-style" ? "s-style" : "default";

    return { fadeMs, fadeOutOnly, shape };
  } catch {
    return null;
  }
}

function buildDialogUrl(clipCount: number): string {
  const hasClips = clipCount > 0;
  const selectionText =
    clipCount === 0
      ? "No active audio clips selected"
      : clipCount === 1
        ? "1 audio clip selected"
        : `${clipCount} audio clips selected`;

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
    padding: 10px 16px 10px 16px;
    display: flex;
    flex-direction: column;
    justify-content: space-between;
    gap: 8px;
  }

  .selection-status {
    text-align: center;
    font-size: 11.5px;
    color: #9bb0be;
    letter-spacing: 0.2px;
  }

  .selection-status.empty {
    color: #e3b256;
  }

  fieldset.group {
    border: 1px solid #7d8991;
    border-radius: 6px;
    padding: 7px 14px 10px 14px;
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
    gap: 6px 16px;
    margin-top: 2px;
  }

  .option,
  .shape-option,
  .direction-option {
    display: flex;
    align-items: center;
    gap: 9px;
    padding: 4px 7px;
    border-radius: 5px;
    cursor: pointer;
    transition: background 0.12s ease;
  }

  .option:hover,
  .shape-option:hover,
  .direction-option:hover {
    background: rgba(255, 255, 255, 0.05);
  }

  .checkbox {
    width: 17px;
    height: 17px;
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
    width: 11px;
    height: 11px;
    opacity: 0;
    stroke: #1b2227;
    stroke-width: 2.8;
    stroke-linecap: round;
    stroke-linejoin: round;
    fill: none;
    transition: opacity 0.1s ease;
  }

  .selected .checkbox {
    background: #59b4d9;
    border-color: #59b4d9;
  }

  .selected .checkbox svg {
    opacity: 1;
  }

  .option-label {
    font-size: 13px;
    color: #e6edf2;
    font-weight: 500;
  }

  .custom-row {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 10px;
    margin-top: 8px;
    padding: 0 7px;
    transition: opacity 0.15s ease;
  }

  .custom-row.dimmed {
    opacity: 0.42;
  }

  .custom-row.dimmed:hover {
    opacity: 0.68;
  }

  .custom-label {
    font-size: 12.5px;
    color: #dce4ea;
    font-weight: 500;
    white-space: nowrap;
  }

  .custom-input {
    width: 96px;
    height: 26px;
    padding: 0 8px;
    border-radius: 4px;
    border: 1.5px solid #8a969e;
    background: #21282e;
    color: #eef3f7;
    font-family: inherit;
    font-size: 12.5px;
    font-weight: 500;
    text-align: center;
    outline: none;
    user-select: text;
    -webkit-user-select: text;
    transition: border-color 0.12s ease, background 0.12s ease;
  }

  .custom-row:not(.dimmed) .custom-input {
    border-color: #59b4d9;
    background: #1d242a;
  }

  .custom-input:focus {
    border-color: #74c5e6;
  }

  .shape-row {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
    margin-top: 8px;
    padding: 0 7px;
  }

  .shape-label {
    font-size: 12.5px;
    color: #dce4ea;
    font-weight: 500;
    white-space: nowrap;
  }

  .shape-options {
    display: flex;
    align-items: center;
    gap: 10px;
  }

  .shape-option .option-label {
    font-size: 12.5px;
  }

  .direction-row {
    display: flex;
    justify-content: center;
    margin-top: 8px;
    padding-top: 7px;
    border-top: 1px solid #48545e;
  }

  .direction-option .option-label {
    font-size: 12.5px;
  }

  .notice-box {
    border: 1.5px solid #e3b256;
    border-radius: 7px;
    background: #363329;
    box-shadow: inset 0 0 0 1px rgba(227, 178, 86, 0.18);
    padding: 9px 13px;
    font-size: 12.3px;
    font-weight: 400;
    line-height: 1.4;
    letter-spacing: 0.15px;
    color: #f2ede2;
    text-align: center;
  }

  .notice-accent {
    color: #e3b256;
    font-weight: 400;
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
    transition: background 0.12s ease, border-color 0.12s ease, opacity 0.12s ease;
  }

  .btn:hover:not(:disabled) {
    background: #37434d;
  }

  .btn:active:not(:disabled) {
    background: #232b31;
  }

  .btn-primary {
    border-color: #59b4d9;
    background: #2f4450;
  }

  .btn-primary:hover:not(:disabled) {
    background: #395564;
    border-color: #74c5e6;
  }

  .btn:disabled {
    opacity: 0.42;
    cursor: default;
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
      <div class="selection-status${hasClips ? "" : " empty"}">${escapeHtml(selectionText)}</div>

      <fieldset class="group">
        <legend>Fade Duration</legend>
        <div class="options-grid" id="presetOptions">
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

        <div class="custom-row dimmed" id="customRow">
          <label class="custom-label" for="customMsInput">Custom ms [1-500]:</label>
          <input
            type="text"
            id="customMsInput"
            class="custom-input"
            inputmode="numeric"
            autocomplete="off"
            spellcheck="false"
            value=""
          />
        </div>

        <div class="shape-row">
          <span class="shape-label">Shape:</span>
          <div class="shape-options" id="shapeOptions">
            <div class="shape-option selected" data-shape="default" role="checkbox" aria-checked="true" tabindex="0">
              <div class="checkbox">
                <svg viewBox="0 0 14 14"><polyline points="2.5 7.5 5.8 10.5 11.5 3.5"></polyline></svg>
              </div>
              <span class="option-label">Default</span>
            </div>
            <div class="shape-option" data-shape="s-style" role="checkbox" aria-checked="false" tabindex="0">
              <div class="checkbox">
                <svg viewBox="0 0 14 14"><polyline points="2.5 7.5 5.8 10.5 11.5 3.5"></polyline></svg>
              </div>
              <span class="option-label">S-Style</span>
            </div>
          </div>
        </div>

        <div class="direction-row">
          <div class="direction-option" id="fadeOutOnlyOption" role="checkbox" aria-checked="false" tabindex="0">
            <div class="checkbox">
              <svg viewBox="0 0 14 14"><polyline points="2.5 7.5 5.8 10.5 11.5 3.5"></polyline></svg>
            </div>
            <span class="option-label">Fade OUT Only</span>
          </div>
        </div>
      </fieldset>

      <div class="notice-box">
        <span class="notice-accent">NOTE:</span> Selected audio clips will be consolidated with fades applied. Clip Gain will reset to 0 dB (restrictions of current SDK).
      </div>

      <div class="actions">
        <button type="button" class="btn btn-primary" id="applyBtn"${hasClips ? "" : " disabled"}>Apply</button>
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
      var hasClips = ${hasClips ? "true" : "false"};
      var selectedPresetMs = 1;
      var lastPresetMs = 1;
      var customMs = null;
      var selectedShape = "default";
      var fadeOutOnly = false;

      var presetEls = Array.prototype.slice.call(document.querySelectorAll("#presetOptions .option"));
      var shapeEls = Array.prototype.slice.call(document.querySelectorAll("#shapeOptions .shape-option"));
      var customRow = document.getElementById("customRow");
      var customInput = document.getElementById("customMsInput");
      var fadeOutOnlyEl = document.getElementById("fadeOutOnlyOption");
      var applyBtn = document.getElementById("applyBtn");

      function getActiveFadeMs() {
        return selectedPresetMs !== null ? selectedPresetMs : customMs;
      }

      function updateApplyState() {
        applyBtn.disabled = !(hasClips && getActiveFadeMs() !== null);
      }

      function renderPresets() {
        presetEls.forEach(function (el) {
          var ms = Number(el.getAttribute("data-ms"));
          var isSelected = selectedPresetMs === ms;
          el.classList.toggle("selected", isSelected);
          el.setAttribute("aria-checked", isSelected ? "true" : "false");
        });
      }

      function selectPreset(ms) {
        selectedPresetMs = Number(ms);
        lastPresetMs = selectedPresetMs;
        renderPresets();
        customRow.classList.add("dimmed");
        if (document.activeElement === customInput) {
          customInput.blur();
        }
        updateApplyState();
      }

      function clearPresets() {
        selectedPresetMs = null;
        renderPresets();
      }

      function sanitizeAndClampCustomInput() {
        var digits = customInput.value.replace(/\D+/g, "");
        if (digits.length === 0) {
          customInput.value = "";
          customMs = null;
          updateApplyState();
          return;
        }

        var parsed = parseInt(digits, 10);
        if (isNaN(parsed) || parsed < 1) {
          parsed = 1;
        } else if (parsed > 500) {
          parsed = 500;
        }

        customInput.value = String(parsed);
        customMs = parsed;
        clearPresets();
        customRow.classList.remove("dimmed");
        updateApplyState();
      }

      function selectShape(shape) {
        selectedShape = shape === "s-style" ? "s-style" : "default";
        shapeEls.forEach(function (el) {
          var isSelected = el.getAttribute("data-shape") === selectedShape;
          el.classList.toggle("selected", isSelected);
          el.setAttribute("aria-checked", isSelected ? "true" : "false");
        });
      }

      function toggleFadeOutOnly() {
        fadeOutOnly = !fadeOutOnly;
        fadeOutOnlyEl.classList.toggle("selected", fadeOutOnly);
        fadeOutOnlyEl.setAttribute("aria-checked", fadeOutOnly ? "true" : "false");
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

      function submitApply() {
        var activeMs = getActiveFadeMs();
        if (!hasClips || activeMs === null) {
          return;
        }
        sendResult(
          JSON.stringify({
            fadeMs: activeMs,
            fadeOutOnly: fadeOutOnly,
            shape: selectedShape
          })
        );
      }

      presetEls.forEach(function (el) {
        el.addEventListener("click", function () {
          selectPreset(el.getAttribute("data-ms"));
        });
        el.addEventListener("keydown", function (e) {
          if (e.key === " " || e.key === "Spacebar") {
            e.preventDefault();
            selectPreset(el.getAttribute("data-ms"));
          }
        });
      });

      customInput.addEventListener("focus", function () {
        customRow.classList.remove("dimmed");
        if (customInput.value.trim().length > 0) {
          sanitizeAndClampCustomInput();
        }
      });

      customInput.addEventListener("keydown", function (e) {
        if (e.ctrlKey || e.metaKey || e.altKey) {
          return;
        }
        var allowedKeys = [
          "Backspace",
          "Delete",
          "Tab",
          "Escape",
          "Enter",
          "ArrowLeft",
          "ArrowRight",
          "Home",
          "End"
        ];
        if (allowedKeys.indexOf(e.key) !== -1) {
          return;
        }
        if (e.key.length === 1 && !/^[0-9]$/.test(e.key)) {
          e.preventDefault();
        }
      });

      customInput.addEventListener("input", function () {
        sanitizeAndClampCustomInput();
      });

      customInput.addEventListener("blur", function () {
        if (customInput.value.trim().length === 0) {
          customInput.value = "";
          customMs = null;
          if (selectedPresetMs === null) {
            selectedPresetMs = lastPresetMs;
            renderPresets();
          }
          customRow.classList.add("dimmed");
        } else if (selectedPresetMs !== null) {
          customRow.classList.add("dimmed");
        }
        updateApplyState();
      });

      shapeEls.forEach(function (el) {
        el.addEventListener("click", function () {
          selectShape(el.getAttribute("data-shape"));
        });
        el.addEventListener("keydown", function (e) {
          if (e.key === " " || e.key === "Spacebar") {
            e.preventDefault();
            selectShape(el.getAttribute("data-shape"));
          }
        });
      });

      fadeOutOnlyEl.addEventListener("click", function () {
        toggleFadeOutOnly();
      });

      fadeOutOnlyEl.addEventListener("keydown", function (e) {
        if (e.key === " " || e.key === "Spacebar") {
          e.preventDefault();
          toggleFadeOutOnly();
        }
      });

      applyBtn.addEventListener("click", submitApply);

      document.getElementById("cancelBtn").addEventListener("click", function () {
        sendResult("cancel");
      });

      document.addEventListener("keydown", function (e) {
        if (e.key === "Escape") {
          e.preventDefault();
          sendResult("cancel");
        } else if (e.key === "Enter") {
          e.preventDefault();
          submitApply();
        }
      });

      updateApplyState();
    })();
  </script>
</body>
</html>`;

  return `data:text/html;charset=utf-8,${encodeURIComponent(html)}`;
}

function buildErrorDialogUrl(message: string): string {
  const html = `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8" />
<title>fadeizm — Error</title>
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
    color: #e37b74;
  }

  .content {
    flex: 1;
    padding: 14px 16px;
    display: flex;
    flex-direction: column;
    justify-content: space-between;
    gap: 12px;
  }

  .error-box {
    border: 1.5px solid #cf6760;
    border-radius: 7px;
    background: #362829;
    padding: 10px 13px;
    font-size: 12.4px;
    line-height: 1.44;
    color: #f4e8e7;
    text-align: center;
    overflow-wrap: anywhere;
  }

  .actions {
    display: flex;
    justify-content: center;
  }

  .btn {
    width: 110px;
    height: 30px;
    border-radius: 5px;
    border: 1px solid #59b4d9;
    background: #2f4450;
    color: #eef3f7;
    font-size: 12.2px;
    font-weight: 600;
    cursor: pointer;
  }

  .btn:hover {
    background: #395564;
    border-color: #74c5e6;
  }
</style>
</head>
<body>
  <div class="app">
    <div class="topbar">
      <div class="topbar-title">fadeizm — Error</div>
    </div>
    <div class="content">
      <div class="error-box">${escapeHtml(message)}</div>
      <div class="actions">
        <button type="button" class="btn" id="okBtn">OK</button>
      </div>
    </div>
  </div>
  <script>
    (function () {
      function closeDialog() {
        var msg = { method: "close_and_send", params: ["ok"] };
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

      document.getElementById("okBtn").addEventListener("click", closeDialog);
      document.addEventListener("keydown", function (e) {
        if (e.key === "Escape" || e.key === "Enter") {
          e.preventDefault();
          closeDialog();
        }
      });
    })();
  </script>
</body>
</html>`;

  return `data:text/html;charset=utf-8,${encodeURIComponent(html)}`;
}

async function showErrorDialog(
  context: ExtensionContext<"1.0.0">,
  message: string,
): Promise<void> {
  try {
    await context.ui.showModalDialog(
      buildErrorDialogUrl(message),
      ERROR_DIALOG_WIDTH,
      ERROR_DIALOG_HEIGHT,
    );
  } catch {
    // Ignore if dialog was dismissed or closed by host
  }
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

function applyWavFades(
  buffer: Buffer,
  options: FadeOptions,
  expectedDurationSec?: number,
): Buffer {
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
    throw new Error("Failed to parse WAV headers.");
  }

  const isPcm = audioFormat === 1 && (bitsPerSample === 16 || bitsPerSample === 24 || bitsPerSample === 32);
  const isFloat = audioFormat === 3 && bitsPerSample === 32;

  if (!isPcm && !isFloat) {
    throw new Error(`Unsupported WAV format (format=${audioFormat}, bits=${bitsPerSample}).`);
  }

  const bytesPerSample = bitsPerSample / 8;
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

  // Full-frame dual-mono scan so stereo tails or short transients are never collapsed to mono
  let collapseToMono = false;
  if (numChannels === 2 && effectiveFrames > 0) {
    collapseToMono = true;
    for (let f = 0; f < effectiveFrames; f++) {
      const framePos = dataOffset + f * blockAlign;
      const left = readSampleNormalized(buffer, framePos, audioFormat, bitsPerSample);
      const right = readSampleNormalized(buffer, framePos + bytesPerSample, audioFormat, bitsPerSample);
      if (Math.abs(left - right) > DUAL_MONO_TOLERANCE) {
        collapseToMono = false;
        break;
      }
    }
  }

  const outChannels = collapseToMono ? 1 : numChannels;
  const outBlockAlign = outChannels * bytesPerSample;
  const pcmOut = Buffer.alloc(effectiveFrames * outBlockAlign);

  if (collapseToMono) {
    for (let f = 0; f < effectiveFrames; f++) {
      const srcPos = dataOffset + f * blockAlign;
      const dstPos = f * outBlockAlign;
      buffer.copy(pcmOut, dstPos, srcPos, srcPos + bytesPerSample);
    }
  } else {
    buffer.copy(pcmOut, 0, dataOffset, dataOffset + effectiveFrames * blockAlign);
  }

  const requestedFadeFrames = Math.round((sampleRate * options.fadeMs) / 1000);
  const maxFadeFrames = options.fadeOutOnly ? effectiveFrames : Math.floor(effectiveFrames / 2);
  const fadeFrames = Math.min(requestedFadeFrames, maxFadeFrames);

  if (fadeFrames > 0) {
    for (let i = 0; i < fadeFrames; i++) {
      const t = i / fadeFrames;
      const gain =
        options.shape === "s-style"
          ? 0.5 * (1 - Math.cos(Math.PI * t))
          : t * t;

      const inFrameOffset = i * outBlockAlign;
      const outFrameOffset = (effectiveFrames - 1 - i) * outBlockAlign;

      for (let ch = 0; ch < outChannels; ch++) {
        if (!options.fadeOutOnly) {
          scaleSampleInPlace(
            pcmOut,
            inFrameOffset + ch * bytesPerSample,
            gain,
            audioFormat,
            bitsPerSample,
          );
        }
        scaleSampleInPlace(
          pcmOut,
          outFrameOffset + ch * bytesPerSample,
          gain,
          audioFormat,
          bitsPerSample,
        );
      }
    }
  }

  return buildWav(audioFormat, outChannels, sampleRate, bitsPerSample, pcmOut, effectiveFrames);
}

async function applyFadesToTargets(
  context: ExtensionContext<"1.0.0">,
  targets: ClipTarget[],
  options: FadeOptions,
): Promise<void> {
  if (targets.length === 0) {
    console.log("fadeizm: no active audio clips in selection.");
    return;
  }

  const tempo = context.application.song.tempo;
  const modeLabel = options.fadeOutOnly ? "Out Only" : "In+Out";
  const shapeLabel = options.shape === "s-style" ? "S-Style" : "Default";
  let fatalError: string | null = null;

  await context.ui.withinProgressDialog(
    `fadeizm (${options.fadeMs} ms, ${modeLabel}, ${shapeLabel})`,
    { progress: 0 },
    async (update, abortSignal) => {
      const staged: StagedClip[] = [];
      const processed: ProcessedClip[] = [];
      const tempFilesToClean: string[] = [];
      const importedFilesToClean: string[] = [];
      let committed = false;

      try {
        // Stage 1: Render and apply fades to temporary WAV files (nothing imported into project yet)
        for (let i = 0; i < targets.length; i++) {
          if (abortSignal.aborted) return;

          const { track, clip } = targets[i]!;
          const progress = Math.round((i / targets.length) * 65);
          await update(`Processing ${i + 1}/${targets.length}: ${clip.name || "Audio Clip"}`, progress);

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
            console.error(`fadeizm: ${fatalError}`);
            return;
          }

          const expectedDurationSec = tempo > 0 ? (duration * 60) / tempo : undefined;
          const rawWav = await fs.readFile(renderedPath);
          const fadedWav = applyWavFades(rawWav, options, expectedDurationSec);

          const tempDir = context.environment.tempDirectory ?? path.dirname(renderedPath);
          const modeTag = options.fadeOutOnly ? "out" : "inout";
          const shapeTag = options.shape === "s-style" ? "s" : "def";
          const outFileName = `${sanitizeFileName(name)}_fadeizm_${options.fadeMs}ms_${modeTag}_${shapeTag}_${Date.now()}_${i}.wav`;
          const outPath = path.join(tempDir, outFileName);

          await fs.writeFile(outPath, fadedWav);
          tempFilesToClean.push(outPath);

          staged.push({
            track,
            clip,
            outPath,
            startTime,
            duration,
            name,
            color,
            isWarped,
            warpMode,
          });
        }

        if (abortSignal.aborted || staged.length === 0) return;

        // Stage 2: Import into project only after all renders succeeded without cancellation
        for (let i = 0; i < staged.length; i++) {
          if (abortSignal.aborted) return;

          const item = staged[i]!;
          const progress = 65 + Math.round((i / staged.length) * 20);
          await update(`Importing ${i + 1}/${staged.length}: ${item.name || "Audio Clip"}`, progress);

          const importedPath = await context.resources.importIntoProject(item.outPath);
          importedFilesToClean.push(importedPath);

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

        await update("Replacing clips on timeline...", 90);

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

        await update("Done", 100);
      } catch (e) {
        fatalError = e instanceof Error ? e.message : String(e);
        console.error("fadeizm error:", e);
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

    void (async () => {
      let result: string;
      try {
        result = await context.ui.showModalDialog(
          buildDialogUrl(targets.length),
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

      await applyFadesToTargets(context, targets, options);
    })().catch((e) => {
      console.error("fadeizm error:", e);
      const msg = e instanceof Error ? e.message : String(e);
      void showErrorDialog(context, msg);
    });
  });

  void context.ui
    .registerContextMenuAction(
      "AudioTrack.ArrangementSelection",
      "apply fades",
      "fadeizm.openDialog",
    )
    .catch((e) => console.error("fadeizm menu registration error:", e));
}
