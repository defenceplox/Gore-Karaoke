#!/usr/bin/env node
/**
 * Gore Karaoke smoke test.
 *
 * Starts the server against an isolated temporary data/songs/certs directory,
 * checks health + sessions + static assets + security headers + queue
 * validation + CDG upload, restarts it to verify the persisted song index,
 * then shuts down. Never touches the real database, uploads or .env.
 */

import { spawn } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';
import net from 'net';
import https from 'https';
import { fileURLToPath } from 'url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const SERVER_ENTRY = path.join(ROOT, 'server', 'src', 'index.js');

function log(msg) { console.log(`[smoke] ${msg}`); }
function fail(msg) { throw new Error(msg); }
function assert(cond, msg) { if (!cond) fail(msg); }
function sleep(ms) { return new Promise(r => setTimeout(r, ms)); }

function getFreePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.once('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const { port } = srv.address();
      srv.close(() => resolve(port));
    });
  });
}

async function waitForHealth(url, timeoutMs = 60000) {
  const deadline = Date.now() + timeoutMs;
  let lastErr = 'no response';
  while (Date.now() < deadline) {
    try {
      const res = await fetch(url);
      if (res.ok) return await res.json();
      lastErr = `HTTP ${res.status}`;
    } catch (err) {
      lastErr = err.message;
    }
    await sleep(250);
  }
  throw new Error(`Server did not become healthy at ${url} (${lastErr})`);
}

function httpsGetJson(url) {
  return new Promise((resolve, reject) => {
    const req = https.get(url, { rejectUnauthorized: false }, (res) => {
      let body = '';
      res.on('data', d => { body += d; });
      res.on('end', () => {
        try { resolve({ status: res.statusCode, body: JSON.parse(body) }); }
        catch { resolve({ status: res.statusCode, body }); }
      });
    });
    req.on('error', reject);
    req.setTimeout(10000, () => req.destroy(new Error('HTTPS request timed out')));
  });
}

function makeValidUploadFiles() {
  const form = new FormData();
  const mp3Bytes = new Uint8Array([0x49, 0x44, 0x33, 0x04, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, ...new Array(256).fill(0)]);
  const cdgBytes = new Uint8Array(24 * 8);
  cdgBytes[0] = 0x09;
  form.append('files', new Blob([mp3Bytes], { type: 'audio/mpeg' }), 'Smoke Artist - Smoke Song.mp3');
  form.append('files', new Blob([cdgBytes], { type: 'application/octet-stream' }), 'Smoke Artist - Smoke Song.cdg');
  return form;
}

