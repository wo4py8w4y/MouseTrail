(() => {
  'use strict';

  const webBoot = window.__MOUSETRAIL_WEB__ || {};
  const rawRelayBase = typeof webBoot.relayBase === 'string' ? webBoot.relayBase.replace(/\/+$/, '') : '';
  const urlParams = new URLSearchParams(window.location.search);
  if (urlParams.get('embed') === '1') {
    document.documentElement.dataset.embed = '1';
  }
  const memStore = new Map();
  function safeGet(key) {
    try { return window.localStorage.getItem(key); } catch { return memStore.get(key) ?? null; }
  }
  function safeSet(key, val) {
    try { window.localStorage.setItem(key, val); } catch { memStore.set(key, String(val)); }
  }
  function apiUrl(p) {
    return rawRelayBase ? rawRelayBase + p : p;
  }
  function displayOrigin() {
    if (rawRelayBase) return rawRelayBase;
    return /^https?:/.test(window.location.origin) ? window.location.origin : '';
  }
  const SVG_NS = 'http://www.w3.org/2000/svg';
  const $ = (id) => document.getElementById(id);

  const fmtInt = (v) => Math.round(Number.isFinite(v) ? v : 0).toLocaleString();
  const fmtDuration = (v) => {
    const s = Math.max(0, Math.floor(Number.isFinite(v) ? v : 0));
    return [Math.floor(s / 3600), Math.floor(s / 60) % 60, s % 60]
      .map((n) => String(n).padStart(2, '0'))
      .join(':');
  };
  const clamp = (v, min, max) => Math.min(max, Math.max(min, Number.isFinite(v) ? v : min));

  /* ── Theme management ─────────────────────────────────────── */
  const VALID_THEMES = new Set(['cyberpunk', 'amber', 'cyan', 'violet', 'midnight']);
  const THEME_STORAGE_KEY = 'mousetrail-hud-theme';
  const THEME_META_COLOR = {
    cyberpunk: '#050a12',
    amber: '#0c0804',
    cyan: '#040d14',
    violet: '#0c0818',
    midnight: '#0c121a',
  };
  const themeSelect = $('theme');
  let lastSnapshot = null;

  const paramTheme = urlParams.get('theme');
  const savedTheme = safeGet(THEME_STORAGE_KEY);
  if (paramTheme && VALID_THEMES.has(paramTheme)) themeSelect.value = paramTheme;
  else if (savedTheme && VALID_THEMES.has(savedTheme)) themeSelect.value = savedTheme;
  else themeSelect.value = 'cyberpunk';

  function applyTheme(persist) {
    const theme = VALID_THEMES.has(themeSelect.value) ? themeSelect.value : 'cyberpunk';
    document.documentElement.dataset.theme = theme;
    const metaTheme = document.querySelector('meta[name="theme-color"]');
    if (metaTheme) metaTheme.setAttribute('content', THEME_META_COLOR[theme] || '#050a12');
    if (persist) safeSet(THEME_STORAGE_KEY, theme);
    if (lastSnapshot) renderTelemetry(lastSnapshot, true);
  }
  applyTheme(false);
  themeSelect.addEventListener('change', () => applyTheme(true));

  function cssVar(name, fallback) {
    const v = getComputedStyle(document.documentElement).getPropertyValue(name).trim();
    return v || fallback;
  }

  function palette() {
    return {
      accent: cssVar('--accent', '#22f3ff'),
      accent2: cssVar('--accent-2', '#ff3385'),
      accent3: cssVar('--accent-3', '#ffb830'),
      accent4: cssVar('--accent-4', '#9d6bff'),
      ok: cssVar('--accent-ok', '#1df2a4'),
      danger: cssVar('--accent-danger', '#ff4769'),
      text: cssVar('--text', '#e8f5ff'),
      muted: cssVar('--muted', '#8cb0cc'),
      border: cssVar('--border', '#1b445c'),
      plot: cssVar('--plot', '#060e18'),
      bgVoid: cssVar('--bg-void', '#050a12'),
    };
  }

  /* ── Live HUD Clock ───────────────────────────────────────── */
  function updateClock() {
    const el = $('hud-clock');
    if (!el) return;
    const d = new Date();
    const pad = (n) => String(n).padStart(2, '0');
    el.textContent = `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
  }
  updateClock();
  setInterval(updateClock, 1000);

  /* ── SVG & Math helpers ───────────────────────────────────── */
  function svgEl(type, attrs = {}, text) {
    const node = document.createElementNS(SVG_NS, type);
    for (const [k, v] of Object.entries(attrs)) {
      if (v !== undefined && v !== null) node.setAttribute(k, String(v));
    }
    if (text !== undefined) node.textContent = text;
    return node;
  }

  function niceCeiling(value, minVal = 100) {
    const v = Math.max(minVal, Number.isFinite(value) ? value : minVal);
    const exp = Math.pow(10, Math.floor(Math.log10(v)));
    const frac = v / exp;
    const step = frac <= 1 ? 1 : frac <= 1.5 ? 1.5 : frac <= 2 ? 2 : frac <= 3 ? 3 : frac <= 5 ? 5 : 10;
    return step * exp;
  }

  function polarToCartesian(cx, cy, r, deg) {
    const rad = (deg * Math.PI) / 180;
    return { x: cx + r * Math.cos(rad), y: cy + r * Math.sin(rad) };
  }

  function arcPath(cx, cy, r, startDeg, endDeg) {
    const clampedEnd = Math.abs(endDeg - startDeg) >= 359.9 ? startDeg + 359.9 : endDeg;
    const s = polarToCartesian(cx, cy, r, startDeg);
    const e = polarToCartesian(cx, cy, r, clampedEnd);
    const largeArc = Math.abs(clampedEnd - startDeg) > 180 ? 1 : 0;
    const sweep = clampedEnd >= startDeg ? 1 : 0;
    return `M ${s.x.toFixed(2)} ${s.y.toFixed(2)} A ${r} ${r} 0 ${largeArc} ${sweep} ${e.x.toFixed(2)} ${e.y.toFixed(2)}`;
  }

  function catmullRomPath(pts, minY = -Infinity, maxY = Infinity) {
    if (!pts.length) return '';
    if (pts.length === 1) return `M ${pts[0].x.toFixed(2)} ${pts[0].y.toFixed(2)}`;
    if (pts.length === 2) {
      return `M ${pts[0].x.toFixed(2)} ${pts[0].y.toFixed(2)} L ${pts[1].x.toFixed(2)} ${pts[1].y.toFixed(2)}`;
    }
    const tension = 0.22;
    let d = `M ${pts[0].x.toFixed(2)} ${pts[0].y.toFixed(2)}`;
    for (let i = 0; i < pts.length - 1; i++) {
      const p0 = pts[i - 1] || pts[i];
      const p1 = pts[i];
      const p2 = pts[i + 1];
      const p3 = pts[i + 2] || p2;
      const cp1x = p1.x + (p2.x - p0.x) * tension;
      const cp1y = clamp(p1.y + (p2.y - p0.y) * tension, minY, maxY);
      const cp2x = p2.x - (p3.x - p1.x) * tension;
      const cp2y = clamp(p2.y - (p3.y - p1.y) * tension, minY, maxY);
      d += ` C ${cp1x.toFixed(2)} ${cp1y.toFixed(2)}, ${cp2x.toFixed(2)} ${cp2y.toFixed(2)}, ${p2.x.toFixed(2)} ${p2.y.toFixed(2)}`;
    }
    return d;
  }

  /* ── Shared SVG initialization state ──────────────────────── */
  const gaugeRefs = {};
  let trailRefs = null;
  let diagCells = null;
  let streamCells = null;
  let powerCells = null;
  let reactorRefs = null;
  let lastHistorySig = '';
  let initialized = false;
  let busy = false;
  let connected = true;
  let activeMode = 'browser';
  let hasStreamData = false;

  /* ── 1. Tri-Gauge Cluster ─────────────────────────────────── */
  function buildMasterGauge() {
    const svg = $('master-gauge');
    if (!svg) return null;
    svg.replaceChildren();
    const cx = 170;
    const cy = 142;
    const startDeg = 135;
    const sweepDeg = 270;

    const defs = svgEl('defs');
    const glowFilter = svgEl('filter', { id: 'mg-glow', x: '-30%', y: '-30%', width: '160%', height: '160%' });
    glowFilter.append(svgEl('feGaussianBlur', { stdDeviation: '3.2', result: 'blur' }));
    const merge = svgEl('feMerge');
    merge.append(svgEl('feMergeNode', { in: 'blur' }), svgEl('feMergeNode', { in: 'SourceGraphic' }));
    glowFilter.append(merge);
    defs.append(glowFilter);

    const arcGrad = svgEl('linearGradient', { id: 'mg-arc-grad', x1: '0%', y1: '100%', x2: '100%', y2: '0%' });
    arcGrad.append(
      svgEl('stop', { offset: '0%', 'stop-color': 'var(--accent)' }),
      svgEl('stop', { offset: '55%', 'stop-color': 'var(--accent-ok)' }),
      svgEl('stop', { offset: '82%', 'stop-color': 'var(--accent-3)' }),
      svgEl('stop', { offset: '100%', 'stop-color': 'var(--accent-2)' })
    );
    defs.append(arcGrad);
    svg.append(defs);

    // Outer technical rings
    svg.append(svgEl('circle', { cx, cy, r: 129, fill: 'none', stroke: 'var(--border)', 'stroke-width': 1, 'stroke-dasharray': '4 5', opacity: 0.7 }));
    svg.append(svgEl('circle', { cx, cy, r: 108, fill: 'color-mix(in oklab, var(--bg-void) 86%, transparent)', stroke: 'var(--border)', 'stroke-width': 1.2 }));
    svg.append(svgEl('circle', { cx, cy, r: 78, fill: 'color-mix(in oklab, var(--panel) 60%, var(--bg-void))', stroke: 'var(--border-glow)', 'stroke-width': 0.9, opacity: 0.45 }));

    // Outer curved LED wing segments (14 left = Active %, 14 right = Peak ratio)
    const wingCount = 14;
    const leftSegs = [];
    const rightSegs = [];
    for (let i = 0; i < wingCount; i++) {
      const ratio = i / (wingCount - 1);
      const angL = 136 + ratio * 88;
      const p1L = polarToCartesian(cx, cy, 113, angL);
      const p2L = polarToCartesian(cx, cy, 125, angL);
      const segL = svgEl('line', { x1: p1L.x, y1: p1L.y, x2: p2L.x, y2: p2L.y, 'stroke-width': 4.2, 'stroke-linecap': 'butt', opacity: 0.2 });
      leftSegs.push(segL);
      svg.append(segL);

      const angR = 44 - ratio * 88;
      const p1R = polarToCartesian(cx, cy, 113, angR);
      const p2R = polarToCartesian(cx, cy, 125, angR);
      const segR = svgEl('line', { x1: p1R.x, y1: p1R.y, x2: p2R.x, y2: p2R.y, 'stroke-width': 4.2, 'stroke-linecap': 'butt', opacity: 0.2 });
      rightSegs.push(segR);
      svg.append(segR);
    }

    // Track & Active arc
    svg.append(svgEl('path', {
      d: arcPath(cx, cy, 94, startDeg, startDeg + sweepDeg),
      fill: 'none', stroke: 'color-mix(in oklab, var(--border) 60%, var(--bg-void))',
      'stroke-width': 9, 'stroke-linecap': 'butt',
    }));

    const activeArc = svgEl('path', {
      d: arcPath(cx, cy, 94, startDeg, startDeg + 0.1),
      fill: 'none', stroke: 'url(#mg-arc-grad)', 'stroke-width': 9,
      'stroke-linecap': 'butt', filter: 'url(#mg-glow)',
    });
    svg.append(activeArc);

    // Tick marks & dynamic labels cleanly positioned in empty ring band (r=63)
    const tickLabels = [];
    for (let i = 0; i <= 20; i++) {
      const major = i % 4 === 0;
      const deg = startDeg + (i / 20) * sweepDeg;
      const inner = polarToCartesian(cx, cy, major ? 80 : 85, deg);
      const outer = polarToCartesian(cx, cy, 99, deg);
      svg.append(svgEl('line', {
        x1: inner.x, y1: inner.y, x2: outer.x, y2: outer.y,
        stroke: major ? 'var(--text)' : 'var(--muted)',
        'stroke-width': major ? 1.8 : 0.9, opacity: major ? 0.9 : 0.55,
      }));
      if (major) {
        const lp = polarToCartesian(cx, cy, 63, deg);
        const lbl = svgEl('text', {
          x: lp.x, y: lp.y + 3, fill: 'var(--muted)',
          'font-size': 9, 'font-family': 'var(--font-mono)', 'text-anchor': 'middle',
        }, '0');
        tickLabels.push(lbl);
        svg.append(lbl);
      }
    }

    // Peak marker dot
    const peakDot = svgEl('circle', {
      cx, cy: cy - 94, r: 4, fill: 'var(--accent-2)',
      stroke: 'var(--bg-void)', 'stroke-width': 1.2, opacity: 0,
    });
    svg.append(peakDot);

    // Needle group rotated around center
    const needleGroup = svgEl('g', {
      class: 'gauge-needle',
      style: `transform-origin:${cx}px ${cy}px;transform:rotate(${startDeg - 270}deg)`,
    });
    needleGroup.append(svgEl('line', {
      x1: cx, y1: cy, x2: cx, y2: cy - 86,
      stroke: 'var(--accent-2)', 'stroke-width': 2.6, 'stroke-linecap': 'round', filter: 'url(#mg-glow)',
    }));
    needleGroup.append(svgEl('circle', { cx, cy: cy - 84, r: 2.5, fill: 'var(--text)' }));
    svg.append(needleGroup);

    // Center digital readout plaque
    svg.append(svgEl('circle', { cx, cy, r: 47, fill: 'var(--bg-void)', stroke: 'var(--border-glow)', 'stroke-width': 1.1, opacity: 0.95 }));
    svg.append(svgEl('text', {
      x: cx, y: cy - 19, fill: 'var(--accent)', 'font-size': 7.5,
      'font-family': 'var(--font-mono)', 'letter-spacing': '0.12em', 'text-anchor': 'middle',
    }, 'CURSOR VEL'));
    const valueText = svgEl('text', {
      x: cx, y: cy + 10, fill: 'var(--text)', 'font-size': 28, 'font-weight': 700,
      'font-family': 'var(--font-mono)', 'text-anchor': 'middle',
    }, '0');
    svg.append(valueText);
    svg.append(svgEl('text', {
      x: cx, y: cy + 26, fill: 'var(--muted)', 'font-size': 8.5,
      'font-family': 'var(--font-mono)', 'letter-spacing': '0.14em', 'text-anchor': 'middle',
    }, 'PX / SEC'));

    // Bottom wing labels
    svg.append(svgEl('text', {
      x: cx - 78, y: 256, fill: 'var(--accent)', 'font-size': 8,
      'font-family': 'var(--font-mono)', 'text-anchor': 'middle', 'letter-spacing': '0.1em',
    }, 'ACTIVE %'));
    svg.append(svgEl('text', {
      x: cx + 78, y: 256, fill: 'var(--accent-2)', 'font-size': 8,
      'font-family': 'var(--font-mono)', 'text-anchor': 'middle', 'letter-spacing': '0.1em',
    }, 'PEAK RATIO'));
    const scaleText = svgEl('text', {
      x: cx, y: 256, fill: 'var(--muted)', 'font-size': 8,
      'font-family': 'var(--font-mono)', 'text-anchor': 'middle',
    }, 'MAX 1,000');
    svg.append(scaleText);

    return { cx, cy, startDeg, sweepDeg, activeArc, tickLabels, peakDot, needleGroup, valueText, scaleText, leftSegs, rightSegs };
  }

  function buildMiniDial(id, title, unit, accentVar, maxLabel) {
    const svg = $(id);
    if (!svg) return null;
    svg.replaceChildren();
    const cx = 75;
    const cy = 78;
    const startDeg = 135;
    const sweepDeg = 270;

    svg.append(svgEl('circle', { cx, cy, r: 60, fill: 'color-mix(in oklab, var(--bg-void) 84%, transparent)', stroke: 'var(--border)', 'stroke-width': 1 }));
    svg.append(svgEl('path', {
      d: arcPath(cx, cy, 48, startDeg, startDeg + sweepDeg),
      fill: 'none', stroke: 'color-mix(in oklab, var(--border) 60%, var(--bg-void))', 'stroke-width': 7,
    }));
    const activeArc = svgEl('path', {
      d: arcPath(cx, cy, 48, startDeg, startDeg + 0.1),
      fill: 'none', stroke: accentVar, 'stroke-width': 7,
    });
    svg.append(activeArc);

    for (let i = 0; i <= 10; i++) {
      const major = i % 2 === 0;
      const deg = startDeg + (i / 10) * sweepDeg;
      const p1 = polarToCartesian(cx, cy, major ? 39 : 42, deg);
      const p2 = polarToCartesian(cx, cy, 52, deg);
      svg.append(svgEl('line', {
        x1: p1.x, y1: p1.y, x2: p2.x, y2: p2.y,
        stroke: major ? 'var(--text)' : 'var(--muted)', 'stroke-width': major ? 1.4 : 0.8, opacity: major ? 0.85 : 0.5,
      }));
    }

    const needleGroup = svgEl('g', {
      class: 'gauge-needle',
      style: `transform-origin:${cx}px ${cy}px;transform:rotate(-135deg)`,
    });
    needleGroup.append(svgEl('line', {
      x1: cx, y1: cy, x2: cx, y2: cy - 41,
      stroke: accentVar, 'stroke-width': 2.2, 'stroke-linecap': 'round',
    }));
    svg.append(needleGroup);

    svg.append(svgEl('circle', { cx, cy, r: 26, fill: 'var(--bg-void)', stroke: 'var(--border)', 'stroke-width': 1 }));
    svg.append(svgEl('text', {
      x: cx, y: 18, fill: 'var(--muted)', 'font-size': 8.5,
      'font-family': 'var(--font-mono)', 'text-anchor': 'middle', 'letter-spacing': '0.12em',
    }, title));
    const valueText = svgEl('text', {
      x: cx, y: cy + 5, fill: 'var(--text)', 'font-size': 14.5, 'font-weight': 700,
      'font-family': 'var(--font-mono)', 'text-anchor': 'middle',
    }, '0');
    svg.append(valueText);
    svg.append(svgEl('text', {
      x: cx, y: cy + 17, fill: accentVar, 'font-size': 8,
      'font-family': 'var(--font-mono)', 'text-anchor': 'middle',
    }, unit));
    const maxText = svgEl('text', {
      x: cx, y: 136, fill: 'var(--muted)', 'font-size': 7.5,
      'font-family': 'var(--font-mono)', 'text-anchor': 'middle',
    }, maxLabel);
    svg.append(maxText);

    return { cx, cy, startDeg, sweepDeg, activeArc, needleGroup, valueText, maxText };
  }

  function updateTriGauges(s, last, currentSpeed, sampleRate) {
    if (!gaugeRefs.master) gaugeRefs.master = buildMasterGauge();
    if (!gaugeRefs.poll) gaugeRefs.poll = buildMiniDial('poll-dial', 'POLL RATE', 'HZ', 'var(--accent-ok)', '0 – 30 HZ');
    if (!gaugeRefs.step) gaugeRefs.step = buildMiniDial('step-dial', 'STEP DIST', 'PX', 'var(--accent-3)', 'MAX 100');

    const p = palette();
    const peakSpeed = Math.max(0, s.max_speed || 0);
    const gaugeMax = niceCeiling(Math.max(1000, peakSpeed * 1.15, currentSpeed * 1.15), 1000);
    const speedRatio = clamp(currentSpeed / gaugeMax, 0, 1);
    const peakRatio = clamp(peakSpeed / gaugeMax, 0, 1);
    const activePct = s.seconds > 0 ? clamp((s.moving_seconds / s.seconds) * 100, 0, 100) : 0;

    // Master gauge update
    const mg = gaugeRefs.master;
    mg.activeArc.setAttribute('d', arcPath(mg.cx, mg.cy, 94, mg.startDeg, mg.startDeg + Math.max(0.2, speedRatio * mg.sweepDeg)));
    mg.needleGroup.style.transform = `rotate(${-135 + speedRatio * 270}deg)`;
    mg.valueText.textContent = fmtInt(currentSpeed);
    mg.scaleText.textContent = `MAX ${fmtInt(gaugeMax)}`;
    mg.tickLabels.forEach((lbl, idx) => {
      const val = (idx / (mg.tickLabels.length - 1)) * gaugeMax;
      lbl.textContent = gaugeMax >= 10000 && val >= 1000 ? `${(val / 1000).toFixed(val % 1000 === 0 ? 0 : 1)}k` : fmtInt(val);
    });
    if (peakSpeed > 0) {
      const pp = polarToCartesian(mg.cx, mg.cy, 94, mg.startDeg + peakRatio * mg.sweepDeg);
      mg.peakDot.setAttribute('cx', pp.x.toFixed(2));
      mg.peakDot.setAttribute('cy', pp.y.toFixed(2));
      mg.peakDot.setAttribute('opacity', '1');
    } else {
      mg.peakDot.setAttribute('opacity', '0');
    }
    const leftLit = Math.round((activePct / 100) * mg.leftSegs.length);
    mg.leftSegs.forEach((seg, i) => {
      const on = i < leftLit;
      seg.setAttribute('stroke', on ? (i > 10 ? p.ok : p.accent) : p.border);
      seg.setAttribute('opacity', on ? '0.95' : '0.2');
    });
    const rightLit = Math.round(peakRatio * mg.rightSegs.length);
    mg.rightSegs.forEach((seg, i) => {
      const on = i < rightLit;
      seg.setAttribute('stroke', on ? (i > 9 ? p.accent2 : i > 5 ? p.accent3 : p.accent4) : p.border);
      seg.setAttribute('opacity', on ? '0.95' : '0.2');
    });

    // Poll rate mini dial (0–30 Hz)
    const pd = gaugeRefs.poll;
    const pollRatio = clamp(sampleRate / 30, 0, 1);
    pd.activeArc.setAttribute('d', arcPath(pd.cx, pd.cy, 48, pd.startDeg, pd.startDeg + Math.max(0.2, pollRatio * pd.sweepDeg)));
    pd.needleGroup.style.transform = `rotate(${-135 + pollRatio * 270}deg)`;
    pd.valueText.textContent = sampleRate > 0 ? sampleRate.toFixed(1) : '0.0';

    // Step mini dial
    const sd = gaugeRefs.step;
    const curStep = last ? last.distance : 0;
    const stepMax = niceCeiling(Math.max(100, s.max_step || 0, curStep), 100);
    const stepRatio = clamp(curStep / stepMax, 0, 1);
    sd.activeArc.setAttribute('d', arcPath(sd.cx, sd.cy, 48, sd.startDeg, sd.startDeg + Math.max(0.2, stepRatio * sd.sweepDeg)));
    sd.needleGroup.style.transform = `rotate(${-135 + stepRatio * 270}deg)`;
    sd.valueText.textContent = curStep >= 100 ? fmtInt(curStep) : curStep.toFixed(1);
    sd.maxText.textContent = `MAX ${fmtInt(stepMax)}`;

    return gaugeMax;
  }

  /* ── 2. Holographic Isometric Cursor Trail Viewport ───────── */
  function buildTrailViewport() {
    const svg = $('trail-viewport');
    if (!svg) return null;
    svg.replaceChildren();
    const defs = svgEl('defs');
    const blur = svgEl('filter', { id: 'holo-blur', x: '-20%', y: '-20%', width: '140%', height: '140%' });
    blur.append(svgEl('feGaussianBlur', { stdDeviation: '2.8', result: 'b' }));
    const merge = svgEl('feMerge');
    merge.append(svgEl('feMergeNode', { in: 'b' }), svgEl('feMergeNode', { in: 'SourceGraphic' }));
    blur.append(merge);
    defs.append(blur);

    const floorGrad = svgEl('radialGradient', { id: 'holo-floor', cx: '50%', cy: '62%', r: '52%' });
    floorGrad.append(
      svgEl('stop', { offset: '0%', 'stop-color': 'var(--accent)', 'stop-opacity': '0.16' }),
      svgEl('stop', { offset: '100%', 'stop-color': 'var(--accent)', 'stop-opacity': '0' })
    );
    defs.append(floorGrad);
    svg.append(defs);

    // Subtle isometric wireframe floor
    const grid = svgEl('g', { opacity: 0.45 });
    for (let i = 0; i <= 10; i++) {
      const t = i / 10;
      const topX = 120 + t * 320;
      const botX = 24 + t * 512;
      grid.append(svgEl('line', { x1: topX, y1: 118, x2: botX, y2: 238, stroke: 'var(--border)', 'stroke-width': 0.9 }));
    }
    for (let j = 0; j <= 6; j++) {
      const t = j / 6;
      const p = t * t * 0.55 + t * 0.45;
      const y = 118 + p * 120;
      const xInset = (1 - p) * 96;
      grid.append(svgEl('line', { x1: 24 + xInset, y1: y, x2: 536 - xInset, y2: y, stroke: 'var(--border)', 'stroke-width': 0.9 }));
    }
    svg.append(grid);

    // Calibration rings on floor
    svg.append(svgEl('ellipse', { cx: 280, cy: 178, rx: 196, ry: 50, fill: 'url(#holo-floor)', stroke: 'var(--border-glow)', 'stroke-width': 0.9, opacity: 0.45 }));
    svg.append(svgEl('ellipse', { cx: 280, cy: 178, rx: 122, ry: 31, fill: 'none', stroke: 'var(--border-glow)', 'stroke-width': 0.8, 'stroke-dasharray': '5 5', opacity: 0.45 }));
    svg.append(svgEl('ellipse', { cx: 280, cy: 178, rx: 52, ry: 13, fill: 'none', stroke: 'var(--accent)', 'stroke-width': 0.8, opacity: 0.4 }));

    // Crosshairs
    svg.append(svgEl('line', { x1: 72, y1: 178, x2: 488, y2: 178, stroke: 'var(--border-glow)', 'stroke-width': 0.7, opacity: 0.25 }));
    svg.append(svgEl('line', { x1: 280, y1: 126, x2: 280, y2: 230, stroke: 'var(--border-glow)', 'stroke-width': 0.7, opacity: 0.25 }));

    const dataLayer = svgEl('g', { class: 'trail-data' });
    svg.append(dataLayer);
    return { dataLayer };
  }

  function velColor(ratio, p) {
    if (ratio < 0.35) return p.accent;
    if (ratio < 0.65) return p.ok;
    if (ratio < 0.85) return p.accent3;
    return p.accent2;
  }

  function renderTrailHologram(samples, s, gaugeMax) {
    if (!trailRefs) trailRefs = buildTrailViewport();
    const layer = trailRefs.dataLayer;
    layer.replaceChildren();
    const p = palette();

    if (samples.length < 2) {
      // Clean standby reticle
      layer.append(svgEl('circle', { cx: 280, cy: 112, r: 22, fill: 'none', stroke: p.accent, 'stroke-width': 1, 'stroke-dasharray': '6 5', opacity: 0.55 }));
      layer.append(svgEl('line', { x1: 280, y1: 134, x2: 280, y2: 178, stroke: p.accent, 'stroke-width': 1, 'stroke-dasharray': '3 3', opacity: 0.45 }));
      layer.append(svgEl('circle', { cx: 280, cy: 178, r: 3.5, fill: p.accent, opacity: 0.7 }));
      layer.append(svgEl('text', {
        x: 280, y: 116, fill: p.muted, 'font-size': 10, 'font-family': 'var(--font-mono)',
        'text-anchor': 'middle', 'letter-spacing': '0.14em',
      }, 'STANDBY'));
      $('trail-meta').textContent = activeMode === 'browser' ? 'Move cursor to project live trajectory' : 'Awaiting incoming stream coordinates';
      return;
    }

    const xs = samples.map((t) => t.x);
    const ys = samples.map((t) => t.y);
    const minX = Math.min(...xs);
    const maxX = Math.max(...xs);
    const minY = Math.min(...ys);
    const maxY = Math.max(...ys);
    const rawW = maxX - minX;
    const rawH = maxY - minY;
    const spanW = Math.max(200, rawW);
    const spanH = Math.max(120, rawH);
    const cxData = (minX + maxX) / 2;
    const cyData = (minY + maxY) / 2;

    const plotW = 360;
    const plotH = 148;
    const scale = Math.min(plotW / spanW, plotH / spanH);

    // Subtle elevation based on velocity maps screen path into a hovering hologram above the floor
    const project = (t) => {
      const nx = (t.x - cxData) * scale;
      const ny = (t.y - cyData) * scale;
      const isoX = 280 + nx * 0.96 - ny * 0.22;
      const floorY = 178 + ny * 0.34;
      const elev = 62 + clamp(t.speed / gaugeMax, 0, 1) * 44;
      return { x: clamp(isoX, 46, 514), y: clamp(floorY - elev, 26, 168), fx: clamp(isoX, 46, 514), fy: clamp(floorY, 126, 224) };
    };

    const projected = samples.map(project);

    // Shadow path projected on floor plane
    const shadowPts = projected.map((pt) => `${pt.fx.toFixed(1)},${pt.fy.toFixed(1)}`).join(' ');
    layer.append(svgEl('polyline', {
      points: shadowPts, fill: 'none', stroke: p.accent, 'stroke-width': 1.2, opacity: 0.22,
    }));

    // Velocity-colored elevated trail segments with taper
    const n = samples.length;
    for (let i = 1; i < n; i++) {
      const prev = projected[i - 1];
      const cur = projected[i];
      const age = i / (n - 1);
      const speedRatio = clamp(samples[i].speed / gaugeMax, 0, 1);
      const col = velColor(speedRatio, p);
      layer.append(svgEl('line', {
        x1: prev.x.toFixed(1), y1: prev.y.toFixed(1),
        x2: cur.x.toFixed(1), y2: cur.y.toFixed(1),
        stroke: col,
        'stroke-width': (1 + age * 2.8).toFixed(2),
        'stroke-linecap': 'round',
        opacity: (0.14 + age * 0.86).toFixed(2),
        filter: age > 0.72 ? 'url(#holo-blur)' : null,
      }));
    }

    // Live targeting reticle & drop line to floor
    const last = samples.at(-1);
    const tip = projected.at(-1);
    layer.append(svgEl('line', {
      x1: tip.x.toFixed(1), y1: tip.y.toFixed(1),
      x2: tip.fx.toFixed(1), y2: tip.fy.toFixed(1),
      stroke: p.accent2, 'stroke-width': 1, 'stroke-dasharray': '3 3', opacity: 0.75,
    }));
    layer.append(svgEl('circle', { cx: tip.fx.toFixed(1), cy: tip.fy.toFixed(1), r: 4, fill: 'none', stroke: p.accent2, 'stroke-width': 1.3 }));
    layer.append(svgEl('circle', { cx: tip.x.toFixed(1), cy: tip.y.toFixed(1), r: 10, fill: 'none', stroke: p.accent, 'stroke-width': 1.1, opacity: 0.8 }));
    layer.append(svgEl('circle', { cx: tip.x.toFixed(1), cy: tip.y.toFixed(1), r: 3.8, fill: p.text, filter: 'url(#holo-blur)' }));

    // Heading label
    let headingText = '—';
    if (last.distance > 0) {
      const deg = ((Math.atan2(-last.dy, last.dx) * 180) / Math.PI + 360) % 360;
      headingText = `${deg.toFixed(0)}°`;
    }

    // 4 real HUD callouts pinned to corners (guaranteed non-overlapping)
    const callouts = [
      { x: 14, y: 20, anchor: 'start', label: `POS  (${last.x}, ${last.y})`, color: p.accent },
      { x: 546, y: 20, anchor: 'end', label: `HEADING  ${headingText}`, color: p.ok },
      { x: 14, y: 240, anchor: 'start', label: `SPAN  ${Math.round(rawW)} × ${Math.round(rawH)} px`, color: p.accent3 },
      { x: 546, y: 240, anchor: 'end', label: `STEP  ${last.distance.toFixed(1)} px`, color: p.accent2 },
    ];
    for (const c of callouts) {
      layer.append(svgEl('text', {
        x: c.x, y: c.y, fill: c.color, 'font-size': 9.5, 'font-family': 'var(--font-mono)',
        'text-anchor': c.anchor, 'letter-spacing': '0.06em',
      }, c.label));
    }

    $('trail-meta').textContent = `${samples.length} buffered pts · span ${Math.round(rawW)}×${Math.round(rawH)} px`;
  }

  /* ── 3. Smooth Gradient Waveform Charts ───────────────────── */
  function renderWaveform(id, samples, getter, opts) {
    const svg = $(id);
    if (!svg) return;
    svg.replaceChildren();
    const p = palette();
    const vb = svg.getAttribute('viewBox').split(' ').map(Number);
    const W = vb[2];
    const H = vb[3];
    const padL = 46;
    const padR = 12;
    const padT = 14;
    const padB = 20;
    const plotW = W - padL - padR;
    const plotH = H - padT - padB;
    const bottomY = padT + plotH;

    const gradId = `${id}-grad`;
    const glowId = `${id}-glow`;
    const defs = svgEl('defs');
    const grad = svgEl('linearGradient', { id: gradId, x1: '0%', y1: '0%', x2: '0%', y2: '100%' });
    grad.append(
      svgEl('stop', { offset: '0%', 'stop-color': opts.color, 'stop-opacity': '0.38' }),
      svgEl('stop', { offset: '100%', 'stop-color': opts.color, 'stop-opacity': '0.02' })
    );
    defs.append(grad);

    const glow = svgEl('filter', { id: glowId, x: '-10%', y: '-25%', width: '120%', height: '150%' });
    glow.append(svgEl('feGaussianBlur', { stdDeviation: '2.2', result: 'b' }));
    const m = svgEl('feMerge');
    m.append(svgEl('feMergeNode', { in: 'b' }), svgEl('feMergeNode', { in: 'SourceGraphic' }));
    glow.append(m);
    defs.append(glow);
    svg.append(defs);

    const rawVals = samples.map(getter).filter(Number.isFinite);
    const maxVal = niceCeiling(
      Math.max(opts.minCeil || 10, ...rawVals, opts.referenceLine ? opts.referenceLine * 1.4 : 0),
      opts.minCeil || 10
    );

    // Subtle horizontal grid + labels
    const rows = 3;
    for (let i = 0; i <= rows; i++) {
      const y = padT + (i / rows) * plotH;
      svg.append(svgEl('line', { x1: padL, y1: y, x2: W - padR, y2: y, stroke: p.border, 'stroke-width': 0.8, 'stroke-dasharray': i === rows ? null : '3 4', opacity: 0.75 }));
      const labelVal = maxVal * (1 - i / rows);
      svg.append(svgEl('text', {
        x: padL - 6, y: y + 3, fill: p.muted, 'font-size': 9.2,
        'font-family': 'var(--font-mono)', 'text-anchor': 'end',
      }, labelVal >= 100 ? fmtInt(labelVal) : labelVal.toFixed(0)));
    }

    // Vertical time ticks (0..12s)
    for (let i = 0; i <= 4; i++) {
      const x = padL + (i / 4) * plotW;
      svg.append(svgEl('line', { x1: x, y1: padT, x2: x, y2: bottomY, stroke: p.border, 'stroke-width': 0.6, opacity: 0.4 }));
      svg.append(svgEl('text', {
        x, y: H - 5, fill: p.muted, 'font-size': 8.5,
        'font-family': 'var(--font-mono)', 'text-anchor': i === 0 ? 'start' : i === 4 ? 'end' : 'middle',
      }, `−${12 - i * 3}s`));
    }

    // Nominal reference line (e.g., 50 ms)
    if (opts.referenceLine && opts.referenceLine <= maxVal) {
      const ry = bottomY - (opts.referenceLine / maxVal) * plotH;
      const lblY = Math.max(padT + 9, ry - 5);
      svg.append(svgEl('line', { x1: padL, y1: ry, x2: W - padR, y2: ry, stroke: p.ok, 'stroke-width': 1, 'stroke-dasharray': '5 4', opacity: 0.78 }));
      svg.append(svgEl('rect', { x: padL + 4, y: lblY - 8.5, width: 68, height: 11.5, rx: 2, fill: p.bgVoid, opacity: 0.88 }));
      svg.append(svgEl('text', { x: padL + 8, y: lblY, fill: p.ok, 'font-size': 8.2, 'font-family': 'var(--font-mono)', 'text-anchor': 'start' }, `${opts.referenceLine} ms nom.`));
    }

    if (!samples.length) return;
    const end = samples.at(-1).timestamp;
    const start = Math.max(0, end - 12);
    const span = Math.max(1, end - start);

    const pts = samples.map((t) => ({
      x: padL + clamp((t.timestamp - start) / span, 0, 1) * plotW,
      y: clamp(bottomY - clamp(getter(t), 0, maxVal) / maxVal * plotH, padT, bottomY),
      v: getter(t),
    }));

    const lineD = catmullRomPath(pts, padT, bottomY);
    const areaD = `${lineD} L ${pts.at(-1).x.toFixed(2)} ${bottomY} L ${pts[0].x.toFixed(2)} ${bottomY} Z`;
    svg.append(svgEl('path', { d: areaD, fill: `url(#${gradId})` }));
    svg.append(svgEl('path', { d: lineD, fill: 'none', stroke: opts.color, 'stroke-width': 1.9, filter: `url(#${glowId})` }));

    // Highlight peak point & live tip
    let peak = pts[0];
    for (const pt of pts) if (pt.v > peak.v) peak = pt;
    if (peak.v > 0) {
      svg.append(svgEl('circle', { cx: peak.x.toFixed(1), cy: peak.y.toFixed(1), r: 2.8, fill: p.accent3 }));
    }
    const tip = pts.at(-1);
    svg.append(svgEl('circle', { cx: tip.x.toFixed(1), cy: tip.y.toFixed(1), r: 3.6, fill: p.text, stroke: opts.color, 'stroke-width': 1.5 }));
  }

  /* ── 4. Dual-Axis Dynamics Chart (Velocity + Avg + |Accel|) ─ */
  function renderDynamicsChart(samples) {
    const svg = $('dynamics-chart');
    if (!svg) return;
    svg.replaceChildren();
    const p = palette();
    const W = 480;
    const H = 185;
    const padL = 44;
    const padR = 44;
    const padT = 20;
    const padB = 22;
    const plotW = W - padL - padR;
    const plotH = H - padT - padB;
    const bottomY = padT + plotH;

    // Legend row at top
    const legend = [
      { x: padL, label: 'VEL (px/s)', color: p.accent },
      { x: padL + 84, label: 'AVG-5', color: p.accent3 },
      { x: W - padR, label: '|ACCEL| (px/s²)', color: p.accent2, anchor: 'end' },
    ];
    for (const item of legend) {
      svg.append(svgEl('text', {
        x: item.x, y: 12, fill: item.color, 'font-size': 8.5,
        'font-family': 'var(--font-mono)', 'text-anchor': item.anchor || 'start',
      }, `● ${item.label}`));
    }

    const vMax = niceCeiling(Math.max(200, ...samples.map((t) => t.speed)), 200);
    const accels = samples.map((t) => (t.ax !== null && t.ay !== null ? Math.hypot(t.ax, t.ay) : 0));
    const aMax = niceCeiling(Math.max(1000, ...accels), 1000);

    for (let i = 0; i <= 3; i++) {
      const y = padT + (i / 3) * plotH;
      svg.append(svgEl('line', { x1: padL, y1: y, x2: W - padR, y2: y, stroke: p.border, 'stroke-width': 0.8, 'stroke-dasharray': i === 3 ? null : '3 4', opacity: 0.7 }));
      svg.append(svgEl('text', { x: padL - 5, y: y + 3, fill: p.accent, 'font-size': 8.5, 'font-family': 'var(--font-mono)', 'text-anchor': 'end' }, fmtInt(vMax * (1 - i / 3))));
      const aLbl = aMax * (1 - i / 3);
      svg.append(svgEl('text', { x: W - padR + 5, y: y + 3, fill: p.accent2, 'font-size': 8.5, 'font-family': 'var(--font-mono)', 'text-anchor': 'start' }, aLbl >= 1000 ? `${(aLbl / 1000).toFixed(aLbl % 1000 === 0 ? 0 : 1)}k` : fmtInt(aLbl)));
    }

    if (!samples.length) return;
    const end = samples.at(-1).timestamp;
    const start = Math.max(0, end - 12);
    const span = Math.max(1, end - start);

    const vPts = [];
    const avgPts = [];
    const aPts = [];
    for (let i = 0; i < samples.length; i++) {
      const t = samples[i];
      const x = padL + clamp((t.timestamp - start) / span, 0, 1) * plotW;
      vPts.push({ x, y: clamp(bottomY - (t.speed / vMax) * plotH, padT, bottomY) });

      let sum = 0;
      let count = 0;
      for (let k = Math.max(0, i - 4); k <= i; k++) { sum += samples[k].speed; count++; }
      avgPts.push({ x, y: clamp(bottomY - (sum / count / vMax) * plotH, padT, bottomY) });

      const am = accels[i];
      aPts.push({ x, y: clamp(bottomY - (am / aMax) * plotH, padT, bottomY) });
    }

    svg.append(svgEl('path', { d: catmullRomPath(aPts, padT, bottomY), fill: 'none', stroke: p.accent2, 'stroke-width': 1.4, opacity: 0.78 }));
    svg.append(svgEl('path', { d: catmullRomPath(vPts, padT, bottomY), fill: 'none', stroke: p.accent, 'stroke-width': 1.9 }));
    svg.append(svgEl('path', { d: catmullRomPath(avgPts, padT, bottomY), fill: 'none', stroke: p.accent3, 'stroke-width': 1.5, 'stroke-dasharray': '5 3' }));

    for (let i = 0; i <= 4; i++) {
      const x = padL + (i / 4) * plotW;
      svg.append(svgEl('text', { x, y: H - 6, fill: p.muted, 'font-size': 8.5, 'font-family': 'var(--font-mono)', 'text-anchor': i === 0 ? 'start' : i === 4 ? 'end' : 'middle' }, `−${12 - i * 3}s`));
    }
  }

  /* ── 5. Activity Progress Ring + Horizontal Load Bars ─────── */
  function renderActivityCluster(s, last, currentSpeed, gaugeMax, dtMs) {
    const pct = s.seconds > 0 ? clamp((s.moving_seconds / s.seconds) * 100, 0, 100) : 0;
    const ring = $('activity-ring');
    const txt = `${pct.toFixed(1)}% moving · ${(100 - pct).toFixed(1)}% stationary`;
    ring.value = pct;
    ring.setAttribute('aria-valuetext', txt);
    ring.style.setProperty('--value', pct.toFixed(2));
    $('activity-pct').textContent = `${pct.toFixed(1)}%`;
    $('activity-value').textContent = txt;

    const velLoad = clamp((currentSpeed / Math.max(1, gaugeMax)) * 100, 0, 100);
    const stepLoad = last ? clamp((last.distance / Math.max(10, s.max_step || 50)) * 100, 0, 100) : 0;
    const pollStab = last ? clamp(100 - Math.abs(dtMs - 50) * 1.6, 0, 100) : 0;

    $('bar-vel').style.inlineSize = `${velLoad.toFixed(1)}%`;
    $('bar-vel-val').textContent = `${velLoad.toFixed(0)}%`;
    $('bar-step').style.inlineSize = `${stepLoad.toFixed(1)}%`;
    $('bar-step-val').textContent = `${stepLoad.toFixed(0)}%`;
    $('bar-poll').style.inlineSize = `${pollStab.toFixed(1)}%`;
    $('bar-poll-val').textContent = `${pollStab.toFixed(0)}%`;
  }

  /* ── 6. 8-Way Polar Compass Radar Rose ────────────────────── */
  const DIR_LABELS = ['E', 'SE', 'S', 'SW', 'W', 'NW', 'N', 'NE'];
  const DIR_ANGLES = [0, 45, 90, 135, 180, 225, 270, 315]; // matches Program.cs Math.Atan2(dy, dx)

  function renderCompassRose(directions, last) {
    const svg = $('directions');
    if (!svg) return;
    svg.replaceChildren();
    const p = palette();
    const cx = 120;
    const cy = 120;
    const maxR = 84;

    for (const r of [28, 56, 84]) {
      svg.append(svgEl('circle', { cx, cy, r, fill: 'none', stroke: p.border, 'stroke-width': 0.9, 'stroke-dasharray': r === 84 ? null : '3 4', opacity: 0.75 }));
    }
    for (let i = 0; i < 8; i++) {
      const outer = polarToCartesian(cx, cy, maxR, DIR_ANGLES[i]);
      svg.append(svgEl('line', { x1: cx, y1: cy, x2: outer.x, y2: outer.y, stroke: p.border, 'stroke-width': 0.7, opacity: 0.55 }));
      const lp = polarToCartesian(cx, cy, maxR + 17, DIR_ANGLES[i]);
      svg.append(svgEl('text', {
        x: lp.x, y: lp.y + 3.5, fill: i % 2 === 0 ? p.accent : p.muted,
        'font-size': i % 2 === 0 ? 10 : 8.5, 'font-weight': i % 2 === 0 ? 700 : 500,
        'font-family': 'var(--font-mono)', 'text-anchor': 'middle',
      }, DIR_LABELS[i]));
    }

    const vals = Array.isArray(directions) && directions.length === 8 ? directions : Array(8).fill(0);
    const maxCount = Math.max(1, ...vals);
    const total = vals.reduce((a, b) => a + b, 0);
    let topIdx = 0;
    for (let i = 1; i < 8; i++) if (vals[i] > vals[topIdx]) topIdx = i;

    for (let i = 0; i < 8; i++) {
      if (vals[i] <= 0) continue;
      const r = Math.max(8, (vals[i] / maxCount) * maxR);
      const a0 = DIR_ANGLES[i] - 19;
      const a1 = DIR_ANGLES[i] + 19;
      const p1 = polarToCartesian(cx, cy, r, a0);
      const p2 = polarToCartesian(cx, cy, r, a1);
      const d = `M ${cx} ${cy} L ${p1.x.toFixed(1)} ${p1.y.toFixed(1)} A ${r.toFixed(1)} ${r.toFixed(1)} 0 0 1 ${p2.x.toFixed(1)} ${p2.y.toFixed(1)} Z`;
      const isTop = i === topIdx;
      svg.append(svgEl('path', {
        d,
        fill: isTop ? p.accent : p.accent4,
        'fill-opacity': isTop ? '0.45' : '0.28',
        stroke: isTop ? p.accent : p.accent4,
        'stroke-width': isTop ? 1.5 : 1,
      }));
    }

    // Live instantaneous heading needle
    if (last && last.distance > 0) {
      const deg = (Math.atan2(last.dy, last.dx) * 180) / Math.PI;
      const tip = polarToCartesian(cx, cy, maxR - 4, deg);
      svg.append(svgEl('line', { x1: cx, y1: cy, x2: tip.x, y2: tip.y, stroke: p.accent2, 'stroke-width': 2, 'stroke-linecap': 'round' }));
      svg.append(svgEl('circle', { cx: tip.x, cy: tip.y, r: 3.5, fill: p.accent2 }));
    }
    svg.append(svgEl('circle', { cx, cy, r: 3, fill: p.text }));

    $('dir-readout').textContent = total > 0
      ? `Dominant: ${DIR_LABELS[topIdx]} (${fmtInt(vals[topIdx])} · ${((vals[topIdx] / total) * 100).toFixed(0)}%)`
      : 'No directional samples';
  }

  /* ── 7. Tactical XY Acceleration Crosshair ────────────────── */
  function renderAccelerationCrosshair(samples) {
    const svg = $('acceleration');
    if (!svg) return;
    svg.replaceChildren();
    const p = palette();
    const cx = 120;
    const cy = 114;
    const maxR = 84;
    const end = samples.at(-1)?.timestamp || 0;
    const pts = samples.filter((t) => t.ax !== null && t.ay !== null && t.timestamp >= end - 3);
    const scale = niceCeiling(Math.max(100, ...pts.flatMap((t) => [Math.abs(t.ax), Math.abs(t.ay)])), 100);

    for (const r of [28, 56, 84]) {
      svg.append(svgEl('circle', { cx, cy, r, fill: 'none', stroke: p.border, 'stroke-width': 0.9, 'stroke-dasharray': r === 84 ? null : '3 4', opacity: 0.75 }));
    }
    svg.append(svgEl('line', { x1: cx - maxR - 10, y1: cy, x2: cx + maxR + 10, y2: cy, stroke: p.muted, 'stroke-width': 0.9, opacity: 0.7 }));
    svg.append(svgEl('line', { x1: cx, y1: cy - maxR - 10, x2: cx, y2: cy + maxR + 10, stroke: p.muted, 'stroke-width': 0.9, opacity: 0.7 }));

    for (const [x, y, label, anchor] of [
      [cx + maxR + 12, cy + 3, '+X', 'start'],
      [cx - maxR - 12, cy + 3, '−X', 'end'],
      [cx, cy - maxR - 14, '+Y', 'middle'],
      [cx, cy + maxR + 18, '−Y', 'middle'],
    ]) {
      svg.append(svgEl('text', { x, y, fill: p.accent, 'font-size': 9, 'font-family': 'var(--font-mono)', 'text-anchor': anchor }, label));
    }

    svg.append(svgEl('text', {
      x: cx, y: 234, fill: p.muted, 'font-size': 8.5, 'font-family': 'var(--font-mono)', 'text-anchor': 'middle',
    }, `Scale ±${fmtInt(scale)} px/s²`));

    if (pts.length) {
      for (let i = 1; i < pts.length; i++) {
        const a = pts[i - 1];
        const b = pts[i];
        const age = i / (pts.length - 1);
        svg.append(svgEl('line', {
          x1: (cx + clamp(a.ax / scale, -1, 1) * maxR).toFixed(1),
          y1: (cy - clamp(a.ay / scale, -1, 1) * maxR).toFixed(1),
          x2: (cx + clamp(b.ax / scale, -1, 1) * maxR).toFixed(1),
          y2: (cy - clamp(b.ay / scale, -1, 1) * maxR).toFixed(1),
          stroke: p.accent4, 'stroke-width': 1.5, opacity: (0.15 + age * 0.65).toFixed(2),
        }));
      }
      const last = pts.at(-1);
      const tx = cx + clamp(last.ax / scale, -1, 1) * maxR;
      const ty = cy - clamp(last.ay / scale, -1, 1) * maxR;
      svg.append(svgEl('line', { x1: cx, y1: cy, x2: tx.toFixed(1), y2: ty.toFixed(1), stroke: p.accent, 'stroke-width': 2.2, 'stroke-linecap': 'round' }));
      svg.append(svgEl('circle', { cx: tx.toFixed(1), cy: ty.toFixed(1), r: 6.5, fill: 'none', stroke: p.accent2, 'stroke-width': 1.1 }));
      svg.append(svgEl('circle', { cx: tx.toFixed(1), cy: ty.toFixed(1), r: 3.2, fill: p.accent }));
      $('accel-values').textContent = `aₓ ${last.ax.toFixed(0)} · aᵧ ${last.ay.toFixed(0)} px/s²`;
    } else {
      $('accel-values').textContent = 'Awaiting consecutive samples';
    }
  }

  /* ── 8. Right Power Stacks & Polling Reactor Ring ─────────── */
  function buildPowerStacks() {
    const svg = $('power-bars');
    if (!svg) return null;
    svg.replaceChildren();
    const cols = [
      { key: 'act', x: 18, label: 'ACT' },
      { key: 'vel', x: 76, label: 'VEL' },
      { key: 'hz', x: 134, label: 'HZ' },
    ];
    const rows = 12;
    const cellW = 36;
    const cellH = 6;
    const gap = 2.5;
    const refs = {};
    for (const c of cols) {
      svg.append(svgEl('rect', { x: c.x - 4, y: 6, width: cellW + 8, height: rows * (cellH + gap) + 4, fill: 'none', stroke: 'var(--border)', 'stroke-width': 0.9, rx: 2 }));
      const cells = [];
      for (let r = 0; r < rows; r++) {
        const y = 8 + (rows - 1 - r) * (cellH + gap);
        const rect = svgEl('rect', { x: c.x, y, width: cellW, height: cellH, rx: 1, fill: 'var(--border)', opacity: 0.25 });
        cells.push(rect);
        svg.append(rect);
      }
      const valText = svgEl('text', { x: c.x + cellW / 2, y: 122, fill: 'var(--text)', 'font-size': 8.5, 'font-family': 'var(--font-mono)', 'text-anchor': 'middle' }, '0%');
      svg.append(valText);
      svg.append(svgEl('text', { x: c.x + cellW / 2, y: 131, fill: 'var(--muted)', 'font-size': 7.5, 'font-family': 'var(--font-mono)', 'text-anchor': 'middle' }, c.label));
      refs[c.key] = { cells, valText };
    }
    return refs;
  }

  function buildPollReactor() {
    const svg = $('poll-reactor');
    if (!svg) return null;
    svg.replaceChildren();
    const cx = 75;
    const cy = 62;
    svg.append(svgEl('circle', { cx, cy, r: 44, fill: 'color-mix(in oklab, var(--bg-void) 84%, transparent)', stroke: 'var(--border)', 'stroke-width': 1, 'stroke-dasharray': '4 3' }));
    svg.append(svgEl('circle', { cx, cy, r: 36, fill: 'none', stroke: 'color-mix(in oklab, var(--border) 55%, var(--bg-void))', 'stroke-width': 8 }));
    const ring = svgEl('path', { d: arcPath(cx, cy, 36, -90, 260), fill: 'none', stroke: 'var(--accent)', 'stroke-width': 8 });
    svg.append(ring);
    svg.append(svgEl('text', { x: cx, y: cy - 11, fill: 'var(--muted)', 'font-size': 7.5, 'font-family': 'var(--font-mono)', 'text-anchor': 'middle', 'letter-spacing': '0.1em' }, 'INTERVAL'));
    const valText = svgEl('text', { x: cx, y: cy + 8, fill: 'var(--text)', 'font-size': 16, 'font-weight': 700, 'font-family': 'var(--font-mono)', 'text-anchor': 'middle' }, '—');
    svg.append(valText);
    svg.append(svgEl('text', { x: cx, y: cy + 20, fill: 'var(--muted)', 'font-size': 7.5, 'font-family': 'var(--font-mono)', 'text-anchor': 'middle' }, 'MS'));
    const statusText = svgEl('text', { x: cx, y: 122, fill: 'var(--accent-ok)', 'font-size': 8.5, 'font-weight': 700, 'font-family': 'var(--font-mono)', 'text-anchor': 'middle', 'letter-spacing': '0.12em' }, 'STANDBY');
    svg.append(statusText);
    return { cx, cy, ring, valText, statusText };
  }

  function renderRightPowerAndReactor(s, last, currentSpeed, sampleRate, dtMs) {
    if (!powerCells) powerCells = buildPowerStacks();
    if (!reactorRefs) reactorRefs = buildPollReactor();
    const p = palette();

    const actRatio = s.seconds > 0 ? clamp(s.moving_seconds / s.seconds, 0, 1) : 0;
    const peakRef = Math.max(1, s.max_speed || 0);
    const velRatio = peakRef > 1 ? clamp(currentSpeed / peakRef, 0, 1) : 0;
    const hzRatio = clamp(sampleRate / 25, 0, 1);

    const paintStack = (key, ratio, colorFn, label) => {
      const ref = powerCells[key];
      const lit = Math.round(ratio * ref.cells.length);
      ref.cells.forEach((cell, i) => {
        const on = i < lit;
        cell.setAttribute('fill', on ? colorFn(i / ref.cells.length) : p.border);
        cell.setAttribute('opacity', on ? '0.95' : '0.22');
      });
      ref.valText.textContent = label;
    };

    paintStack('act', actRatio, (r) => (r > 0.65 ? p.ok : p.accent), `${(actRatio * 100).toFixed(0)}%`);
    paintStack('vel', velRatio, (r) => (r > 0.78 ? p.accent2 : r > 0.45 ? p.accent3 : p.accent), `${(velRatio * 100).toFixed(0)}%`);
    paintStack('hz', hzRatio, (r) => (r > 0.65 ? p.ok : r > 0.3 ? p.accent3 : p.accent2), sampleRate > 0 ? `${sampleRate.toFixed(1)}` : '0.0');

    // Polling reactor ring
    const rr = reactorRefs;
    const fillRatio = last ? clamp(dtMs / 100, 0.05, 1) : 0;
    let ringColor = p.muted;
    let label = 'STANDBY';
    if (last) {
      if (dtMs <= 65) { ringColor = p.ok; label = 'NOMINAL'; }
      else if (dtMs <= 120) { ringColor = p.accent3; label = 'ELEVATED'; }
      else { ringColor = p.danger; label = 'JITTER'; }
    }
    rr.ring.setAttribute('d', arcPath(rr.cx, rr.cy, 36, -90, -90 + Math.max(2, fillRatio * 358)));
    rr.ring.setAttribute('stroke', ringColor);
    rr.valText.textContent = last ? dtMs.toFixed(1) : '—';
    rr.statusText.textContent = label;
    rr.statusText.setAttribute('fill', ringColor);
  }

  /* ── 9. Structured Equation Engine ────────────────────────── */
  function renderEquations(s, last) {
    const box = $('equations');
    box.replaceChildren();
    if (!last) {
      const empty = document.createElement('span');
      empty.className = 'eq-expr';
      empty.textContent = 'Awaiting cursor samples…';
      box.append(empty);
      return;
    }
    const rows = [
      ['Δx / Δy (screen)', `${last.dx} px , ${last.dy} px`, ''],
      ['Δt (interval)', `${(last.interval * 1000).toFixed(2)} ms`, 'amb'],
      ['Δs = √(Δx² + Δy²)', `${last.distance.toFixed(3)} px`, ''],
      ['v = Δs / Δt', `${last.speed.toFixed(2)} px/s`, 'em'],
      ['a = (aₓ, aᵧ)', `${last.ax !== null ? last.ax.toFixed(1) : '—'} , ${last.ay !== null ? last.ay.toFixed(1) : '—'} px/s²`, 'mag'],
      ['ΣΔs / PPI × 0.0254', `${((s.pixels / s.dpi) * 0.0254).toFixed(5)} m`, 'em'],
    ];
    for (const [expr, val, cls] of rows) {
      const row = document.createElement('div');
      row.className = 'eq-row';
      const left = document.createElement('span');
      left.className = 'eq-expr';
      left.textContent = expr;
      const right = document.createElement('span');
      right.className = cls ? `eq-val ${cls}` : 'eq-val';
      right.textContent = val;
      row.append(left, right);
      box.append(row);
    }
  }

  /* ── 10. System Diagnostics Matrix ────────────────────────── */
  function buildDiagnostics() {
    const container = $('diag-matrix');
    if (!container) return null;
    container.replaceChildren();
    const specs = [
      ['tracker', 'Tracker'],
      ['cursor', 'Cursor API'],
      ['poll', 'Polling'],
      ['session', 'Session'],
      ['cal', 'Calibration'],
      ['link', 'Link Sync'],
    ];
    const refs = {};
    for (const [key, name] of specs) {
      const cell = document.createElement('div');
      cell.className = 'diag-cell';
      cell.dataset.tone = 'muted';
      const led = document.createElement('span');
      led.className = 'diag-led';
      led.setAttribute('aria-hidden', 'true');
      const text = document.createElement('div');
      text.className = 'diag-text';
      const nEl = document.createElement('span');
      nEl.className = 'diag-name';
      nEl.textContent = name;
      const sEl = document.createElement('span');
      sEl.className = 'diag-state';
      sEl.textContent = 'INIT';
      text.append(nEl, sEl);
      cell.append(led, text);
      container.append(cell);
      refs[key] = { cell, sEl };
    }
    return refs;
  }

  function renderDiagnostics(s, sampleRate, isConnected) {
    if (!diagCells) diagCells = buildDiagnostics();
    const set = (key, tone, text) => {
      diagCells[key].cell.dataset.tone = tone;
      diagCells[key].sEl.textContent = text;
    };
    set('tracker', s.running ? 'ok' : 'warn', s.running ? 'ONLINE' : 'PAUSED');
    set('cursor', s.error ? 'danger' : isConnected ? 'ok' : 'danger', s.error ? 'LOCKED' : isConnected ? 'ACTIVE' : 'LOST');
    set('poll', sampleRate > 0 ? (sampleRate >= 15 ? 'ok' : 'warn') : 'active', sampleRate > 0 ? `${sampleRate.toFixed(0)} HZ` : 'IDLE');
    set('session', s.session_id ? 'active' : 'muted', s.session_id ? `#${s.session_id}` : 'NONE');
    set('cal', 'active', `${Math.round(s.dpi)} PPI`);
    let linkTone = 'danger';
    let linkCell = 'OFFLINE';
    let linkHeader = 'OFFLINE';
    if (isConnected) {
      if (activeMode === 'browser') {
        linkTone = s.running ? 'ok' : 'warn';
        linkCell = s.running ? 'WEB LIVE' : 'WEB IDLE';
        linkHeader = s.running ? 'WEB · LIVE' : 'WEB · PAUSED';
      } else if (activeMode === 'relay') {
        linkTone = hasStreamData ? 'ok' : 'active';
        linkCell = hasStreamData ? 'SSE LIVE' : 'WAITING';
        linkHeader = hasStreamData ? 'STREAM · LIVE' : 'STREAM · WAIT';
      } else {
        linkTone = hasStreamData ? 'ok' : 'active';
        linkCell = hasStreamData ? 'RX LIVE' : 'WAITING';
        linkHeader = hasStreamData ? 'CUSTOM · LIVE' : 'STREAM · WAIT';
      }
    }
    set('link', linkTone, linkCell);
    const syncEl = $('link-sync');
    if (syncEl) syncEl.textContent = linkHeader;
  }

  /* ── 11. Segmented Spectral Histogram + Stream LED Bars ───── */
  const HIST_LABELS = ['0', '<2', '2–5', '5–10', '10–25', '25–50', '50–100', '100+'];

  function renderSpectralHistogram(histogram) {
    const svg = $('histogram');
    if (!svg) return;
    svg.replaceChildren();
    const p = palette();
    const W = 620;
    const H = 200;
    const padL = 44;
    const padR = 16;
    const padT = 22;
    const padB = 34;
    const plotW = W - padL - padR;
    const plotH = H - padT - padB;
    const bottomY = padT + plotH;

    const vals = Array.isArray(histogram) && histogram.length === 8 ? histogram : Array(8).fill(0);
    const total = vals.reduce((a, b) => a + b, 0);
    const maxVal = Math.max(1, ...vals);
    $('hist-summary').textContent = `SPEC-05 // ${fmtInt(total)} TOTAL TICKS`;

    const bandColors = [p.accent4, p.accent4, p.accent, p.accent, p.ok, p.ok, p.accent3, p.accent2];

    for (let i = 0; i <= 4; i++) {
      const y = padT + (i / 4) * plotH;
      svg.append(svgEl('line', { x1: padL, y1: y, x2: W - padR, y2: y, stroke: p.border, 'stroke-width': 0.8, 'stroke-dasharray': i === 4 ? null : '3 4', opacity: 0.7 }));
      svg.append(svgEl('text', { x: padL - 6, y: y + 3, fill: p.muted, 'font-size': 8.8, 'font-family': 'var(--font-mono)', 'text-anchor': 'end' }, fmtInt(maxVal * (1 - i / 4))));
    }

    const slotW = plotW / 8;
    const barW = slotW - 14;
    const segCount = 16;
    const segGap = 2.4;
    const segH = (plotH - (segCount - 1) * segGap) / segCount;

    for (let i = 0; i < 8; i++) {
      const x = padL + i * slotW + 7;
      const ratio = vals[i] / maxVal;
      const lit = vals[i] > 0 ? Math.max(1, Math.round(ratio * segCount)) : 0;
      const color = bandColors[i];

      for (let sIdx = 0; sIdx < segCount; sIdx++) {
        const y = bottomY - (sIdx + 1) * segH - sIdx * segGap;
        const on = sIdx < lit;
        svg.append(svgEl('rect', {
          x: x.toFixed(1), y: y.toFixed(1), width: barW.toFixed(1), height: segH.toFixed(1),
          fill: on ? color : p.border, opacity: on ? (0.58 + (sIdx / segCount) * 0.42).toFixed(2) : '0.16', rx: 1,
        }));
      }

      const pct = total > 0 ? ` (${((vals[i] / total) * 100).toFixed(0)}%)` : '';
      const labelY = Math.max(12, bottomY - lit * (segH + segGap) - 4);
      svg.append(svgEl('text', {
        x: (x + barW / 2).toFixed(1), y: labelY.toFixed(1), fill: vals[i] > 0 ? p.text : p.muted,
        'font-size': 9, 'font-family': 'var(--font-mono)', 'text-anchor': 'middle',
      }, fmtInt(vals[i])));

      svg.append(svgEl('text', {
        x: (x + barW / 2).toFixed(1), y: H - 17, fill: p.muted,
        'font-size': 9.2, 'font-family': 'var(--font-mono)', 'text-anchor': 'middle',
      }, `${HIST_LABELS[i]} px`));
      if (total > 0) {
        svg.append(svgEl('text', {
          x: (x + barW / 2).toFixed(1), y: H - 5, fill: color,
          'font-size': 7.8, 'font-family': 'var(--font-mono)', 'text-anchor': 'middle',
        }, pct.trim()));
      }
    }
  }

  function buildStreamBars() {
    const container = $('stream-bars');
    if (!container) return null;
    container.replaceChildren();
    const specs = [
      ['active', 'Active Movement Share', 'var(--accent)'],
      ['peak', 'Current vs Peak Speed', 'var(--accent-2)'],
      ['axis', 'Horizontal Axis Share', 'var(--accent-3)'],
      ['life', 'Session vs Lifetime Share', 'var(--accent-ok)'],
    ];
    const refs = {};
    for (const [key, title, colorVar] of specs) {
      const wrap = document.createElement('div');
      wrap.className = 'led-meter';
      const head = document.createElement('div');
      head.className = 'meter-labels';
      const nameEl = document.createElement('span');
      nameEl.textContent = title;
      const valEl = document.createElement('b');
      valEl.textContent = '0%';
      head.append(nameEl, valEl);
      const strip = document.createElement('div');
      strip.className = 'led-strip';
      const cells = [];
      for (let i = 0; i < 24; i++) {
        const cell = document.createElement('span');
        cell.className = 'led-cell';
        strip.append(cell);
        cells.push(cell);
      }
      wrap.append(head, strip);
      container.append(wrap);
      refs[key] = { cells, valEl, colorVar };
    }
    return refs;
  }

  function renderStreamBars(s, currentSpeed) {
    if (!streamCells) streamCells = buildStreamBars();
    const p = palette();
    const activeRatio = s.seconds > 0 ? clamp(s.moving_seconds / s.seconds, 0, 1) : 0;
    const peakRatio = (s.max_speed || 0) > 0 ? clamp(currentSpeed / s.max_speed, 0, 1) : 0;
    const d = Array.isArray(s.directions) && s.directions.length === 8 ? s.directions : Array(8).fill(0);
    const totalDir = d.reduce((a, b) => a + b, 0);
    const horizCount = d[0] + d[4] + (d[1] + d[3] + d[5] + d[7]) * 0.5;
    const horizRatio = totalDir > 0 ? clamp(horizCount / totalDir, 0, 1) : 0;
    const lifeRatio = (s.lifetime_pixels || 0) > 0 ? clamp(s.pixels / s.lifetime_pixels, 0, 1) : 0;

    const paint = (key, ratio, color, text) => {
      const ref = streamCells[key];
      const lit = Math.round(ratio * ref.cells.length);
      ref.cells.forEach((cell, i) => {
        const on = i < lit;
        cell.classList.toggle('on', on);
        cell.style.backgroundColor = on ? color : '';
        cell.style.color = on ? color : '';
      });
      ref.valEl.textContent = text;
    };

    paint('active', activeRatio, p.accent, `${(activeRatio * 100).toFixed(1)}%`);
    paint('peak', peakRatio, p.accent2, `${(peakRatio * 100).toFixed(1)}%`);
    paint('axis', horizRatio, p.accent3, totalDir > 0 ? `${(horizRatio * 100).toFixed(0)}% X / ${(100 - horizRatio * 100).toFixed(0)}% Y` : '—');
    paint('life', lifeRatio, p.ok, `${(lifeRatio * 100).toFixed(1)}%`);
  }

  /* ── Main Telemetry Render Loop ───────────────────────────── */
  function renderTelemetry(s, forceRedraw) {
    lastSnapshot = s;
    const samples = Array.isArray(s.telemetry) ? s.telemetry : [];
    const last = samples.at(-1);
    const currentSpeed = last ? last.speed : 0;
    const sampleRate = last && last.interval > 0 ? 1 / last.interval : 0;
    const dtMs = last ? last.interval * 1000 : 0;
    const p = palette();

    $('sample-total').textContent = fmtInt(s.samples);
    $('peak-speed').textContent = fmtInt(s.max_speed || 0);
    $('max-step').textContent = (s.max_step || 0).toFixed(2);
    $('sample-rate').textContent = sampleRate.toFixed(1);
    $('speed-meta').textContent = `${fmtInt(currentSpeed)} px/s`;
    $('step-meta').textContent = `${last ? last.distance.toFixed(1) : '0.0'} px`;
    $('timing-meta').textContent = last ? `${dtMs.toFixed(1)} ms · nom. 50.0` : 'nominal 50.0 ms';

    const gaugeMax = updateTriGauges(s, last, currentSpeed, sampleRate);
    renderTrailHologram(samples, s, gaugeMax);
    renderWaveform('speed-chart', samples, (t) => t.speed, { color: p.accent, minCeil: 100 });
    renderWaveform('step-chart', samples, (t) => t.distance, { color: p.accent3, minCeil: 20 });
    renderWaveform('timing-chart', samples, (t) => t.interval * 1000, { color: p.accent4, minCeil: 100, referenceLine: 50 });
    renderDynamicsChart(samples);
    renderActivityCluster(s, last, currentSpeed, gaugeMax, dtMs);
    renderCompassRose(s.directions, last);
    renderAccelerationCrosshair(samples);
    renderRightPowerAndReactor(s, last, currentSpeed, sampleRate, dtMs);
    renderEquations(s, last);
    renderDiagnostics(s, sampleRate, connected);
    renderSpectralHistogram(s.histogram);
    renderStreamBars(s, currentSpeed);

    const consoleBox = $('telemetry-log');
    if (forceRedraw || $('follow-log').checked) {
      consoleBox.textContent = samples.length
        ? samples
            .map((t) => `#${String(t.sequence).padStart(6, '0')} t=${t.timestamp.toFixed(2)}s xy=(${t.x},${t.y}) Δ=(${t.dx},${t.dy}) ds=${t.distance.toFixed(1)} dt=${(t.interval * 1000).toFixed(0)}ms v=${t.speed.toFixed(0)} a=(${t.ax !== null ? t.ax.toFixed(0) : '—'},${t.ay !== null ? t.ay.toFixed(0) : '—'})`)
            .join('\n')
        : 'Waiting for tracking data.';
      if ($('follow-log').checked) consoleBox.scrollTop = consoleBox.scrollHeight;
    }
  }

  /* ── Web Mode State, Browser Tracker & Incoming Stream Relay ── */
  const STATE_STORAGE_KEY = 'mousetrail-web-state-v1';
  const RELAY_STORAGE_KEY = 'mousetrail-web-relay-v1';
  const CHANNEL_RE = /^[a-f0-9]{20}$/;

  function setStatus(state, text) {
    const badge = $('status');
    badge.dataset.state = state;
    $('status-text').textContent = text;
  }

  let noticeHoldUntil = 0;
  function setNotice(message, isAlert, holdMs = 0) {
    const el = $('notice');
    el.textContent = message || '';
    if (isAlert) el.dataset.level = 'alert';
    else delete el.dataset.level;
    noticeHoldUntil = holdMs > 0 ? Date.now() + holdMs : 0;
  }

  function renderHistory(history) {
    const rows = Array.isArray(history) ? history : [];
    const sig = rows.map((r) => `${r.id}:${Math.round(r.pixels)}:${Math.floor(r.seconds)}:${r.dpi}`).join('|');
    if (sig === lastHistorySig) return;
    lastHistorySig = sig;
    const tbody = $('history');
    tbody.replaceChildren();
    if (!rows.length) {
      const tr = document.createElement('tr');
      const td = document.createElement('td');
      td.colSpan = 4;
      td.textContent = 'Move your cursor or connect a stream to record your first session.';
      tr.append(td);
      tbody.append(tr);
      return;
    }
    for (const session of rows) {
      const tr = document.createElement('tr');
      const vals = [
        new Date(session.started).toLocaleString(),
        `${fmtInt(session.pixels)} px`,
        fmtDuration(session.seconds),
        `${((session.pixels / Math.max(20, session.dpi || 96)) * 0.0254).toFixed(2)} m`,
      ];
      for (const value of vals) {
        const td = document.createElement('td');
        td.textContent = value;
        tr.append(td);
      }
      tbody.append(tr);
    }
  }

  function render(s, options = {}) {
    const isExternal = activeMode !== 'browser';
    if (!options.keepConnected) connected = true;
    renderTelemetry(s, false);
    if (isExternal) {
      if (!connected) setStatus('error', 'Disconnected');
      else if (!hasStreamData) setStatus('paused', 'Awaiting Stream');
      else setStatus(s.error ? 'error' : s.running ? 'tracking' : 'paused', s.error ? 'Cursor Locked' : s.running ? 'Stream Live' : 'Stream Paused');
    } else {
      setStatus(s.error ? 'error' : s.running ? 'tracking' : 'paused', s.error ? 'Cursor Locked' : s.running ? 'Tracking' : 'Paused');
    }

    $('pixels').textContent = fmtInt(s.pixels);
    const dpiVal = clamp(Number(s.dpi) || 96, 20, 2000);
    $('physical').textContent = `Estimated screen distance · ${((s.pixels / dpiVal) * 0.0254).toFixed(2)} m`;
    $('duration').textContent = fmtDuration(s.seconds);
    $('speed').textContent = fmtInt(s.seconds ? s.pixels / s.seconds : 0);
    $('lifetime').textContent = fmtInt(s.lifetime_pixels);
    $('sample-total').textContent = fmtInt(s.samples);

    if (isExternal) {
      $('start').disabled = true;
      $('start').textContent = 'External stream';
      $('pause').disabled = true;
      $('new').disabled = true;
      $('dpi').disabled = true;
      const calSubmit = $('calibration').querySelector('button[type="submit"]');
      if (calSubmit) calSubmit.disabled = true;
      $('profile-name').textContent = s.profile || (activeMode === 'relay' ? 'STREAM' : 'CUSTOM');
      $('dpi').value = dpiVal;
    } else {
      $('start').disabled = Boolean(s.running);
      $('start').textContent = s.session_id ? 'Resume tracking' : 'Start tracking';
      $('pause').disabled = !s.running;
      $('new').disabled = false;
      $('dpi').disabled = false;
      const calSubmit = $('calibration').querySelector('button[type="submit"]');
      if (calSubmit) calSubmit.disabled = false;
      $('profile-name').textContent = 'WEB-HUD';
      if (!initialized) {
        $('dpi').value = dpiVal;
        initialized = true;
      }
    }

    if (s.error) setNotice(s.error, true, 0);
    else if (Date.now() > noticeHoldUntil && !options.preserveNotice) setNotice('', false, 0);

    renderHistory(s.history);
  }

  /* ── Local Browser Pointer Tracker (matches Program.cs math) ── */
  function createBrowserTracker() {
    let saved = { dpi: 96, sessions: [] };
    try {
      const raw = safeGet(STATE_STORAGE_KEY);
      if (raw) {
        const parsed = JSON.parse(raw);
        if (parsed && typeof parsed === 'object') {
          saved = {
            dpi: clamp(Number(parsed.dpi) || 96, 20, 2000),
            sessions: Array.isArray(parsed.sessions) ? parsed.sessions.slice(0, 100) : [],
          };
        }
      }
    } catch {}

    let current = null;
    let running = true; // Auto-armed on load in browser mode
    let pointer = null;
    let previous = null;
    let previousVelocity = null;
    let lastTs = performance.now();
    let lastCheckpoint = performance.now();
    let telemetry = [];
    let sequence = 0;

    function persist() {
      const toSave = {
        dpi: saved.dpi,
        sessions: saved.sessions.slice(0, 100).map((s) => ({
          id: s.id,
          started: s.started,
          pixels: s.pixels,
          seconds: s.seconds,
          samples: s.samples,
          dpi: s.dpi,
          movingSeconds: s.movingSeconds || 0,
          maxSpeed: s.maxSpeed || 0,
          maxStep: s.maxStep || 0,
          histogram: Array.isArray(s.histogram) ? s.histogram : Array(8).fill(0),
          directions: Array.isArray(s.directions) ? s.directions : Array(8).fill(0),
        })),
      };
      safeSet(STATE_STORAGE_KEY, JSON.stringify(toSave));
    }

    function ensureSession() {
      if (!current) {
        const maxId = saved.sessions.reduce((m, s) => Math.max(m, Number(s.id) || 0), 0);
        current = {
          id: maxId + 1,
          started: new Date().toISOString(),
          pixels: 0,
          seconds: 0,
          samples: 0,
          dpi: saved.dpi,
          movingSeconds: 0,
          maxSpeed: 0,
          maxStep: 0,
          histogram: Array(8).fill(0),
          directions: Array(8).fill(0),
        };
        saved.sessions.unshift(current);
        if (saved.sessions.length > 100) saved.sessions.length = 100;
      }
    }

    function command(cmd, dpiArg) {
      if (cmd === 'start') {
        ensureSession();
        if (!running) {
          previous = null;
          previousVelocity = null;
          lastTs = performance.now();
        }
        running = true;
      } else if (cmd === 'pause') {
        running = false;
        previous = null;
        previousVelocity = null;
      } else if (cmd === 'new') {
        running = false;
        previous = null;
        previousVelocity = null;
        current = null;
        telemetry = [];
      } else if (cmd === 'dpi') {
        const num = Number(dpiArg);
        if (!Number.isFinite(num) || num < 20 || num > 2000) {
          throw Error('Enter screen PPI between 20 and 2000.');
        }
        saved.dpi = num;
        if (current) current.dpi = num;
      }
      persist();
      return snapshot();
    }

    function onPointer(ev) {
      const x = Math.round(ev.clientX);
      const y = Math.round(ev.clientY);
      pointer = { x, y };
      if (activeMode === 'browser' && running && !current) {
        ensureSession();
        previous = { x, y };
        previousVelocity = null;
        lastTs = performance.now();
      }
    }

    window.addEventListener('pointermove', onPointer, { passive: true });
    window.addEventListener('mousemove', onPointer, { passive: true });
    document.addEventListener('visibilitychange', () => {
      if (document.hidden) {
        previous = null;
        previousVelocity = null;
      }
    });

    function tick() {
      const now = performance.now();
      const elapsed = (now - lastTs) / 1000;
      lastTs = now;
      if (activeMode !== 'browser' || !running || !current || document.hidden || !pointer) {
        if (!running || document.hidden) {
          previous = null;
          previousVelocity = null;
        }
        return;
      }
      if (previous && elapsed > 0 && elapsed < 1) {
        const dx = pointer.x - previous.x;
        const dy = pointer.y - previous.y;
        const distance = Math.hypot(dx, dy);
        current.pixels += distance;
        current.seconds += elapsed;
        const speed = distance / elapsed;
        const vx = dx / elapsed;
        const vy = -dy / elapsed;
        let ax = null;
        let ay = null;
        if (previousVelocity) {
          const mid = (elapsed + previousVelocity.interval) / 2;
          if (mid > 0) {
            ax = (vx - previousVelocity.x) / mid;
            ay = (vy - previousVelocity.y) / mid;
          }
        }
        previousVelocity = { x: vx, y: vy, interval: elapsed };
        current.maxSpeed = Math.max(current.maxSpeed, speed);
        current.maxStep = Math.max(current.maxStep, distance);
        const bucket = distance === 0 ? 0 : distance < 2 ? 1 : distance < 5 ? 2 : distance < 10 ? 3 : distance < 25 ? 4 : distance < 50 ? 5 : distance < 100 ? 6 : 7;
        current.histogram[bucket]++;
        if (distance > 0) {
          current.samples++;
          current.movingSeconds += elapsed;
          const dir = (Math.round(Math.atan2(dy, dx) / (Math.PI / 4)) + 8) % 8;
          current.directions[dir]++;
        }
        telemetry.push({ sequence: ++sequence, timestamp: current.seconds, x: pointer.x, y: pointer.y, dx, dy, distance, interval: elapsed, speed, ax, ay });
        if (telemetry.length > 240) telemetry.shift();
      } else {
        previousVelocity = null;
      }
      previous = { x: pointer.x, y: pointer.y };
      if (now - lastCheckpoint >= 5000) {
        persist();
        lastCheckpoint = now;
      }
    }

    function snapshot() {
      const lifetime = saved.sessions.reduce((acc, s) => acc + (Number(s.pixels) || 0), 0);
      return {
        running,
        pixels: current ? current.pixels : 0,
        seconds: current ? current.seconds : 0,
        samples: current ? current.samples : 0,
        dpi: saved.dpi,
        session_id: current ? current.id : null,
        error: null,
        history: saved.sessions.slice(0, 100).map((s) => ({
          id: s.id,
          started: s.started,
          pixels: s.pixels,
          seconds: s.seconds,
          samples: s.samples,
          dpi: s.dpi,
        })),
        lifetime_pixels: lifetime,
        telemetry: telemetry.slice(),
        histogram: current ? current.histogram.slice() : Array(8).fill(0),
        directions: current ? current.directions.slice() : Array(8).fill(0),
        moving_seconds: current ? current.movingSeconds : 0,
        max_speed: current ? current.maxSpeed : 0,
        max_step: current ? current.maxStep : 0,
        profile: 'WEB-HUD',
      };
    }

    return { command, tick, snapshot };
  }

  function exportCsv(historyRows) {
    const rows = Array.isArray(historyRows) ? historyRows : [];
    const lines = ['id,started,pixels,seconds,samples,dpi'];
    for (const s of rows) {
      lines.push(`${s.id},${s.started},${s.pixels},${s.seconds},${s.samples},${s.dpi}`);
    }
    const blob = new Blob([lines.join('\r\n') + '\r\n'], { type: 'text/csv;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'mousetrail-sessions.csv';
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  /* ── Incoming Stream Receiver (SSE / WS / HTTP / postMessage) ── */
  const browserTracker = createBrowserTracker();
  let eventSource = null;
  let webSocket = null;
  let customPollTimer = null;
  let relayFallbackTimer = null;
  let activeChannel = '';
  let lastStreamUpdatedAt = 0;

  function stopStreamConnections() {
    if (eventSource) {
      eventSource.close();
      eventSource = null;
    }
    if (webSocket) {
      webSocket.close();
      webSocket = null;
    }
    if (customPollTimer) {
      clearInterval(customPollTimer);
      customPollTimer = null;
    }
    if (relayFallbackTimer) {
      clearInterval(relayFallbackTimer);
      relayFallbackTimer = null;
    }
  }

  function emptyStreamSnapshot(label) {
    return {
      running: false,
      pixels: 0,
      seconds: 0,
      samples: 0,
      dpi: 96,
      session_id: null,
      error: null,
      history: [],
      lifetime_pixels: 0,
      telemetry: [],
      histogram: Array(8).fill(0),
      directions: Array(8).fill(0),
      moving_seconds: 0,
      max_speed: 0,
      max_step: 0,
      profile: label || 'STREAM',
    };
  }

  function updateSourceUi() {
    const isBrowser = activeMode === 'browser';
    $('mode-browser-btn').setAttribute('aria-pressed', String(isBrowser));
    $('mode-relay-btn').setAttribute('aria-pressed', String(activeMode === 'relay'));
    if (isBrowser) {
      $('protocol-sub').textContent = 'Unit Protocol: MT-WEB // 20 Hz Live';
      $('footer-mode').textContent = 'Live browser pointer telemetry · 50 ms sampling · Supports incoming desktop data streams via HTTPS relay';
    } else if (activeMode === 'relay') {
      $('protocol-sub').textContent = `Unit Protocol: MT-RELAY // CH ${activeChannel ? activeChannel.slice(0, 8) : 'NONE'}`;
      $('footer-mode').textContent = 'Receiving live incoming telemetry stream via HTTPS relay (read-only view)';
    } else {
      $('protocol-sub').textContent = 'Unit Protocol: MT-CUSTOM // External Feed';
      $('footer-mode').textContent = 'Receiving incoming telemetry stream from custom endpoint (read-only view)';
    }
  }

  function applyIncomingSnapshot(data) {
    if (!data || typeof data !== 'object') return;
    const snap = data.snapshot && typeof data.snapshot === 'object' ? data.snapshot : data;
    hasStreamData = true;
    connected = true;
    lastStreamUpdatedAt = Date.now();
    render(snap);
  }

  function switchToBrowser() {
    stopStreamConnections();
    activeMode = 'browser';
    hasStreamData = false;
    connected = true;
    initialized = false;
    lastHistorySig = '';
    updateSourceUi();
    setNotice('', false, 0);
    render(browserTracker.snapshot());
  }

  function startRelayPollingFallback(channelId) {
    if (relayFallbackTimer) return;
    relayFallbackTimer = setInterval(async () => {
      if (activeMode !== 'relay' || activeChannel !== channelId) return;
      try {
        const res = await fetch(apiUrl(`/api/stream/latest?channel=${encodeURIComponent(channelId)}`));
        if (!res.ok) return;
        const body = await res.json();
        connected = true;
        if (body.snapshot) applyIncomingSnapshot(body.snapshot);
      } catch {}
    }, 1000);
  }

  function connectRelayStream(channelId) {
    const clean = String(channelId || '').trim().toLowerCase();
    if (!CHANNEL_RE.test(clean)) {
      setDialogStatus('Enter a valid 20-character lowercase hex Channel ID.', true);
      return false;
    }
    stopStreamConnections();
    activeMode = 'relay';
    activeChannel = clean;
    hasStreamData = false;
    connected = true;
    lastHistorySig = '';
    $('stream-channel-input').value = clean;
    updateSourceUi();
    render(emptyStreamSnapshot('STREAM'), { preserveNotice: true });
    setNotice(`Connected to relay channel ${clean.slice(0, 8)}… — awaiting incoming samples.`, false, 0);
    setDialogStatus(`Subscribed to live channel ${clean}.`, false);

    if (typeof EventSource !== 'undefined') {
      const es = new EventSource(apiUrl(`/api/stream?channel=${encodeURIComponent(clean)}`));
      eventSource = es;
      es.addEventListener('connected', () => {
        if (activeMode !== 'relay' || eventSource !== es) return;
        connected = true;
        if (!hasStreamData) render(emptyStreamSnapshot('STREAM'), { preserveNotice: true });
      });
      es.addEventListener('snapshot', (ev) => {
        if (activeMode !== 'relay' || eventSource !== es) return;
        try {
          applyIncomingSnapshot(JSON.parse(ev.data));
        } catch {}
      });
      es.onerror = () => {
        if (activeMode !== 'relay' || eventSource !== es) return;
        startRelayPollingFallback(clean);
      };
    } else {
      startRelayPollingFallback(clean);
    }

    // Also pull latest immediately in case a snapshot arrived right before SSE opened
    fetch(apiUrl(`/api/stream/latest?channel=${encodeURIComponent(clean)}`))
      .then((r) => (r.ok ? r.json() : null))
      .then((body) => {
        if (body && body.snapshot && activeMode === 'relay' && activeChannel === clean) {
          applyIncomingSnapshot(body.snapshot);
        }
      })
      .catch(() => {});

    return true;
  }

  function connectCustomStream(urlStr, transport, tokenVal) {
    const cleanUrl = String(urlStr || '').trim();
    if (!cleanUrl) {
      setDialogStatus('Enter a valid SSE, WebSocket, or HTTP JSON endpoint URL.', true);
      return;
    }
    let parsed;
    try {
      parsed = new URL(cleanUrl);
    } catch {
      setDialogStatus('Invalid endpoint URL format.', true);
      return;
    }

    stopStreamConnections();
    activeMode = 'custom';
    activeChannel = '';
    hasStreamData = false;
    connected = true;
    lastHistorySig = '';
    updateSourceUi();
    render(emptyStreamSnapshot('CUSTOM'), { preserveNotice: true });

    let mode = transport || 'auto';
    if (mode === 'auto') {
      if (parsed.protocol === 'ws:' || parsed.protocol === 'wss:') mode = 'ws';
      else if (/stream|events|sse/i.test(parsed.pathname)) mode = 'sse';
      else mode = 'http';
    }

    const blockedLocal = window.isSecureContext && /^(127\.0\.0\.1|localhost|\[::1\])$/i.test(parsed.hostname) && parsed.protocol === 'http:';
    if (blockedLocal) {
      setNotice('Note: browsers block http://127.0.0.1 inside HTTPS Google Sites iframes. Use the HTTPS Relay if direct loopback access fails.', true, 0);
    } else {
      setNotice(`Connecting to custom ${mode.toUpperCase()} endpoint…`, false, 0);
    }
    setDialogStatus(`Connecting via ${mode.toUpperCase()} to ${parsed.host}…`, false);

    if (mode === 'ws') {
      try {
        const ws = new WebSocket(cleanUrl);
        webSocket = ws;
        ws.onopen = () => {
          connected = true;
          setDialogStatus('WebSocket connected.', false);
        };
        ws.onmessage = (ev) => {
          try { applyIncomingSnapshot(JSON.parse(ev.data)); } catch {}
        };
        ws.onerror = () => {
          connected = false;
          setNotice('WebSocket stream error. Verify CORS/TLS or use the HTTPS Relay.', true, 0);
          if (lastSnapshot) renderDiagnostics(lastSnapshot, 0, false);
        };
        ws.onclose = () => {
          if (webSocket === ws && activeMode === 'custom') {
            connected = false;
            setStatus('error', 'Disconnected');
            if (lastSnapshot) renderDiagnostics(lastSnapshot, 0, false);
          }
        };
      } catch (e) {
        setDialogStatus(e.message || 'Unable to open WebSocket.', true);
      }
      return;
    }

    if (mode === 'sse') {
      const es = new EventSource(cleanUrl);
      eventSource = es;
      es.onmessage = (ev) => {
        try { applyIncomingSnapshot(JSON.parse(ev.data)); } catch {}
      };
      es.addEventListener('snapshot', (ev) => {
        try { applyIncomingSnapshot(JSON.parse(ev.data)); } catch {}
      });
      es.onerror = () => {
        if (eventSource === es) {
          connected = false;
          setNotice('SSE endpoint unreachable (check CORS or HTTPS Relay).', true, 0);
          if (lastSnapshot) renderDiagnostics(lastSnapshot, 0, false);
        }
      };
      return;
    }

    // HTTP JSON polling
    const headers = {};
    if (tokenVal) headers['X-MouseTrail-Token'] = tokenVal;
    const pollOnce = async () => {
      try {
        const res = await fetch(cleanUrl, { headers });
        if (!res.ok) throw Error(`HTTP ${res.status}`);
        applyIncomingSnapshot(await res.json());
      } catch {
        connected = false;
        setStatus('error', 'Disconnected');
        setNotice('Unable to fetch custom endpoint. In Google Sites iframes, localhost HTTP requests are blocked — use the HTTPS Relay instead.', true, 0);
        if (lastSnapshot) renderDiagnostics(lastSnapshot, 0, false);
      }
    };
    pollOnce();
    customPollTimer = setInterval(pollOnce, 300);
  }

  window.addEventListener('message', (event) => {
    const msg = event.data;
    if (msg && msg.type === 'mousetrail:snapshot' && msg.snapshot) {
      if (activeMode === 'browser') {
        stopStreamConnections();
        activeMode = 'custom';
        updateSourceUi();
      }
      applyIncomingSnapshot(msg.snapshot);
    }
  });

  /* ── Stream Key Generation & Test Pulse ───────────────────── */
  let currentRelayCreds = { streamKey: '', channelId: '' };

  function setDialogStatus(msg, isAlert) {
    const el = $('stream-dialog-status');
    if (!el) return;
    el.textContent = msg || '';
    if (isAlert) el.dataset.level = 'alert';
    else delete el.dataset.level;
  }

  async function deriveChannelLocally(streamKey) {
    if (window.crypto && window.crypto.subtle) {
      const enc = new TextEncoder().encode(`mousetrail-channel-v1:${streamKey}`);
      const digest = await window.crypto.subtle.digest('SHA-256', enc);
      const bytes = new Uint8Array(digest);
      return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('').slice(0, 20);
    }
    const res = await fetch(apiUrl('/api/channel/derive'), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ streamKey }),
    });
    if (!res.ok) throw Error('Could not derive channel ID.');
    const body = await res.json();
    return body.channelId;
  }

  function populateRelayOutputs(streamKey, channelId) {
    currentRelayCreds = { streamKey, channelId };
    safeSet(RELAY_STORAGE_KEY, JSON.stringify(currentRelayCreds));
    const origin = displayOrigin() || 'https://YOUR-CLOUD-RUN-URL';
    $('out-channel-id').value = channelId;
    $('out-stream-key').value = streamKey;
    $('out-embed-url').value = `${origin}/?source=stream&channel=${channelId}&embed=1`;
    $('out-ps-cmd').value = `powershell.exe -NoProfile -ExecutionPolicy Bypass -File .\\deploy\\Stream-MouseTrail.ps1 -RelayUrl "${origin}" -StreamKey "${streamKey}"`;
    $('stream-channel-input').value = channelId;
    $('relay-secrets').hidden = false;
  }

  async function generateStreamKey() {
    const bytes = new Uint8Array(16);
    crypto.getRandomValues(bytes);
    const streamKey = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
    const channelId = await deriveChannelLocally(streamKey);
    populateRelayOutputs(streamKey, channelId);
    setDialogStatus(`Generated new Stream Key. Channel ID: ${channelId}`, false);
    return { streamKey, channelId };
  }

  try {
    const savedCreds = safeGet(RELAY_STORAGE_KEY);
    if (savedCreds) {
      const parsed = JSON.parse(savedCreds);
      if (parsed && parsed.streamKey && CHANNEL_RE.test(parsed.channelId)) {
        populateRelayOutputs(parsed.streamKey, parsed.channelId);
      }
    }
  } catch {}

  let pulsing = false;
  async function sendTestPulse() {
    if (pulsing) return;
    pulsing = true;
    const btn = $('test-pulse-btn');
    btn.disabled = true;
    try {
      let { streamKey, channelId } = currentRelayCreds;
      if (!streamKey || !CHANNEL_RE.test(channelId)) {
        ({ streamKey, channelId } = await generateStreamKey());
      }
      connectRelayStream(channelId);
      setDialogStatus('Sending 12 live test samples through the relay…', false);
      const samples = [];
      const histogram = Array(8).fill(0);
      const directions = Array(8).fill(0);
      let pixels = 0;
      let maxSpeed = 0;
      let maxStep = 0;
      let prev = null;
      let prevVel = null;
      for (let i = 0; i < 12; i++) {
        const angle = (i / 11) * Math.PI * 1.85;
        const x = Math.round(960 + Math.cos(angle) * 280);
        const y = Math.round(540 + Math.sin(angle * 1.3) * 160);
        const dt = 0.08;
        let dx = 0;
        let dy = 0;
        let dist = 0;
        let speed = 0;
        let ax = null;
        let ay = null;
        if (prev) {
          dx = x - prev.x;
          dy = y - prev.y;
          dist = Math.hypot(dx, dy);
          speed = dist / dt;
          const vx = dx / dt;
          const vy = -dy / dt;
          if (prevVel) {
            ax = (vx - prevVel.x) / dt;
            ay = (vy - prevVel.y) / dt;
          }
          prevVel = { x: vx, y: vy };
          pixels += dist;
          maxSpeed = Math.max(maxSpeed, speed);
          maxStep = Math.max(maxStep, dist);
          const b = dist === 0 ? 0 : dist < 2 ? 1 : dist < 5 ? 2 : dist < 10 ? 3 : dist < 25 ? 4 : dist < 50 ? 5 : dist < 100 ? 6 : 7;
          histogram[b]++;
          if (dist > 0) {
            const dir = (Math.round(Math.atan2(dy, dx) / (Math.PI / 4)) + 8) % 8;
            directions[dir]++;
          }
        }
        prev = { x, y };
        const sec = (i + 1) * dt;
        samples.push({ sequence: i + 1, timestamp: sec, x, y, dx, dy, distance: dist, interval: dt, speed, ax, ay });
        const payload = {
          running: true,
          pixels,
          seconds: sec,
          samples: i,
          dpi: 96,
          session_id: 1,
          error: null,
          history: [{ id: 1, started: new Date().toISOString(), pixels, seconds: sec, samples: i, dpi: 96 }],
          lifetime_pixels: pixels,
          telemetry: samples,
          histogram,
          directions,
          moving_seconds: sec,
          max_speed: maxSpeed,
          max_step: maxStep,
          profile: 'TEST-PULSE',
        };
        const res = await fetch(apiUrl('/api/ingest'), {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'X-Stream-Key': streamKey,
          },
          body: JSON.stringify(payload),
        });
        if (!res.ok) throw Error(`Relay ingest failed (HTTP ${res.status}).`);
        await new Promise((r) => setTimeout(r, 90));
      }
      setDialogStatus(`Test pulse complete — 12 samples delivered to channel ${channelId}.`, false);
    } catch (e) {
      setDialogStatus(e.message || 'Test pulse failed.', true);
    } finally {
      pulsing = false;
      btn.disabled = false;
    }
  }

  /* ── Main UI Controls ─────────────────────────────────────── */
  $('start').addEventListener('click', () => {
    if (activeMode !== 'browser') return;
    render(browserTracker.command('start'));
  });
  $('pause').addEventListener('click', () => {
    if (activeMode !== 'browser') return;
    render(browserTracker.command('pause'));
  });
  $('new').addEventListener('click', () => {
    if (activeMode !== 'browser') return;
    render(browserTracker.command('new'));
  });
  $('calibration').addEventListener('submit', (e) => {
    e.preventDefault();
    if (activeMode !== 'browser') return;
    try {
      render(browserTracker.command('dpi', $('dpi').value));
      setNotice('Calibration saved in this browser.', false, 3000);
    } catch (err) {
      setNotice(err.message, true, 5000);
    }
  });
  $('export').addEventListener('click', () => {
    const rows = lastSnapshot && Array.isArray(lastSnapshot.history) ? lastSnapshot.history : browserTracker.snapshot().history;
    exportCsv(rows);
  });

  $('mode-browser-btn').addEventListener('click', () => {
    switchToBrowser();
    setDialogStatus('Switched to live browser pointer tracking.', false);
  });
  $('mode-relay-btn').addEventListener('click', () => {
    const candidate = $('stream-channel-input').value.trim() || currentRelayCreds.channelId;
    if (candidate) connectRelayStream(candidate);
    else setDialogStatus('Enter a Channel ID or click Generate Stream Key first.', true);
  });
  $('connect-relay-btn').addEventListener('click', () => {
    connectRelayStream($('stream-channel-input').value);
  });
  $('gen-key-btn').addEventListener('click', () => {
    generateStreamKey().catch((e) => setDialogStatus(e.message, true));
  });
  $('test-pulse-btn').addEventListener('click', () => {
    sendTestPulse();
  });
  $('connect-custom-btn').addEventListener('click', () => {
    connectCustomStream($('custom-url-input').value, $('custom-transport').value, $('custom-token-input').value.trim());
  });

  /* ── Modern Web Guidance: Native <dialog> & Copy Fallbacks ── */
  const streamDialog = $('stream-dialog');
  if (streamDialog && !('commandForElement' in HTMLButtonElement.prototype)) {
    document.querySelectorAll('button[command="show-modal"]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const target = document.getElementById(btn.getAttribute('commandfor'));
        if (target && typeof target.showModal === 'function') target.showModal();
      });
    });
  }
  if (streamDialog && !('closedBy' in HTMLDialogElement.prototype)) {
    const outside = (e, dialog) => {
      const r = dialog.getBoundingClientRect();
      return e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom;
    };
    let pressedOutside = false;
    streamDialog.addEventListener('pointerdown', (e) => { pressedOutside = outside(e, streamDialog); });
    streamDialog.addEventListener('pointerup', (e) => {
      if (pressedOutside && outside(e, streamDialog)) streamDialog.close();
    });
  }

  const copyTimers = new WeakMap();
  let lastCopyAnnouncement = '';

  function legacyCopy(text) {
    const previousFocus = document.activeElement;
    const field = Object.assign(document.createElement('textarea'), { value: text });
    field.setAttribute('readonly', '');
    field.style.cssText = 'position:fixed;inset-block-start:0;opacity:0';
    document.body.append(field);
    field.select();
    try {
      return document.execCommand('copy');
    } finally {
      field.remove();
      previousFocus?.focus?.({ preventScroll: true });
    }
  }

  function reportCopy(button, ok) {
    const tip = button.nextElementSibling;
    if (!tip) return;
    clearTimeout(copyTimers.get(button));
    button.removeAttribute('data-copied');
    button.removeAttribute('data-failed');
    let message = ok ? 'Copied' : 'Copy failed';
    if (message === lastCopyAnnouncement) message += '\u00A0';
    lastCopyAnnouncement = message;
    tip.textContent = '';
    void button.offsetWidth;
    button.setAttribute(ok ? 'data-copied' : 'data-failed', '');
    requestAnimationFrame(() => { tip.textContent = message; });
    copyTimers.set(button, setTimeout(() => {
      button.removeAttribute('data-copied');
      button.removeAttribute('data-failed');
      tip.textContent = '';
    }, 2000));
  }

  async function performCopy(button, target) {
    const text = target.matches('input, textarea') ? target.value : target.innerText.trim();
    if (!text) return;
    try {
      await navigator.clipboard.writeText(text);
      reportCopy(button, true);
    } catch {
      reportCopy(button, legacyCopy(text));
    }
  }

  if ('CommandEvent' in window) {
    document.addEventListener('command', (event) => {
      if (event.command === '--copy') performCopy(event.source, event.target);
    }, true);
  } else {
    document.addEventListener('click', (event) => {
      if (event.defaultPrevented) return;
      const button = event.target.closest('button[command="--copy"]');
      if (!button) return;
      const target = document.getElementById(button.getAttribute('commandfor'));
      if (target) performCopy(button, target);
    });
  }

  /* ── Boot Loop (50 ms sampler + 250 ms browser HUD render) ── */
  setInterval(() => {
    browserTracker.tick();
  }, 50);

  setInterval(() => {
    if (activeMode === 'browser') {
      render(browserTracker.snapshot());
    }
  }, 250);

  const initSource = urlParams.get('source');
  const initChannel = urlParams.get('channel') || '';
  if (initSource === 'stream' && CHANNEL_RE.test(initChannel.trim().toLowerCase())) {
    connectRelayStream(initChannel);
  } else {
    switchToBrowser();
  }
})();
