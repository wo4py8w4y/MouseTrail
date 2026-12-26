import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const PUBLIC_DIR = path.join(__dirname, 'public');

const MAX_CHANNELS = 500;
const MAX_SUBSCRIBERS_PER_CHANNEL = 100;
const STALE_CHANNEL_MS = 30 * 60 * 1000;
const HEARTBEAT_MS = 20 * 1000;
const MAX_INGEST_BYTES = 262144; // 256 KiB
const MAX_DERIVE_BYTES = 4096;   // 4 KiB
const CHANNEL_RE = /^[a-f0-9]{20}$/;

const CSP_HEADER = [
  "default-src 'self'",
  "script-src 'self' 'unsafe-inline'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data:",
  "connect-src 'self' http://127.0.0.1:* http://localhost:* https: ws: wss:",
  'frame-ancestors *',
].join('; ') + ';';

const STATIC_ROUTES = new Map([
  ['/', { file: 'index.html', type: 'text/html; charset=utf-8', cache: 'no-cache' }],
  ['/index.html', { file: 'index.html', type: 'text/html; charset=utf-8', cache: 'no-cache' }],
  ['/hud.css', { file: 'hud.css', type: 'text/css; charset=utf-8', cache: 'no-cache' }],
  ['/telemetry-web.js', { file: 'telemetry-web.js', type: 'text/javascript; charset=utf-8', cache: 'no-cache' }],
  ['/manifest.webmanifest', { file: 'manifest.webmanifest', type: 'application/manifest+json; charset=utf-8', cache: 'no-cache' }],
  ['/icon-192.png', { file: 'icon-192.png', type: 'image/png', cache: 'public, max-age=86400' }],
  ['/icon-512.png', { file: 'icon-512.png', type: 'image/png', cache: 'public, max-age=86400' }],
]);

function finiteOr(value, fallback = 0) {
  const n = Number(value);
  return Number.isFinite(n) ? n : fallback;
}

function clamp(value, min, max) {
  return Math.min(max, Math.max(min, value));
}

function nonNeg(value) {
  const n = finiteOr(value, 0);
  return n > 0 ? n : 0;
}

function nonNegInt(value) {
  return Math.max(0, Math.floor(finiteOr(value, 0)));
}

function safeString(value, maxLen) {
  if (typeof value !== 'string') return '';
  return value.replace(/[\u0000-\u001f\u007f]/g, '').trim().slice(0, maxLen);
}

export function deriveChannelId(streamKey) {
  if (typeof streamKey !== 'string') return null;
  const trimmed = streamKey.trim();
  if (trimmed.length < 16 || trimmed.length > 128 || /\s/.test(trimmed)) {
    return null;
  }
  return crypto
    .createHash('sha256')
    .update(`mousetrail-channel-v1:${trimmed}`)
    .digest('hex')
    .slice(0, 20);
}

function normalizeArray8(arr) {
  const out = new Array(8).fill(0);
  if (!Array.isArray(arr)) return out;
  for (let i = 0; i < 8; i++) {
    out[i] = nonNegInt(arr[i]);
  }
  return out;
}

