/**
 * IFB Washer Dryer Dial Card - Custom Lovelace Card for Home Assistant
 * Interactive 14-notch rotary program dial matching the IFB WDR Executive Plus fascia.
 */

const DIAL_PROGRAMS = [
  // Right Arc (top-right -> bottom-right)
  { name: "Wash+Dry 2Hr", short: "Wash+Dry 2h", angle: 36, side: "right" },
  { name: "Wash+Dry 4Hr", short: "Wash+Dry 4h", angle: 54, side: "right" },
  { name: "Spin & Dry", short: "Spin & Dry", angle: 72, side: "right" },
  { name: "Refresh", short: "Refresh", angle: 90, side: "right" },
  { name: "PowerSteam®", short: "PowerSteam", angle: 108, side: "right" },
  { name: "CradleWash®", short: "CradleWash", angle: 126, side: "right" },
  { name: "Wool", short: "Wool", angle: 144, side: "right" },
  // Left Arc (bottom-left -> top-left)
  { name: "Bulky", short: "Bulky", angle: 216, side: "left" },
  { name: "Baby Wear", short: "Baby Wear", angle: 234, side: "left" },
  { name: "Anti-Allergen", short: "Anti-Allergen", angle: 252, side: "left" },
  { name: "Synthetic", short: "Synthetic", angle: 270, side: "left" },
  { name: "Cotton", short: "Cotton", angle: 288, side: "left" },
  { name: "Mix/Daily", short: "Mix/Daily", angle: 306, side: "left" },
  { name: "Express 15'", short: "Express 15'", angle: 324, side: "left" },
];

const STATE_ACCENTS = {
  off: { label: "OFF", color: "#64748b", glow: "rgba(100, 116, 139, 0.25)" },
  standby: { label: "READY", color: "#38bdf8", glow: "rgba(56, 189, 248, 0.35)" },
  delay_start: { label: "DELAYED", color: "#a78bfa", glow: "rgba(167, 139, 250, 0.35)" },
  prewash: { label: "PREWASH", color: "#38bdf8", glow: "rgba(56, 189, 248, 0.4)" },
  washing: { label: "WASHING", color: "#0ea5e9", glow: "rgba(14, 165, 233, 0.45)" },
  soak: { label: "SOAK", color: "#22d3ee", glow: "rgba(34, 211, 238, 0.4)" },
  rinsing: { label: "RINSING", color: "#2dd4bf", glow: "rgba(45, 212, 191, 0.45)" },
  spinning: { label: "SPINNING", color: "#818cf8", glow: "rgba(129, 140, 248, 0.45)" },
  drying: { label: "DRYING", color: "#f59e0b", glow: "rgba(245, 158, 11, 0.45)" },
  steam: { label: "STEAM", color: "#38bdf8", glow: "rgba(56, 189, 248, 0.45)" },
  anti_crease: { label: "ANTI-CREASE", color: "#34d399", glow: "rgba(52, 211, 153, 0.4)" },
  paused: { label: "PAUSED", color: "#fbbf24", glow: "rgba(251, 191, 36, 0.4)" },
  complete: { label: "COMPLETE", color: "#34d399", glow: "rgba(52, 211, 153, 0.45)" },
  error: { label: "ERROR", color: "#f87171", glow: "rgba(248, 113, 113, 0.45)" },
};

function shortestAngle(current, targetDeg) {
  const delta = ((((targetDeg - current) % 360) + 540) % 360) - 180;
  return current + delta;
}

function angularDist(a, b) {
  const d = Math.abs(a - b) % 360;
  return d > 180 ? 360 - d : d;
}

class IfbWasherDialCard extends HTMLElement {
  constructor() {
    super();
    this.attachShadow({ mode: "open" });
    this._initialized = false;
    this._knobAngle = 324;
    this._dragging = false;
    this._dragHoverProgram = null;
    this._optimisticProgram = null;
    this._optimisticUntil = 0;
  }