function startServer(env, httpPort) {
  const state = { log: '', exited: null, child: null };
  state.child = spawn(process.execPath, [SERVER_ENTRY], {
    cwd: ROOT,
    env,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  state.child.stdout.on('data', d => { state.log += d.toString(); });
  state.child.stderr.on('data', d => { state.log += d.toString(); });
  state.child.on('exit', (code, signal) => { state.exited = { code, signal }; });
  state.base = `http://127.0.0.1:${httpPort}`;
  state.baseHttps = `https://127.0.0.1:${env.HTTPS_PORT}`;
  return state;
}

async function stopServer(state) {
  if (!state || state.exited) return;
  state.child.kill('SIGTERM');
  await new Promise((resolve) => {
    const timer = setTimeout(() => {
      if (!state.exited) state.child.kill('SIGKILL');
      resolve();
    }, 5000);
    state.child.once('exit', () => { clearTimeout(timer); resolve(); });
  });
}

async function main() {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gore-karaoke-smoke-'));
  const httpPort = await getFreePort();
  const httpsPort = await getFreePort();
  const certDir = path.join(tmpDir, 'certs');
  const env = {
    ...process.env,
    NODE_ENV: 'test',
    HTTP_PORT: String(httpPort),
    HTTPS_PORT: String(httpsPort),
    DATA_DIR: path.join(tmpDir, 'data'),
    DB_PATH: path.join(tmpDir, 'data', 'karaoke.db'),
    SONGS_DIR: path.join(tmpDir, 'songs'),
    CERT_PATH: path.join(certDir, 'server.pem'),
    KEY_PATH: path.join(certDir, 'server-key.pem'),
    CA_CERT_PATH: path.join(certDir, 'rootCA.pem'),
    DISPLAY_DIST_PATH: path.join(ROOT, 'client', 'display', 'dist'),
    MOBILE_DIST_PATH: path.join(ROOT, 'client', 'mobile', 'dist'),
    CORS_ORIGINS: '',
  };

  let server = null;
  let uploadedSong = null;

  try {
    log(`starting server on HTTP ${httpPort} / HTTPS ${httpsPort}`);
    server = startServer(env, httpPort);
    const health = await waitForHealth(`${server.base}/health`);
    assert(health.status === 'ok', `unexpected health response: ${JSON.stringify(health)}`);
    assert(health.checks?.db === 'ok', `db check failed: ${JSON.stringify(health.checks)}`);
    assert(health.checks?.https === 'enabled', 'expected HTTPS enabled');
    assert(typeof health.checks?.ytDlp?.available === 'boolean', 'health missing ytDlp status');
    log('health ok');

    const healthRes = await fetch(`${server.base}/health`);
    assert(healthRes.headers.get('x-content-type-options') === 'nosniff', 'missing nosniff header');
    assert(healthRes.headers.get('cache-control') === 'no-store', 'missing API no-store header');
    const evilRes = await fetch(`${server.base}/health`, { headers: { Origin: 'http://evil.example' } });
    assert(evilRes.status === 403, `disallowed origin returned ${evilRes.status}`);
    const devRes = await fetch(`${server.base}/health`, { headers: { Origin: 'http://localhost:3000' } });
    assert(devRes.status === 200 && devRes.headers.get('access-control-allow-origin') === 'http://localhost:3000', 'allowed origin missing CORS header');
    log('security headers + CORS ok');

    const infoRes = await fetch(`${server.base}/api/server-info`);
    assert(infoRes.status === 200, `/api/server-info returned ${infoRes.status}`);
    const info = await infoRes.json();
    assert(info.ok && Array.isArray(info.lanIps), 'server-info missing lanIps');
    assert(info.httpPort === httpPort && info.httpsPort === httpsPort, 'server-info ports mismatch');
    log('server-info ok');

    const rootRes = await fetch(`${server.base}/`);
    assert(rootRes.status === 200, `/ returned ${rootRes.status}`);
    const displayRes = await fetch(`${server.base}/display/`);
    assert(displayRes.status === 200, `/display/ returned ${displayRes.status} — run pnpm build first`);
    const mobileRes = await fetch(`${server.base}/remote/`);
    assert(mobileRes.status === 200, `/remote/ returned ${mobileRes.status} — run pnpm build first`);
    log('static clients ok');

    const caRes = await fetch(`${server.base}/rootCA.pem`);
    assert(caRes.status === 200, `/rootCA.pem returned ${caRes.status}`);
    const caPem = await caRes.text();
    assert(caPem.includes('BEGIN CERTIFICATE'), 'rootCA.pem is not a PEM cert');
    const httpsHealth = await httpsGetJson(`${server.baseHttps}/health`);
    assert(httpsHealth.status === 200 && httpsHealth.body?.status === 'ok', 'HTTPS health check failed');
    log('HTTPS + cert generation ok');

    const createRes = await fetch(`${server.base}/api/sessions`, { method: 'POST' });
    assert(createRes.status === 200, `POST /api/sessions returned ${createRes.status}`);
    const created = await createRes.json();
    const pin = created?.session?.pin;
    assert(/^\d{4}$/.test(pin || ''), `unexpected PIN: ${pin}`);
    const lookupRes = await fetch(`${server.base}/api/sessions/${pin}`);
    assert(lookupRes.status === 200, `GET /api/sessions/${pin} returned ${lookupRes.status}`);
    log(`session ok (PIN ${pin})`);

    // Queue validation + duplicate check via shared service (REST path)
    const queueHeaders = { 'Content-Type': 'application/json', 'x-session-pin': pin };
    const badSongRes = await fetch(`${server.base}/api/queue`, {
      method: 'POST',
      headers: queueHeaders,
      body: JSON.stringify({ songData: { source: 'youtube', youtubeId: 'bad!id', songTitle: 'Bad' } }),
    });
    assert(badSongRes.status === 400, `invalid youtubeId returned ${badSongRes.status}`);

    const ytSong = {
      songId: 'yt-dQw4w9WgXcQ',
      source: 'youtube',
      youtubeId: 'dQw4w9WgXcQ',
      songTitle: 'Smoke YouTube Song',
      artistName: 'Smoke Channel',
    };
    const addRes = await fetch(`${server.base}/api/queue`, {
      method: 'POST',
      headers: queueHeaders,
      body: JSON.stringify({ songData: ytSong, singerName: 'Tester' }),
    });
    const added = await addRes.json();
    assert(addRes.status === 200 && added.queue?.length === 1, `queue add failed: ${addRes.status} ${JSON.stringify(added)}`);

    const dupRes = await fetch(`${server.base}/api/queue`, {
      method: 'POST',
      headers: queueHeaders,
      body: JSON.stringify({ songData: ytSong, singerName: 'Tester' }),
    });
    const dupBody = await dupRes.json();
    assert(dupRes.status === 409 && dupBody.duplicate === true, `duplicate add returned ${dupRes.status} ${JSON.stringify(dupBody)}`);

    const queueItemId = added.queue[0].id;
    const voteRes = await fetch(`${server.base}/api/queue/${queueItemId}/vote`, {
      method: 'POST',
      headers: queueHeaders,
      body: JSON.stringify({ voterId: 'smoke-voter' }),
    });
    assert(voteRes.status === 200, `vote returned ${voteRes.status}`);
    const reorderRes = await fetch(`${server.base}/api/queue/reorder`, {
      method: 'PATCH',
      headers: queueHeaders,
      body: JSON.stringify({ orderedIds: [queueItemId] }),
    });
    assert(reorderRes.status === 200, `reorder returned ${reorderRes.status}`);
    const delRes = await fetch(`${server.base}/api/queue/${queueItemId}`, {
      method: 'DELETE',
      headers: queueHeaders,
    });
    assert(delRes.status === 200, `queue delete returned ${delRes.status}`);
    log('queue validation + duplicate + vote/reorder/remove ok');

    const badYtRes = await fetch(`${server.base}/api/songs/ytproxy?videoId=not%20a%20valid%20id`);
    assert(badYtRes.status === 400, `invalid ytproxy videoId returned ${badYtRes.status}`);
    log('ytproxy video ID validation ok');

    const uploadRes = await fetch(`${server.base}/api/upload`, {
      method: 'POST',
      headers: { 'x-session-pin': pin },
      body: makeValidUploadFiles(),
    });
    const uploadBody = await uploadRes.json().catch(() => ({}));
    assert(uploadRes.status === 200, `upload returned ${uploadRes.status}: ${JSON.stringify(uploadBody)}`);
    assert(uploadBody.songs?.length === 1, `upload did not index one song: ${JSON.stringify(uploadBody)}`);
    uploadedSong = uploadBody.songs[0];
    assert(uploadedSong.songTitle === 'Smoke Song' && uploadedSong.artistName === 'Smoke Artist', 'uploaded song metadata mismatch');

    const fileRes = await fetch(`${server.base}${uploadedSong.mp3Url}`);
    assert(fileRes.status === 200, `uploaded file URL returned ${fileRes.status}`);
    const searchRes = await fetch(`${server.base}/api/songs/search?q=smoke&source=local&pin=${pin}`);
    assert(searchRes.status === 200, `local search returned ${searchRes.status}`);
    const searchBody = await searchRes.json();
    assert(searchBody.results?.some(s => s.songId === uploadedSong.songId), 'uploaded song missing from local search');
    log('upload + local index ok');

    // Restart the server with the same temp dirs; index must be rebuilt from disk.
    await stopServer(server);
    server = startServer(env, httpPort);
    await waitForHealth(`${server.base}/health`);
    const persistedRes = await fetch(`${server.base}/api/songs/local?pin=${pin}`);
    const persisted = await persistedRes.json();
    assert(persisted.songs?.some(s => s.songId === uploadedSong.songId), 'uploaded song missing after restart');
    log('song index persisted across restart ok');

    // Fresh process => fresh upload rate limit; verify hardened upload rejection.
    const badForm = new FormData();
    badForm.append('files', new Blob([new Uint8Array(64)], { type: 'application/zip' }), 'not-a-song.zip');
    const badUploadRes = await fetch(`${server.base}/api/upload`, {
      method: 'POST',
      headers: { 'x-session-pin': pin },
      body: badForm,
    });
    const badUploadBody = await badUploadRes.json().catch(() => ({}));
    assert(badUploadRes.status === 400, `zip upload returned ${badUploadRes.status}`);
    assert(/only \.mp3 \+ \.cdg/i.test(badUploadBody.error || ''), `unexpected zip upload error: ${JSON.stringify(badUploadBody)}`);
    log('upload hardening (reject zip) ok');

    log('smoke passed');
  } catch (err) {
    console.error(`[smoke] FAILED: ${err.message}`);
    if (server?.log?.trim()) {
      console.error('--- server log ---');
      console.error(server.log.trim());
      console.error('------------------');
    }
    throw err;
  } finally {
    await stopServer(server);
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

main().catch(() => { process.exit(1); });