export function sanitizeSnapshot(raw) {
  const src = raw && typeof raw === 'object' ? raw : {};
  const dpi = clamp(finiteOr(src.dpi, 96), 20, 2000);

  const rawTelemetry = Array.isArray(src.telemetry) ? src.telemetry.slice(-240) : [];
  const telemetry = [];
  for (const item of rawTelemetry) {
    if (!item || typeof item !== 'object') continue;
    const axVal = item.ax === null || item.ax === undefined ? null : finiteOr(item.ax, NaN);
    const ayVal = item.ay === null || item.ay === undefined ? null : finiteOr(item.ay, NaN);
    telemetry.push({
      sequence: nonNegInt(item.sequence),
      timestamp: nonNeg(item.timestamp),
      x: Math.round(finiteOr(item.x, 0)),
      y: Math.round(finiteOr(item.y, 0)),
      dx: finiteOr(item.dx, 0),
      dy: finiteOr(item.dy, 0),
      distance: nonNeg(item.distance),
      interval: nonNeg(item.interval),
      speed: nonNeg(item.speed),
      ax: axVal !== null && Number.isFinite(axVal) ? axVal : null,
      ay: ayVal !== null && Number.isFinite(ayVal) ? ayVal : null,
    });
  }

  const rawHistory = Array.isArray(src.history) ? src.history.slice(0, 100) : [];
  const history = [];
  for (const row of rawHistory) {
    if (!row || typeof row !== 'object') continue;
    const startedRaw = typeof row.started === 'string' ? row.started : '';
    const startedDate = startedRaw ? Date.parse(startedRaw) : NaN;
    history.push({
      id: nonNegInt(row.id) || 1,
      started: Number.isFinite(startedDate) ? new Date(startedDate).toISOString() : new Date().toISOString(),
      pixels: nonNeg(row.pixels),
      seconds: nonNeg(row.seconds),
      samples: nonNegInt(row.samples),
      dpi: clamp(finiteOr(row.dpi, dpi), 20, 2000),
    });
  }

  const errorStr = src.error === null || src.error === undefined ? null : (safeString(String(src.error), 200) || null);
  const pixels = nonNeg(src.pixels);
  const lifetimePixels = Math.max(pixels, nonNeg(src.lifetime_pixels));
  const sessionId = src.session_id === null || src.session_id === undefined
    ? null
    : (nonNegInt(src.session_id) || null);

  const snapshot = {
    running: Boolean(src.running),
    pixels,
    seconds: nonNeg(src.seconds),
    samples: nonNegInt(src.samples),
    dpi,
    session_id: sessionId,
    error: errorStr,
    history,
    lifetime_pixels: lifetimePixels,
    telemetry,
    histogram: normalizeArray8(src.histogram),
    directions: normalizeArray8(src.directions),
    moving_seconds: nonNeg(src.moving_seconds),
    max_speed: nonNeg(src.max_speed),
    max_step: nonNeg(src.max_step),
  };

  const profile = safeString(src.profile, 32);
  if (profile) snapshot.profile = profile;
  const sourceLabel = safeString(src.source_label, 48);
  if (sourceLabel) snapshot.source_label = sourceLabel;

  return snapshot;
}

class RawPointTracker {
  constructor() {
    this.dpi = 96;
    this.sessions = [];
    this.current = null;
    this.previous = null;
    this.previousVelocity = null;
    this.lastTsMs = null;
    this.telemetry = [];
    this.sequence = 0;
    this.profile = 'STREAM';
  }

  step(payload) {
    const nowMs = Date.now();
    if (payload.dpi !== undefined) {
      const nextDpi = clamp(finiteOr(payload.dpi, this.dpi), 20, 2000);
      this.dpi = nextDpi;
      if (this.current) this.current.dpi = nextDpi;
    }
    if (payload.profile !== undefined) {
      const cleanProfile = safeString(payload.profile, 32);
      if (cleanProfile) this.profile = cleanProfile;
    }

    if (payload.reset) {
      this.current = null;
      this.previous = null;
      this.previousVelocity = null;
      this.lastTsMs = null;
      this.telemetry = [];
    }

    if (!this.current) {
      const nextId = this.sessions.length ? this.sessions[0].id + 1 : 1;
      this.current = {
        id: nextId,
        started: new Date(nowMs).toISOString(),
        pixels: 0,
        seconds: 0,
        samples: 0,
        dpi: this.dpi,
        moving_seconds: 0,
        max_speed: 0,
        max_step: 0,
        histogram: new Array(8).fill(0),
        directions: new Array(8).fill(0),
      };
      this.sessions.unshift(this.current);
      if (this.sessions.length > 100) this.sessions.length = 100;
    }

    const x = Math.round(finiteOr(payload.x, 0));
    const y = Math.round(finiteOr(payload.y, 0));
    const elapsed = this.lastTsMs === null ? 0.05 : (nowMs - this.lastTsMs) / 1000;
    this.lastTsMs = nowMs;

    if (this.previous && elapsed > 0 && elapsed < 1) {
      const dx = x - this.previous.x;
      const dy = y - this.previous.y;
      const distance = Math.hypot(dx, dy);
      this.current.pixels += distance;
      this.current.seconds += elapsed;
      const speed = distance / elapsed;
      const vx = dx / elapsed;
      const vy = -dy / elapsed;
      let ax = null;
      let ay = null;
      if (this.previousVelocity) {
        const midpointInterval = (elapsed + this.previousVelocity.interval) / 2;
        if (midpointInterval > 0) {
          ax = (vx - this.previousVelocity.x) / midpointInterval;
          ay = (vy - this.previousVelocity.y) / midpointInterval;
        }
      }
      this.previousVelocity = { x: vx, y: vy, interval: elapsed };
      this.current.max_speed = Math.max(this.current.max_speed, speed);
      this.current.max_step = Math.max(this.current.max_step, distance);
      const bucket = distance === 0 ? 0
        : distance < 2 ? 1
        : distance < 5 ? 2
        : distance < 10 ? 3
        : distance < 25 ? 4
        : distance < 50 ? 5
        : distance < 100 ? 6
        : 7;
      this.current.histogram[bucket]++;
      if (distance > 0) {
        this.current.samples++;
        this.current.moving_seconds += elapsed;
        const direction = (Math.round(Math.atan2(dy, dx) / (Math.PI / 4)) + 8) % 8;
        this.current.directions[direction]++;
      }
      this.telemetry.push({
        sequence: ++this.sequence,
        timestamp: this.current.seconds,
        x,
        y,
        dx,
        dy,
        distance,
        interval: elapsed,
        speed,
        ax,
        ay,
      });
      if (this.telemetry.length > 240) {
        this.telemetry.shift();
      }
    } else {
      this.previousVelocity = null;
    }

    this.previous = { x, y };

    const lifetimePixels = this.sessions.reduce((sum, s) => sum + s.pixels, 0);
    return sanitizeSnapshot({
      running: true,
      pixels: this.current.pixels,
      seconds: this.current.seconds,
      samples: this.current.samples,
      dpi: this.dpi,
      session_id: this.current.id,
      error: null,
      history: this.sessions.map((s) => ({
        id: s.id,
        started: s.started,
        pixels: s.pixels,
        seconds: s.seconds,
        samples: s.samples,
        dpi: s.dpi,
      })),
      lifetime_pixels: lifetimePixels,
      telemetry: this.telemetry,
      histogram: this.current.histogram,
      directions: this.current.directions,
      moving_seconds: this.current.moving_seconds,
      max_speed: this.current.max_speed,
      max_step: this.current.max_step,
      profile: this.profile,
      source_label: safeString(payload.source_label, 48) || 'Raw Point Stream',
    });
  }
}