  static getStubConfig() {
    return {
      name: "IFB Washer Dryer",
      program_entity: "select.washer_dryer_program",
      temperature_entity: "select.washer_dryer_temperature",
      spin_entity: "select.washer_dryer_spin_speed",
      dry_entity: "select.washer_dryer_dry_mode",
      state_entity: "sensor.washer_dryer_machine_state",
      active_program_entity: "sensor.washer_dryer_active_program",
      remaining_time_entity: "sensor.washer_dryer_time_remaining",
      progress_entity: "sensor.washer_dryer_progress",
      running_entity: "binary_sensor.washer_dryer_running",
      door_locked_entity: "binary_sensor.washer_dryer_door_locked",
      child_lock_entity: "binary_sensor.washer_dryer_child_lock",
      child_lock_switch_entity: "switch.kitchen_balcony_washer_dryer_child_lock",
      error_entity: "sensor.kitchen_balcony_washer_dryer_error_description",
      start_entity: "button.washer_dryer_start",
      pause_entity: "button.washer_dryer_pause",
      stop_entity: "button.washer_dryer_stop",
    };
  }

  setConfig(config) {
    this._config = Object.assign({}, IfbWasherDialCard.getStubConfig(), config);
    if (this._initialized) {
      this._render();
    }
  }

  set hass(hass) {
    this._hass = hass;
    if (!this._config) return;
    if (!this._initialized) {
      this._initDom();
      this._initialized = true;
    }
    this._render();
  }

  getCardSize() {
    return 8;
  }

  _getState(entityId) {
    return entityId && this._hass ? this._hass.states[entityId] : undefined;
  }

  _callService(domain, service, entityId, extra = {}) {
    if (!this._hass || !entityId) return;
    this._hass.callService(domain, service, {
      entity_id: entityId,
      ...extra,
    });
  }

  _selectProgram(programName) {
    if (!programName) return;
    const isRunning = this._isRunning();
    if (isRunning) return;

    this._optimisticProgram = programName;
    this._optimisticUntil = Date.now() + 3500;
    this._callService("select", "select_option", this._config.program_entity, {
      option: programName,
    });
    this._render();
  }

  _isRunning() {
    const running = this._getState(this._config.running_entity);
    if (running && running.state === "on") return true;
    const machineState = (this._getState(this._config.state_entity)?.state || "").toLowerCase();
    return [
      "prewash",
      "washing",
      "soak",
      "rinsing",
      "spinning",
      "drying",
      "steam",
      "anti_crease",
      "delay_start",
    ].includes(machineState);
  }

