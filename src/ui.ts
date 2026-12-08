import type { ExtensionContext } from "@ableton-extensions/sdk";
import {
  ERROR_DIALOG_HEIGHT,
  ERROR_DIALOG_WIDTH,
  MAX_FADE_MS,
  MIN_FADE_MS,
  type FadeOptions,
  type FadeShape,
} from "./types";
import { clamp } from "./wav";

const PRESET_MS = new Set([1, 3, 10, 20]);

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

export function parseDialogResult(raw: string): FadeOptions | null {
  if (!raw || raw === "cancel") {
    return null;
  }

  try {
    const parsed = JSON.parse(raw) as {
      fadeMs?: unknown;
      fadeInOnly?: unknown;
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
    const fadeInOnly = Boolean(parsed.fadeInOnly);
    const fadeOutOnly = Boolean(parsed.fadeOutOnly);
    const shape: FadeShape = parsed.shape === "s-style" ? "s-style" : "default";

    return { fadeMs, fadeInOnly, fadeOutOnly, shape };
  } catch {
    return null;
  }
}

export function buildDialogUrl(
  clipCount: number,
  initialOptions?: FadeOptions | null,
): string {
  const hasClips = clipCount > 0;
  const selectionText =
    clipCount === 0
      ? "No active audio clips selected"
      : clipCount === 1
        ? "1 audio clip selected"
        : `${clipCount} audio clips selected`;

  const initialFadeMs = initialOptions
    ? clamp(Math.round(initialOptions.fadeMs), MIN_FADE_MS, MAX_FADE_MS)
    : 1;
  const isPreset = PRESET_MS.has(initialFadeMs);
  const initialPresetMsLiteral = isPreset ? String(initialFadeMs) : "null";
  const initialCustomMsLiteral = isPreset ? "null" : String(initialFadeMs);
  const initialCustomValue = isPreset ? "" : String(initialFadeMs);
  const initialShape: FadeShape = initialOptions?.shape === "s-style" ? "s-style" : "default";
  const initialFadeInOnly = Boolean(initialOptions?.fadeInOnly);
  const initialFadeOutOnly = Boolean(initialOptions?.fadeOutOnly);

  const html = `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8" />
<title>Fadeizm</title>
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
    gap: 18px;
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
      <div class="topbar-title">Fadeizm</div>
    </div>
    <div class="content">
      <div class="selection-status${hasClips ? "" : " empty"}">${escapeHtml(selectionText)}</div>

      <fieldset class="group">
        <legend>Fade Duration</legend>
        <div class="options-grid" id="presetOptions">
          <div class="option${initialFadeMs === 1 ? " selected" : ""}" data-ms="1" role="checkbox" aria-checked="${initialFadeMs === 1 ? "true" : "false"}" tabindex="0">
            <div class="checkbox">
              <svg viewBox="0 0 14 14"><polyline points="2.5 7.5 5.8 10.5 11.5 3.5"></polyline></svg>
            </div>
            <span class="option-label">1 ms</span>
          </div>
          <div class="option${initialFadeMs === 3 ? " selected" : ""}" data-ms="3" role="checkbox" aria-checked="${initialFadeMs === 3 ? "true" : "false"}" tabindex="0">
            <div class="checkbox">
              <svg viewBox="0 0 14 14"><polyline points="2.5 7.5 5.8 10.5 11.5 3.5"></polyline></svg>
            </div>
            <span class="option-label">3 ms</span>
          </div>
          <div class="option${initialFadeMs === 10 ? " selected" : ""}" data-ms="10" role="checkbox" aria-checked="${initialFadeMs === 10 ? "true" : "false"}" tabindex="0">
            <div class="checkbox">
              <svg viewBox="0 0 14 14"><polyline points="2.5 7.5 5.8 10.5 11.5 3.5"></polyline></svg>
            </div>
            <span class="option-label">10 ms</span>
          </div>
          <div class="option${initialFadeMs === 20 ? " selected" : ""}" data-ms="20" role="checkbox" aria-checked="${initialFadeMs === 20 ? "true" : "false"}" tabindex="0">
            <div class="checkbox">
              <svg viewBox="0 0 14 14"><polyline points="2.5 7.5 5.8 10.5 11.5 3.5"></polyline></svg>
            </div>
            <span class="option-label">20 ms</span>
          </div>
        </div>

        <div class="custom-row${isPreset ? " dimmed" : ""}" id="customRow">
          <label class="custom-label" for="customMsInput">Custom ms [1-500]:</label>
          <input
            type="text"
            id="customMsInput"
            class="custom-input"
            inputmode="numeric"
            autocomplete="off"
            spellcheck="false"
            value="${escapeHtml(initialCustomValue)}"
          />
        </div>

        <div class="shape-row">
          <span class="shape-label">Shape:</span>
          <div class="shape-options" id="shapeOptions">
            <div class="shape-option${initialShape === "default" ? " selected" : ""}" data-shape="default" role="checkbox" aria-checked="${initialShape === "default" ? "true" : "false"}" tabindex="0">
              <div class="checkbox">
                <svg viewBox="0 0 14 14"><polyline points="2.5 7.5 5.8 10.5 11.5 3.5"></polyline></svg>
              </div>
              <span class="option-label">Default</span>
            </div>
            <div class="shape-option${initialShape === "s-style" ? " selected" : ""}" data-shape="s-style" role="checkbox" aria-checked="${initialShape === "s-style" ? "true" : "false"}" tabindex="0">
              <div class="checkbox">
                <svg viewBox="0 0 14 14"><polyline points="2.5 7.5 5.8 10.5 11.5 3.5"></polyline></svg>
              </div>
              <span class="option-label">S-Style</span>
            </div>
          </div>
        </div>

        <div class="direction-row">
          <div class="direction-option${initialFadeInOnly ? " selected" : ""}" id="fadeInOnlyOption" role="checkbox" aria-checked="${initialFadeInOnly ? "true" : "false"}" tabindex="0">
            <div class="checkbox">
              <svg viewBox="0 0 14 14"><polyline points="2.5 7.5 5.8 10.5 11.5 3.5"></polyline></svg>
            </div>
            <span class="option-label">Fade IN Only</span>
          </div>
          <div class="direction-option${initialFadeOutOnly ? " selected" : ""}" id="fadeOutOnlyOption" role="checkbox" aria-checked="${initialFadeOutOnly ? "true" : "false"}" tabindex="0">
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
      var selectedPresetMs = ${initialPresetMsLiteral};
      var lastPresetMs = ${isPreset ? String(initialFadeMs) : "1"};
      var customMs = ${initialCustomMsLiteral};
      var selectedShape = ${JSON.stringify(initialShape)};
      var fadeInOnly = ${initialFadeInOnly ? "true" : "false"};
      var fadeOutOnly = ${initialFadeOutOnly ? "true" : "false"};
      var submitted = false;

      var presetEls = Array.prototype.slice.call(document.querySelectorAll("#presetOptions .option"));
      var shapeEls = Array.prototype.slice.call(document.querySelectorAll("#shapeOptions .shape-option"));
      var customRow = document.getElementById("customRow");
      var customInput = document.getElementById("customMsInput");
      var fadeInOnlyEl = document.getElementById("fadeInOnlyOption");
      var fadeOutOnlyEl = document.getElementById("fadeOutOnlyOption");
      var applyBtn = document.getElementById("applyBtn");

      function getActiveFadeMs() {
        return selectedPresetMs !== null ? selectedPresetMs : customMs;
      }

      function updateApplyState() {
        applyBtn.disabled = submitted || !(hasClips && getActiveFadeMs() !== null);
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
        var digits = customInput.value.replace(/\\D+/g, "");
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

      function toggleFadeInOnly() {
        fadeInOnly = !fadeInOnly;
        fadeInOnlyEl.classList.toggle("selected", fadeInOnly);
        fadeInOnlyEl.setAttribute("aria-checked", fadeInOnly ? "true" : "false");
      }

      function toggleFadeOutOnly() {
        fadeOutOnly = !fadeOutOnly;
        fadeOutOnlyEl.classList.toggle("selected", fadeOutOnly);
        fadeOutOnlyEl.setAttribute("aria-checked", fadeOutOnly ? "true" : "false");
      }

      function sendResult(resultString) {
        if (submitted) return;
        submitted = true;
        applyBtn.disabled = true;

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
        if (submitted) return;
        var activeMs = getActiveFadeMs();
        if (!hasClips || activeMs === null) {
          return;
        }
        sendResult(
          JSON.stringify({
            fadeMs: activeMs,
            fadeInOnly: fadeInOnly,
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

      fadeInOnlyEl.addEventListener("click", function () {
        toggleFadeInOnly();
      });

      fadeInOnlyEl.addEventListener("keydown", function (e) {
        if (e.key === " " || e.key === "Spacebar") {
          e.preventDefault();
          toggleFadeInOnly();
        }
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
<title>Fadeizm — Error</title>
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
      <div class="topbar-title">Fadeizm — Error</div>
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
      var closed = false;
      function closeDialog() {
        if (closed) return;
        closed = true;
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

export async function showErrorDialog(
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