function setSecurityHeaders(res) {
  res.setHeader('Content-Security-Policy', CSP_HEADER);
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'no-referrer');
}

function setCorsHeaders(res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization, X-Stream-Key');
}

function sendJson(res, statusCode, data, includeCors = true) {
  if (includeCors) setCorsHeaders(res);
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store');
  res.writeHead(statusCode);
  res.end(JSON.stringify(data));
}

function readBody(req, maxBytes) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    let settled = false;
    req.on('data', (chunk) => {
      if (settled) return;
      size += chunk.length;
      if (size > maxBytes) {
        settled = true;
        const err = new Error('Payload too large.');
        err.statusCode = 413;
        reject(err);
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      if (settled) return;
      settled = true;
      resolve(Buffer.concat(chunks).toString('utf8'));
    });
    req.on('error', (err) => {
      if (settled) return;
      settled = true;
      reject(err);
    });
  });
}

function extractStreamKey(req) {
  const headerKey = req.headers['x-stream-key'];
  if (typeof headerKey === 'string' && headerKey.trim()) {
    return headerKey.trim();
  }
  const auth = req.headers.authorization;
  if (typeof auth === 'string' && /^Bearer\s+/i.test(auth)) {
    return auth.replace(/^Bearer\s+/i, '').trim();
  }
  return '';
}

function isRawPointPayload(body) {
  return (
    body &&
    typeof body === 'object' &&
    body.telemetry === undefined &&
    body.pixels === undefined &&
    body.x !== undefined &&
    body.y !== undefined &&
    Number.isFinite(Number(body.x)) &&
    Number.isFinite(Number(body.y))
  );
}