  _initDom() {
    const cx = 240;
    const cy = 180;
    const rLed = 116;
    const rLabel = 132;
    const progCir = 2 * Math.PI * 102;

    const style = document.createElement("style");
    style.textContent = `
      :host {
        display: block;
        width: 100%;
        box-sizing: border-box;
        --dial-bg: var(--ha-card-background, var(--card-background-color, #111827));
        --dial-border: rgba(255, 255, 255, 0.08);
        --dial-accent: #38bdf8;
        --dial-glow: rgba(56, 189, 248, 0.35);
      }
      * { box-sizing: border-box; }
      ha-card {
        background: linear-gradient(165deg, rgba(24, 32, 48, 0.98), rgba(13, 18, 29, 0.99));
        border: 1px solid var(--dial-border);
        border-radius: var(--ha-card-border-radius, 18px);
        padding: 16px 16px 18px;
        color: var(--primary-text-color, #f1f5f9);
        box-shadow: var(--ha-card-box-shadow, 0 10px 30px rgba(0,0,0,0.35));
        overflow: hidden;
        user-select: none;
        -webkit-user-select: none;
      }
      .header {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 10px;
        margin-bottom: 6px;
      }
      .title-wrap {
        display: flex;
        align-items: center;
        gap: 8px;
        min-width: 0;
      }
      .title {
        font-size: 16px;
        font-weight: 600;
        letter-spacing: 0.2px;
        white-space: nowrap;
        overflow: hidden;
        text-overflow: ellipsis;
      }
      .badges {
        display: flex;
        align-items: center;
        gap: 6px;
        flex-shrink: 0;
      }
      .status-pill {
        font-size: 11px;
        font-weight: 700;
        letter-spacing: 0.6px;
        padding: 3px 9px;
        border-radius: 999px;
        border: 1px solid currentColor;
        background: rgba(255,255,255,0.04);
      }
      .lock-chip {
        display: inline-flex;
        align-items: center;
        gap: 4px;
        font-size: 11px;
        color: #94a3b8;
        padding: 3px 7px;
        border-radius: 999px;
        background: rgba(255,255,255,0.05);
        border: 1px solid rgba(255,255,255,0.08);
      }
      .lock-chip.active {
        color: #fbbf24;
        border-color: rgba(251, 191, 36, 0.4);
        background: rgba(251, 191, 36, 0.1);
      }
      .dial-wrap {
        width: 100%;
        display: flex;
        justify-content: center;
        margin: 2px 0 10px;
      }
      svg.dial-svg {
        width: 100%;
        max-width: 480px;
        height: auto;
        overflow: visible;
      }
      .prog-hit {
        cursor: pointer;
      }
      .dial-locked .prog-hit,
      .dial-locked .knob-drag-zone {
        cursor: not-allowed;
      }
      .prog-label {
        font-size: 11.5px;
        font-weight: 500;
        fill: #94a3b8;
        transition: fill 0.18s ease, font-weight 0.18s ease;
      }
      .prog-hit:hover .prog-label {
        fill: #e2e8f0;
      }
      .prog-hit.active .prog-label {
        fill: #f8fafc;
        font-weight: 700;
      }
      .prog-dot {
        fill: #334155;
        stroke: #475569;
        stroke-width: 1;
        transition: fill 0.18s ease, r 0.18s ease, filter 0.18s ease;
      }
      .prog-hit:hover .prog-dot {
        fill: #64748b;
      }
      .prog-hit.active .prog-dot {
        fill: var(--dial-accent);
        stroke: #e0f2fe;
        filter: drop-shadow(0 0 5px var(--dial-accent));
      }
      #dial-rotor {
        transition: transform 0.28s cubic-bezier(0.22, 1, 0.36, 1);
      }
      #dial-rotor.dragging {
        transition: none;
      }
      .knob-drag-zone {
        cursor: grab;
        touch-action: none;
      }
      .knob-drag-zone:active {
        cursor: grabbing;
      }
      .center-state {
        font-size: 10px;
        font-weight: 700;
        letter-spacing: 1.1px;
        fill: var(--dial-accent);
      }
      .center-time {
        font-size: 24px;
        font-weight: 700;
        fill: #f8fafc;
        font-variant-numeric: tabular-nums;
      }
      .center-prog {
        font-size: 10.5px;
        font-weight: 600;
        fill: #cbd5e1;
      }
      .center-sub {
        font-size: 9.5px;
        fill: #64748b;
      }
      .error-banner {
        display: none;
        align-items: center;
        gap: 8px;
        margin: 0 0 10px;
        padding: 8px 12px;
        border-radius: 10px;
        background: rgba(239, 68, 68, 0.14);
        border: 1px solid rgba(239, 68, 68, 0.35);
        color: #fca5a5;
        font-size: 12px;
        font-weight: 500;
      }
      .error-banner.visible {
        display: flex;
      }
      .controls-section {
        display: flex;
        flex-direction: column;
        gap: 10px;
        padding-top: 8px;
        border-top: 1px solid rgba(255, 255, 255, 0.07);
      }
      .param-row {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 8px;
        flex-wrap: wrap;
      }
      .param-label {
        font-size: 11px;
        font-weight: 600;
        text-transform: uppercase;
        letter-spacing: 0.6px;
        color: #94a3b8;
        min-width: 78px;
      }
      .pill-group {
        display: flex;
        flex-wrap: wrap;
        gap: 5px;
        flex: 1;
        justify-content: flex-end;
      }
      .pill {
        appearance: none;
        border: 1px solid rgba(255, 255, 255, 0.1);
        background: rgba(255, 255, 255, 0.04);
        color: #cbd5e1;
        font-size: 11.5px;
        font-weight: 500;
        padding: 5px 9px;
        border-radius: 8px;
        cursor: pointer;
        transition: all 0.15s ease;
      }
      .pill:hover:not(:disabled) {
        background: rgba(255, 255, 255, 0.09);
        color: #fff;
      }
      .pill.selected {
        background: rgba(56, 189, 248, 0.18);
        border-color: var(--dial-accent);
        color: #e0f2fe;
        font-weight: 600;
        box-shadow: 0 0 10px rgba(56, 189, 248, 0.2);
      }
      .pill:disabled {
        opacity: 0.45;
        cursor: not-allowed;
      }
      .actions-row {
        display: grid;
        grid-template-columns: 1.3fr 1fr 1fr 0.9fr;
        gap: 8px;
        margin-top: 4px;
      }
      .action-btn {
        appearance: none;
        display: inline-flex;
        align-items: center;
        justify-content: center;
        gap: 6px;
        padding: 9px 10px;
        border-radius: 10px;
        font-size: 12.5px;
        font-weight: 600;
        cursor: pointer;
        border: 1px solid rgba(255, 255, 255, 0.1);
        background: rgba(255, 255, 255, 0.05);
        color: #e2e8f0;
        transition: transform 0.1s ease, background 0.15s ease, border-color 0.15s ease;
      }
      .action-btn:hover:not(:disabled) {
        background: rgba(255, 255, 255, 0.1);
      }
      .action-btn:active:not(:disabled) {
        transform: scale(0.97);
      }
      .action-btn.primary {
        background: linear-gradient(135deg, #0284c7, #0ea5e9);
        border-color: #38bdf8;
        color: #fff;
        box-shadow: 0 4px 14px rgba(14, 165, 233, 0.35);
      }
      .action-btn.primary:hover:not(:disabled) {
        background: linear-gradient(135deg, #0369a1, #0284c7);
      }
      .action-btn.danger {
        border-color: rgba(248, 113, 113, 0.35);
        color: #fca5a5;
      }
      .action-btn.danger:hover:not(:disabled) {
        background: rgba(239, 68, 68, 0.15);
      }
      .action-btn.lock-on {
        border-color: rgba(251, 191, 36, 0.45);
        background: rgba(251, 191, 36, 0.14);
        color: #fde68a;
      }
      @media (max-width: 440px) {
        ha-card { padding: 14px 10px 16px; }
        .actions-row { grid-template-columns: repeat(2, 1fr); }
        .param-label { min-width: 64px; font-size: 10.5px; }
        .pill { font-size: 11px; padding: 4px 7px; }
      }
    `;

    // Build SVG program ring elements
    const programEls = DIAL_PROGRAMS.map((p, idx) => {
      const rad = (p.angle * Math.PI) / 180;
      const dx = Math.sin(rad);
      const dy = -Math.cos(rad);
      const dotX = (cx + rLed * dx).toFixed(1);
      const dotY = (cy + rLed * dy).toFixed(1);
      const lblX = (cx + rLabel * dx).toFixed(1);
      const lblY = (cy + rLabel * dy + 4).toFixed(1);
      const anchor = p.side === "right" ? "start" : "end";
      const hitX = p.side === "right" ? Number(dotX) - 8 : Number(lblX) - 96;
      return `
        <g class="prog-hit" data-idx="${idx}" data-prog="${p.name}">
          <rect x="${hitX}" y="${Number(lblY) - 14}" width="110" height="22" rx="6" fill="transparent" />
          <circle class="prog-dot" cx="${dotX}" cy="${dotY}" r="4.2" />
          <text class="prog-label" x="${lblX}" y="${lblY}" text-anchor="${anchor}">${p.name}</text>
        </g>
      `;
    }).join("");

    // Subtle metallic knurl ticks on the bezel
    const ticks = Array.from({ length: 36 }, (_, i) => {
      const a = (i * 10 * Math.PI) / 180;
      const x1 = (cx + 95 * Math.sin(a)).toFixed(1);
      const y1 = (cy - 95 * Math.cos(a)).toFixed(1);
      const x2 = (cx + 99 * Math.sin(a)).toFixed(1);
      const y2 = (cy - 99 * Math.cos(a)).toFixed(1);
      return `<line x1="${x1}" y1="${y1}" x2="${x2}" y2="${y2}" stroke="rgba(148,163,184,0.22)" stroke-width="1.2" />`;
    }).join("");

    const card = document.createElement("ha-card");
    card.innerHTML = `
      <div class="header">
        <div class="title-wrap">
          <span class="title" id="card-title">IFB Washer Dryer</span>
        </div>
        <div class="badges">
          <span class="lock-chip" id="door-chip" title="Door Lock">🔓 Door</span>
          <span class="status-pill" id="state-pill">READY</span>
        </div>
      </div>

      <div class="error-banner" id="error-banner"></div>

      <div class="dial-wrap">
        <svg class="dial-svg" id="dial-svg" viewBox="0 0 480 360">
          <defs>
            <radialGradient id="bezelGrad" cx="50%" cy="40%" r="60%">
              <stop offset="0%" stop-color="#334155" />
              <stop offset="65%" stop-color="#1e293b" />
              <stop offset="100%" stop-color="#0f172a" />
            </radialGradient>
            <radialGradient id="knobGrad" cx="42%" cy="35%" r="65%">
              <stop offset="0%" stop-color="#475569" />
              <stop offset="50%" stop-color="#1e293b" />
              <stop offset="100%" stop-color="#0b1120" />
            </radialGradient>
            <radialGradient id="oledGrad" cx="50%" cy="35%" r="70%">
              <stop offset="0%" stop-color="#111827" />
              <stop offset="100%" stop-color="#030712" />
            </radialGradient>
          </defs>

          <!-- Outer housing bezel -->
          <circle cx="${cx}" cy="${cy}" r="108" fill="url(#bezelGrad)" stroke="rgba(255,255,255,0.1)" stroke-width="1.5" />
          ${ticks}

          <!-- Progress ring -->
          <circle cx="${cx}" cy="${cy}" r="102" fill="none" stroke="rgba(255,255,255,0.06)" stroke-width="4" />
          <circle id="progress-arc" cx="${cx}" cy="${cy}" r="102" fill="none"
            stroke="var(--dial-accent)" stroke-width="4" stroke-linecap="round"
            stroke-dasharray="${progCir.toFixed(2)}" stroke-dashoffset="${progCir.toFixed(2)}"
            transform="rotate(-90 ${cx} ${cy})" />

          <!-- Mode labels and LED indicators -->
          <g id="programs-ring">${programEls}</g>

          <!-- Rotating physical dial knob -->
          <g class="knob-drag-zone" id="knob-drag">
            <circle cx="${cx}" cy="${cy}" r="88" fill="url(#knobGrad)" stroke="rgba(255,255,255,0.16)" stroke-width="1.5" />
            <g id="dial-rotor" style="transform-origin: ${cx}px ${cy}px;">
              <!-- Pointer notch at 12 o'clock (0 deg) -->
              <rect x="${cx - 2.5}" y="${cy - 85}" width="5" height="17" rx="2.5" fill="var(--dial-accent)" />
              <circle cx="${cx}" cy="${cy - 82}" r="2.2" fill="#e0f2fe" />
            </g>
            <!-- Stationary inner OLED screen -->
            <circle cx="${cx}" cy="${cy}" r="64" fill="url(#oledGrad)" stroke="rgba(255,255,255,0.1)" stroke-width="1.2" />
          </g>

          <!-- Center OLED text -->
          <text class="center-state" id="oled-state" x="${cx}" y="${cy - 22}" text-anchor="middle">READY</text>
          <text class="center-time" id="oled-time" x="${cx}" y="${cy + 6}" text-anchor="middle">--:--</text>
          <text class="center-prog" id="oled-prog" x="${cx}" y="${cy + 25}" text-anchor="middle">Express 15'</text>
          <text class="center-sub" id="oled-sub" x="${cx}" y="${cy + 40}" text-anchor="middle">Drag or tap dial</text>
        </svg>
      </div>

      <div class="controls-section">
        <div class="param-row">
          <span class="param-label">Temp</span>
          <div class="pill-group" id="temp-pills"></div>
        </div>
        <div class="param-row">
          <span class="param-label">Spin</span>
          <div class="pill-group" id="spin-pills"></div>
        </div>
        <div class="param-row">
          <span class="param-label">Dry</span>
          <div class="pill-group" id="dry-pills"></div>
        </div>
        <div class="actions-row">
          <button class="action-btn primary" id="btn-start">▶ Start</button>
          <button class="action-btn" id="btn-pause">⏸ Pause</button>
          <button class="action-btn danger" id="btn-stop">⏹ Stop</button>
          <button class="action-btn" id="btn-lock">🔒 Lock</button>
        </div>
      </div>
    `;

    this.shadowRoot.appendChild(style);
    this.shadowRoot.appendChild(card);

    this._card = card;
    this._svg = card.querySelector("#dial-svg");
    this._rotor = card.querySelector("#dial-rotor");
    this._progCir = progCir;

    // Click handlers for every dial program
    card.querySelectorAll(".prog-hit").forEach((el) => {
      el.addEventListener("click", () => {
        const prog = el.getAttribute("data-prog");
        if (prog) this._selectProgram(prog);
      });
    });

    // Pointer drag rotation on the dial knob
    const dragZone = card.querySelector("#knob-drag");
    const pointerAngle = (ev) => {
      const rect = this._svg.getBoundingClientRect();
      const scaleX = 480 / rect.width;
      const scaleY = 360 / rect.height;
      const px = (ev.clientX - rect.left) * scaleX;
      const py = (ev.clientY - rect.top) * scaleY;
      const deg = ((Math.atan2(px - cx, -(py - cy)) * 180) / Math.PI + 360) % 360;
      return deg;
    };

    const nearestProgram = (deg) => {
      let best = DIAL_PROGRAMS[0];
      let bestDist = 999;
      for (const p of DIAL_PROGRAMS) {
        const d = angularDist(deg, p.angle);
        if (d < bestDist) {
          bestDist = d;
          best = p;
        }
      }
      return best;
    };

    dragZone.addEventListener("pointerdown", (ev) => {
      if (this._isRunning()) return;
      this._dragging = true;
      this._rotor.classList.add("dragging");
      dragZone.setPointerCapture(ev.pointerId);
      const deg = pointerAngle(ev);
      const nearest = nearestProgram(deg);
      this._dragHoverProgram = nearest.name;
      this._knobAngle = shortestAngle(this._knobAngle, deg);
      this._rotor.style.transform = `rotate(${this._knobAngle.toFixed(1)}deg)`;
      this._highlightProgram(nearest.name);
      card.querySelector("#oled-prog").textContent = nearest.short;
    });

    dragZone.addEventListener("pointermove", (ev) => {
      if (!this._dragging) return;
      const deg = pointerAngle(ev);
      const nearest = nearestProgram(deg);
      this._dragHoverProgram = nearest.name;
      this._knobAngle = shortestAngle(this._knobAngle, deg);
      this._rotor.style.transform = `rotate(${this._knobAngle.toFixed(1)}deg)`;
      this._highlightProgram(nearest.name);
      card.querySelector("#oled-prog").textContent = nearest.short;
    });

    const endDrag = () => {
      if (!this._dragging) return;
      this._dragging = false;
      this._rotor.classList.remove("dragging");
      const chosen = this._dragHoverProgram;
      this._dragHoverProgram = null;
      if (chosen) {
        this._selectProgram(chosen);
      } else {
        this._render();
      }
    };
    dragZone.addEventListener("pointerup", endDrag);
    dragZone.addEventListener("pointercancel", endDrag);

    // Transport buttons
    card.querySelector("#btn-start").addEventListener("click", () => {
      this._callService("button", "press", this._config.start_entity);
    });
    card.querySelector("#btn-pause").addEventListener("click", () => {
      this._callService("button", "press", this._config.pause_entity);
    });
    card.querySelector("#btn-stop").addEventListener("click", () => {
      this._callService("button", "press", this._config.stop_entity);
    });
    card.querySelector("#btn-lock").addEventListener("click", () => {
      const sw = this._getState(this._config.child_lock_switch_entity);
      if (sw) {
        this._callService("switch", "toggle", this._config.child_lock_switch_entity);
      }
    });
  }

