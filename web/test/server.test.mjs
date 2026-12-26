import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import { createServer, deriveChannelId } from '../server.js';

let server;
let baseUrl;

before(async () => {
  server = createServer();
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address();
  baseUrl = `http://127.0.0.1:${addr.port}`;
});

after(async () => {
  await new Promise((resolve) => server.close(resolve));
});

describe('MouseTrail Web HUD & Relay Server', () => {
  it('serves static assets with Google Sites iframe CSP and no X-Frame-Options', async () => {
    for (const route of ['/', '/hud.css', '/telemetry-web.js']) {
      const res = await fetch(`${baseUrl}${route}`);
      assert.equal(res.status, 200, `${route} should return 200`);
      assert.equal(res.headers.get('x-frame-options'), null, `${route} must omit X-Frame-Options`);
      const csp = res.headers.get('content-security-policy') || '';
      assert.match(csp, /frame-ancestors \*/, `${route} CSP must allow frame-ancestors *`);
      assert.equal(res.headers.get('x-content-type-options'), 'nosniff');
      await res.arrayBuffer();
    }

    const health = await fetch(`${baseUrl}/healthz`);
    assert.equal(health.status, 200);
    assert.equal(health.headers.get('access-control-allow-origin'), '*');
    const healthJson = await health.json();
    assert.equal(healthJson.ok, true);
    assert.equal(healthJson.service, 'mousetrail-web');

    const preflight = await fetch(`${baseUrl}/api/ingest`, { method: 'OPTIONS' });
    assert.equal(preflight.status, 204);
    assert.equal(preflight.headers.get('access-control-allow-origin'), '*');
    assert.match(preflight.headers.get('access-control-allow-headers') || '', /X-Stream-Key/i);
  });

  it('derives deterministic 20-hex channel IDs and rejects short keys', async () => {
    const key = 'test-stream-key-1234567890';
    const expected = deriveChannelId(key);
    assert.match(expected, /^[a-f0-9]{20}$/);

    const ok1 = await fetch(`${baseUrl}/api/channel/derive`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ streamKey: key }),
    });
    assert.equal(ok1.status, 200);
    assert.equal(ok1.headers.get('access-control-allow-origin'), '*');
    const body1 = await ok1.json();
    assert.equal(body1.channelId, expected);

    const ok2 = await fetch(`${baseUrl}/api/channel/derive`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ streamKey: key }),
    });
    assert.equal((await ok2.json()).channelId, expected);

    const bad = await fetch(`${baseUrl}/api/channel/derive`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ streamKey: 'too-short' }),
    });
    assert.equal(bad.status, 400);
  });

  it('rejects missing/short stream keys, oversized bodies, and invalid JSON on ingest', async () => {
    const noKey = await fetch(`${baseUrl}/api/ingest`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ pixels: 10 }),
    });
    assert.equal(noKey.status, 401);

    const shortKey = await fetch(`${baseUrl}/api/ingest`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Stream-Key': 'short' },
      body: JSON.stringify({ pixels: 10 }),
    });
    assert.equal(shortKey.status, 401);

    const validKey = 'ingest-validation-key-987654';
    const badJson = await fetch(`${baseUrl}/api/ingest`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Stream-Key': validKey },
      body: '{not-valid-json',
    });
    assert.equal(badJson.status, 400);

    const oversized = JSON.stringify({ pad: 'x'.repeat(270 * 1024) });
    const tooLarge = await fetch(`${baseUrl}/api/ingest`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Stream-Key': validKey },
      body: oversized,
    });
    assert.equal(tooLarge.status, 413);
  });

  it('delivers live SSE snapshots and caches latest snapshot', async () => {
    const streamKey = 'sse-live-test-key-abcdef012345';
    const channelId = deriveChannelId(streamKey);
    const ac = new AbortController();

    const sseRes = await fetch(`${baseUrl}/api/stream?channel=${channelId}`, {
      signal: ac.signal,
    });
    assert.equal(sseRes.status, 200);
    assert.match(sseRes.headers.get('content-type') || '', /text\/event-stream/);
    assert.equal(sseRes.headers.get('x-accel-buffering'), 'no');

    const reader = sseRes.body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';

    async function waitForEvent(eventName) {
      while (!buffer.includes(`event: ${eventName}\n`)) {
        const { value, done } = await reader.read();
        if (done) throw new Error(`Stream ended before event ${eventName}`);
        buffer += decoder.decode(value, { stream: true });
      }
      const marker = `event: ${eventName}\n`;
      const start = buffer.indexOf(marker);
      const end = buffer.indexOf('\n\n', start);
      const chunk = buffer.slice(start, end);
      buffer = buffer.slice(end + 2);
      const dataLine = chunk.split('\n').find((l) => l.startsWith('data: '));
      return JSON.parse(dataLine.slice(6));
    }

    try {
      const connectedData = await waitForEvent('connected');
      assert.equal(connectedData.channelId, channelId);
      assert.equal(connectedData.hasSnapshot, false);

      const snapshotPayload = {
        running: true,
        pixels: 420.5,
        seconds: 12.25,
        samples: 35,
        dpi: 144,
        session_id: 7,
        error: null,
        lifetime_pixels: 1200,
        moving_seconds: 8.5,
        max_speed: 980,
        max_step: 48,
        histogram: [1, 2, 3, 4, 5, 6, 7, 8],
        directions: [10, 5, 2, 1, 8, 3, 4, 2],
        telemetry: [
          { sequence: 1, timestamp: 0.05, x: 100, y: 200, dx: 3, dy: 4, distance: 5, interval: 0.05, speed: 100, ax: 12, ay: -8 },
        ],
        history: [
          { id: 7, started: '2026-12-26T00:00:00.000Z', pixels: 420.5, seconds: 12.25, samples: 35, dpi: 144 },
        ],
        profile: 'DESK-PC',
      };

      const ingestRes = await fetch(`${baseUrl}/api/ingest`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${streamKey}`,
        },
        body: JSON.stringify(snapshotPayload),
      });
      assert.equal(ingestRes.status, 200);
      const ingestMeta = await ingestRes.json();
      assert.equal(ingestMeta.channelId, channelId);
      assert.equal(ingestMeta.subscribers, 1);

      const received = await waitForEvent('snapshot');
      assert.equal(received.running, true);
      assert.equal(received.pixels, 420.5);
      assert.equal(received.profile, 'DESK-PC');
      assert.equal(received.telemetry.length, 1);
      assert.equal(received.histogram.length, 8);
      assert.equal(received.directions.length, 8);

      const latestRes = await fetch(`${baseUrl}/api/stream/latest?channel=${channelId}`);
      assert.equal(latestRes.status, 200);
      const latest = await latestRes.json();
      assert.equal(latest.snapshot.pixels, 420.5);
      assert.equal(latest.snapshot.profile, 'DESK-PC');
    } finally {
      ac.abort();
      reader.releaseLock();
    }
  });

  it('tracks kinematics for raw { x, y } point ingest', async () => {
    const streamKey = 'raw-points-test-key-0123456789';
    const channelId = deriveChannelId(streamKey);

    const p1 = await fetch(`${baseUrl}/api/ingest`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Stream-Key': streamKey },
      body: JSON.stringify({ x: 100, y: 100, profile: 'RAW-BOT' }),
    });
    assert.equal(p1.status, 200);

    await new Promise((r) => setTimeout(r, 60));

    const p2 = await fetch(`${baseUrl}/api/ingest`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Stream-Key': streamKey },
      body: JSON.stringify({ x: 130, y: 140 }),
    });
    assert.equal(p2.status, 200);

    const latestRes = await fetch(`${baseUrl}/api/stream/latest?channel=${channelId}`);
    const latest = await latestRes.json();
    assert.ok(latest.snapshot, 'latest snapshot should exist');
    assert.equal(latest.snapshot.pixels, 50); // sqrt(30^2 + 40^2)
    assert.equal(latest.snapshot.samples, 1);
    assert.equal(latest.snapshot.telemetry.length, 1);
    assert.ok(latest.snapshot.telemetry[0].speed > 0);
    assert.equal(latest.snapshot.profile, 'RAW-BOT');
  });
});