export function createServer() {
  const channels = new Map();

  function evictStale(now = Date.now()) {
    for (const [id, entry] of channels.entries()) {
      if (entry.subscribers.size === 0 && now - entry.updatedAt > STALE_CHANNEL_MS) {
        channels.delete(id);
      }
    }
    if (channels.size > MAX_CHANNELS) {
      const candidates = [...channels.entries()]
        .filter(([, entry]) => entry.subscribers.size === 0)
        .sort((a, b) => a[1].updatedAt - b[1].updatedAt);
      for (const [id] of candidates) {
        if (channels.size <= MAX_CHANNELS) break;
        channels.delete(id);
      }
    }
  }

  function getOrCreateChannel(channelId) {
    let entry = channels.get(channelId);
    if (!entry) {
      evictStale();
      if (channels.size >= MAX_CHANNELS) {
        return null;
      }
      entry = {
        snapshot: null,
        updatedAt: Date.now(),
        ingestCount: 0,
        subscribers: new Set(),
        rawTracker: null,
      };
      channels.set(channelId, entry);
    }
    return entry;
  }

  function countSubscribers() {
    let total = 0;
    for (const entry of channels.values()) {
      total += entry.subscribers.size;
    }
    return total;
  }

  const sweepTimer = setInterval(() => evictStale(), 5 * 60 * 1000);
  if (typeof sweepTimer.unref === 'function') sweepTimer.unref();

  const server = http.createServer(async (req, res) => {
    const rawUrl = req.url || '/';
    let url;
    try {
      url = new URL(rawUrl, 'http://localhost');
    } catch {
      sendJson(res, 400, { error: 'Invalid request URL.' });
      return;
    }

    const pathname = url.pathname;
    const method = (req.method || 'GET').toUpperCase();

    if (method === 'OPTIONS' && (pathname.startsWith('/api/') || pathname === '/healthz')) {
      setCorsHeaders(res);
      res.writeHead(204);
      res.end();
      return;
    }

    // Health check
    if ((pathname === '/healthz' || pathname === '/api/health') && method === 'GET') {
      sendJson(res, 200, {
        ok: true,
        service: 'mousetrail-web',
        activeChannels: channels.size,
        totalSubscribers: countSubscribers(),
      });
      return;
    }

    // Derive deterministic read-only channel ID from stream key
    if (pathname === '/api/channel/derive' && method === 'POST') {
      let text;
      try {
        text = await readBody(req, MAX_DERIVE_BYTES);
      } catch (err) {
        sendJson(res, err.statusCode || 400, { error: err.message || 'Unable to read body.' });
        return;
      }
      let parsed;
      try {
        parsed = JSON.parse(text);
      } catch {
        sendJson(res, 400, { error: 'Invalid JSON body.' });
        return;
      }
      const channelId = deriveChannelId(parsed?.streamKey);
      if (!channelId) {
        sendJson(res, 400, { error: 'Stream key must be 16–128 non-whitespace characters.' });
        return;
      }
      sendJson(res, 200, { channelId });
      return;
    }

    // Ingest live MouseTrail snapshot or raw pointer point
    if (pathname === '/api/ingest' && method === 'POST') {
      const streamKey = extractStreamKey(req);
      const channelId = deriveChannelId(streamKey);
      if (!channelId) {
        sendJson(res, 401, { error: 'Missing or invalid stream key (16–128 non-whitespace characters).' });
        return;
      }

      let text;
      try {
        text = await readBody(req, MAX_INGEST_BYTES);
      } catch (err) {
        sendJson(res, err.statusCode || 400, { error: err.message || 'Unable to read body.' });
        return;
      }

      let parsed;
      try {
        parsed = JSON.parse(text);
      } catch {
        sendJson(res, 400, { error: 'Invalid JSON payload.' });
        return;
      }

      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        sendJson(res, 400, { error: 'Payload must be a JSON object.' });
        return;
      }

      const entry = getOrCreateChannel(channelId);
      if (!entry) {
        sendJson(res, 503, { error: 'Relay channel capacity reached. Try again later.' });
        return;
      }

      let snapshot;
      if (isRawPointPayload(parsed)) {
        if (!entry.rawTracker) entry.rawTracker = new RawPointTracker();
        snapshot = entry.rawTracker.step(parsed);
      } else {
        snapshot = sanitizeSnapshot(parsed);
      }

      entry.snapshot = snapshot;
      entry.updatedAt = Date.now();
      entry.ingestCount += 1;

      const eventPayload = `event: snapshot\ndata: ${JSON.stringify(snapshot)}\n\n`;
      for (const clientRes of [...entry.subscribers]) {
        if (clientRes.writableEnded || clientRes.destroyed) {
          entry.subscribers.delete(clientRes);
          continue;
        }
        try {
          clientRes.write(eventPayload);
        } catch {
          entry.subscribers.delete(clientRes);
        }
      }

      sendJson(res, 200, {
        ok: true,
        channelId,
        subscribers: entry.subscribers.size,
        updatedAt: entry.updatedAt,
      });
      return;
    }

    // Latest cached snapshot (polling fallback)
    if (pathname === '/api/stream/latest' && method === 'GET') {
      const channelId = url.searchParams.get('channel') || '';
      if (!CHANNEL_RE.test(channelId)) {
        sendJson(res, 400, { error: 'Invalid channel ID (expected 20 lowercase hex characters).' });
        return;
      }
      const entry = channels.get(channelId);
      sendJson(res, 200, {
        ok: true,
        channelId,
        updatedAt: entry ? entry.updatedAt : null,
        snapshot: entry ? entry.snapshot : null,
      });
      return;
    }

    // Live SSE telemetry stream
    if (pathname === '/api/stream' && method === 'GET') {
      const channelId = url.searchParams.get('channel') || '';
      if (!CHANNEL_RE.test(channelId)) {
        sendJson(res, 400, { error: 'Invalid channel ID (expected 20 lowercase hex characters).' });
        return;
      }
      const entry = getOrCreateChannel(channelId);
      if (!entry) {
        sendJson(res, 503, { error: 'Relay channel capacity reached. Try again later.' });
        return;
      }
      if (entry.subscribers.size >= MAX_SUBSCRIBERS_PER_CHANNEL) {
        sendJson(res, 429, { error: 'Channel subscriber limit reached.' });
        return;
      }

      setCorsHeaders(res);
      res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
      res.setHeader('Cache-Control', 'no-cache, no-transform');
      res.setHeader('Connection', 'keep-alive');
      res.setHeader('X-Accel-Buffering', 'no');
      res.setHeader('X-Content-Type-Options', 'nosniff');
      res.writeHead(200);
      if (typeof res.flushHeaders === 'function') res.flushHeaders();

      entry.subscribers.add(res);
      entry.updatedAt = Math.max(entry.updatedAt, Date.now());

      res.write(`event: connected\ndata: ${JSON.stringify({ channelId, hasSnapshot: Boolean(entry.snapshot) })}\n\n`);
      if (entry.snapshot) {
        res.write(`event: snapshot\ndata: ${JSON.stringify(entry.snapshot)}\n\n`);
      }

      const heartbeat = setInterval(() => {
        if (res.writableEnded || res.destroyed) {
          clearInterval(heartbeat);
          entry.subscribers.delete(res);
          return;
        }
        try {
          res.write(': ping\n\n');
        } catch {
          clearInterval(heartbeat);
          entry.subscribers.delete(res);
        }
      }, HEARTBEAT_MS);
      if (typeof heartbeat.unref === 'function') heartbeat.unref();

      const cleanup = () => {
        clearInterval(heartbeat);
        entry.subscribers.delete(res);
      };
      req.on('close', cleanup);
      res.on('close', cleanup);
      return;
    }

    // Reject unknown /api routes cleanly
    if (pathname.startsWith('/api/')) {
      sendJson(res, 404, { error: 'API endpoint not found.' });
      return;
    }

    // Static assets (strict allowlist prevents traversal)
    if (method === 'GET' || method === 'HEAD') {
      const route = STATIC_ROUTES.get(pathname);
      if (!route) {
        setSecurityHeaders(res);
        res.setHeader('Content-Type', 'text/plain; charset=utf-8');
        res.writeHead(404);
        res.end('Not found');
        return;
      }

      const filePath = path.resolve(PUBLIC_DIR, route.file);
      if (!filePath.startsWith(PUBLIC_DIR + path.sep)) {
        setSecurityHeaders(res);
        res.writeHead(403);
        res.end('Forbidden');
        return;
      }

      fs.readFile(filePath, (err, data) => {
        if (err) {
          setSecurityHeaders(res);
          res.setHeader('Content-Type', 'text/plain; charset=utf-8');
          res.writeHead(err.code === 'ENOENT' ? 404 : 500);
          res.end(err.code === 'ENOENT' ? 'Not found' : 'Internal error');
          return;
        }
        setSecurityHeaders(res);
        res.setHeader('Content-Type', route.type);
        res.setHeader('Cache-Control', route.cache);
        res.setHeader('Content-Length', String(data.length));
        res.writeHead(200);
        if (method === 'HEAD') res.end();
        else res.end(data);
      });
      return;
    }

    setSecurityHeaders(res);
    res.setHeader('Allow', 'GET, HEAD, POST, OPTIONS');
    res.writeHead(405);
    res.end('Method not allowed');
  });

  server.on('close', () => {
    clearInterval(sweepTimer);
    for (const entry of channels.values()) {
      for (const clientRes of entry.subscribers) {
        try { clientRes.end(); } catch {}
      }
      entry.subscribers.clear();
    }
  });

  return server;
}

const isMain = process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;
if (isMain) {
  const port = Number.parseInt(process.env.PORT || '8080', 10) || 8080;
  const host = '0.0.0.0';
  const server = createServer();
  server.listen(port, host, () => {
    console.log(`MouseTrail web HUD & relay listening on http://${host}:${port}`);
  });
}