  _highlightProgram(activeName) {
    this._card.querySelectorAll(".prog-hit").forEach((el) => {
      const name = el.getAttribute("data-prog");
      el.classList.toggle("active", name === activeName);
    });
  }

  _renderPills(containerId, entityObj, entityId, locked) {
    const container = this._card.querySelector(containerId);
    const options = entityObj?.attributes?.options || [];
    const current = entityObj?.state;
    const key = `${options.join("|")}::${current}::${locked}`;
    if (container.dataset.renderKey === key) return;
    container.dataset.renderKey = key;

    container.innerHTML = "";
    for (const opt of options) {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "pill" + (opt === current ? " selected" : "");
      btn.textContent = opt.replace(" RPM", "").replace("Time Dry ", "");
      btn.title = opt;
      btn.disabled = Boolean(locked);
      btn.addEventListener("click", () => {
        if (!locked) {
          this._callService("select", "select_option", entityId, { option: opt });
        }
      });
      container.appendChild(btn);
    }
  }

  _render() {
    if (!this._hass || !this._card) return;
    const cfg = this._config;

    this._card.querySelector("#card-title").textContent = cfg.name || "IFB Washer Dryer";

    const rawState = (this._getState(cfg.state_entity)?.state || "standby").toLowerCase();
    const theme = STATE_ACCENTS[rawState] || STATE_ACCENTS.standby;
    this.style.setProperty("--dial-accent", theme.color);
    this.style.setProperty("--dial-glow", theme.glow);

    const isRunning = this._isRunning();
    this._card.classList.toggle("dial-locked", isRunning);

    const pill = this._card.querySelector("#state-pill");
    pill.textContent = theme.label;
    pill.style.color = theme.color;

    // Door lock chip
    const doorState = this._getState(cfg.door_locked_entity)?.state === "on";
    const doorChip = this._card.querySelector("#door-chip");
    doorChip.textContent = doorState ? "🔒 Door" : "🔓 Door";
    doorChip.classList.toggle("active", doorState);

    // Child lock button
    const childLocked =
      this._getState(cfg.child_lock_entity)?.state === "on" ||
      this._getState(cfg.child_lock_switch_entity)?.state === "on";
    const lockBtn = this._card.querySelector("#btn-lock");
    lockBtn.textContent = childLocked ? "🔒 Locked" : "🔓 Lock";
    lockBtn.classList.toggle("lock-on", childLocked);

    // Error banner
    const errText = this._getState(cfg.error_entity)?.state;
    const errBanner = this._card.querySelector("#error-banner");
    const hasErr = errText && !["none", "no error", "unknown", "unavailable", ""].includes(errText.toLowerCase());
    errBanner.classList.toggle("visible", Boolean(hasErr));
    if (hasErr) {
      errBanner.textContent = `⚠ Appliance Alert: ${errText}`;
    }

    // Active / selected program
    const progSelect = this._getState(cfg.program_entity);
    const activeProgSensor = this._getState(cfg.active_program_entity)?.state;
    if (this._optimisticProgram && Date.now() < this._optimisticUntil) {
      if (progSelect?.state === this._optimisticProgram) {
        this._optimisticProgram = null;
      }
    } else {
      this._optimisticProgram = null;
    }

    const currentProg =
      this._optimisticProgram ||
      (isRunning && activeProgSensor && DIAL_PROGRAMS.some((p) => p.name === activeProgSensor)
        ? activeProgSensor
        : progSelect?.state) ||
      "Express 15'";

    const matched = DIAL_PROGRAMS.find((p) => p.name === currentProg) || DIAL_PROGRAMS[DIAL_PROGRAMS.length - 1];

    if (!this._dragging) {
      this._knobAngle = shortestAngle(this._knobAngle, matched.angle);
      this._rotor.style.transform = `rotate(${this._knobAngle.toFixed(1)}deg)`;
      this._highlightProgram(matched.name);
    }

    // Progress arc & OLED center readout
    const remMin = Number(this._getState(cfg.remaining_time_entity)?.state);
    const pct = Number(this._getState(cfg.progress_entity)?.state);
    const validPct = Number.isFinite(pct) ? Math.max(0, Math.min(100, pct)) : 0;
    const arc = this._card.querySelector("#progress-arc");
    const offset = this._progCir * (1 - validPct / 100);
    arc.setAttribute("stroke-dashoffset", offset.toFixed(2));

    this._card.querySelector("#oled-state").textContent = theme.label;
    const timeEl = this._card.querySelector("#oled-time");
    if (Number.isFinite(remMin) && remMin > 0) {
      const h = Math.floor(remMin / 60);
      const m = Math.round(remMin % 60);
      timeEl.textContent = h > 0 ? `${h}h ${String(m).padStart(2, "0")}m` : `${m} min`;
    } else {
      timeEl.textContent = rawState === "complete" ? "DONE" : "--:--";
    }

    if (!this._dragging) {
      this._card.querySelector("#oled-prog").textContent = matched.short;
    }
    const tempVal = this._getState(cfg.temperature_entity)?.state || "";
    const spinVal = (this._getState(cfg.spin_entity)?.state || "").replace(" RPM", "");
    this._card.querySelector("#oled-sub").textContent =
      isRunning
        ? `${validPct}% • Cycle active`
        : [tempVal, spinVal ? `${spinVal}rpm` : ""].filter(Boolean).join(" • ") || "Drag or tap dial";

    // Parameter pills
    this._renderPills("#temp-pills", this._getState(cfg.temperature_entity), cfg.temperature_entity, isRunning);
    this._renderPills("#spin-pills", this._getState(cfg.spin_entity), cfg.spin_entity, isRunning);
    this._renderPills("#dry-pills", this._getState(cfg.dry_entity), cfg.dry_entity, isRunning);

    // Start vs Resume button label
    const startBtn = this._card.querySelector("#btn-start");
    startBtn.textContent = rawState === "paused" ? "▶ Resume" : "▶ Start";
    startBtn.disabled = isRunning;
    this._card.querySelector("#btn-pause").disabled = !isRunning;
  }
}

customElements.define("ifb-washer-dial-card", IfbWasherDialCard);

window.customCards = window.customCards || [];
window.customCards.push({
  type: "ifb-washer-dial-card",
  name: "IFB Washer Dryer Dial Card",
  description: "Rotary 14-program dial card matching the IFB WDR Executive Plus machine fascia.",
});
