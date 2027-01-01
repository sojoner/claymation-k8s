// ROLE=site serves the website. ROLE=render turns scenes into pictures, films and models.
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { pipeline } from 'node:stream/promises';
import { openapi } from './openapi.mjs';

const env = process.env;
const BASE = (env.BASE_PATH ?? '/claymation').replace(/\/$/, '');
const SITE = env.SITE_DIR ?? '/srv/site';
const SKILL = env.SKILL_DIR ?? '/opt/claymation/skills/claymation';
const SCENES = path.join(SKILL, 'assets/scenes');
const TIMEOUT = Number(env.RENDER_TIMEOUT_SECONDS ?? 120) * 1000;
const MAX_SCENE = 1024 * 1024, MAX_QUEUE = 8;

const TYPES = {
  html: 'text/html; charset=utf-8', js: 'text/javascript; charset=utf-8', css: 'text/css; charset=utf-8',
  json: 'application/json', svg: 'image/svg+xml', png: 'image/png', jpg: 'image/jpeg', webp: 'image/webp',
  gif: 'image/gif', mp4: 'video/mp4', glb: 'model/gltf-binary', woff2: 'font/woff2', txt: 'text/plain; charset=utf-8',
};
const typeOf = (file) => TYPES[path.extname(file).slice(1)] ?? 'application/octet-stream';

class HttpError extends Error { constructor(status, message) { super(message); this.status = status; } }
const json = (res, status, body, type = TYPES.json) => {
  res.writeHead(status, { 'content-type': type }); res.end(JSON.stringify(body, null, 2) + '\n');
};

// ---- website

async function site(req, res, pathname) {
  if (req.method !== 'GET' && req.method !== 'HEAD') throw new HttpError(405, 'Use GET');
  // The spec is here and not only at the renderer, so that reading it needs no GPU. JSON is valid YAML.
  res.setHeader('link', `<${BASE}/openapi.json>; rel="service-desc"`);
  if (pathname === `${BASE}/openapi.json`) return json(res, 200, openapi(BASE, sceneNames()));
  if (pathname === `${BASE}/openapi.yaml`) return json(res, 200, openapi(BASE, sceneNames()), 'application/yaml');
  if (pathname === BASE) { res.writeHead(308, { location: `${BASE}/` }); return res.end(); }
  let rel;
  try { rel = decodeURIComponent(pathname.slice(BASE.length)); } catch { throw new HttpError(400, 'Bad path'); }
  let file = path.join(SITE, path.posix.normalize(rel)), status = 200;
  let stat = fs.statSync(file, { throwIfNoEntry: false });
  if (stat?.isDirectory()) {
    // Pages use relative links, which only work with the slash.
    if (!pathname.endsWith('/')) { res.writeHead(308, { location: `${pathname}/` }); return res.end(); }
    file = path.join(file, 'index.html'); stat = fs.statSync(file, { throwIfNoEntry: false });
  }
  if (!stat?.isFile()) { file = path.join(SITE, '404.html'); stat = fs.statSync(file); status = 404; }

  const headers = { 'content-type': typeOf(file), 'cache-control': 'no-cache', 'last-modified': stat.mtime.toUTCString(), 'accept-ranges': 'bytes' };
  if (status === 200 && Date.parse(req.headers['if-modified-since']) >= Math.floor(stat.mtimeMs / 1000) * 1000) {
    res.writeHead(304, headers); return res.end();
  }
  // Safari plays a video only from a server that answers range requests.
  let start = 0, end = stat.size - 1;
  const range = status === 200 && /^bytes=(\d*)-(\d*)$/.exec(req.headers.range ?? '');
  if (range && (range[1] || range[2])) {
    if (range[1]) { start = Number(range[1]); if (range[2]) end = Math.min(end, Number(range[2])); }
    else start = Math.max(0, stat.size - Number(range[2]));
    if (start > end) { res.writeHead(416, { 'content-range': `bytes */${stat.size}` }); return res.end(); }
    status = 206; headers['content-range'] = `bytes ${start}-${end}/${stat.size}`;
  }
  headers['content-length'] = end - start + 1;
  res.writeHead(status, headers);
  if (req.method === 'HEAD' || end < start) return res.end();
  await pipeline(fs.createReadStream(file, { start, end }), res);
}

// ---- renderer

const FORMATS = { png: '--still', mp4: '--mp4', webp: '--webp', gif: '--gif', glb: '--glb' };
const sceneNames = () => fs.readdirSync(SCENES).filter((f) => f.endsWith('.js')).map((f) => f.slice(0, -3)).sort();

const number = (q, name, min, max) => {
  if (!q.has(name)) return null;
  const n = Number(q.get(name));
  if (q.get(name).trim() === '' || !(n >= min && n <= max)) throw new HttpError(400, `${name} must be from ${min} to ${max}`);
  return String(n);
};

function renderArgs(q) {
  const format = q.get('format') ?? 'mp4';
  if (!Object.hasOwn(FORMATS, format)) throw new HttpError(400, `format must be one of ${Object.keys(FORMATS).join(', ')}`);
  const args = [FORMATS[format]];
  const at = number(q, 'at', 0, 60), seconds = number(q, 'seconds', 0.1, 60), fps = number(q, 'fps', 1, 60);
  if (format === 'png') args.push(at ?? '0');
  if (seconds) args.push('--seconds', seconds);
  if (fps) args.push('--fps', fps);
  const size = q.get('size');
  if (size) {
    const wh = /^(\d{2,4})x(\d{2,4})$/.exec(size);
    if (!/^(hd|fullhd|4k|square|post|reel|small)$/.test(size) && !(wh && wh[1] <= 3840 && wh[2] <= 3840)) {
      throw new HttpError(400, 'size must be hd, fullhd, 4k, square, post, reel, small or WIDTHxHEIGHT up to 3840');
    }
    args.push('--size', size);
  }
  const light = q.get('light');
  if (light) {
    if (!/^[a-z]+$/.test(light)) throw new HttpError(400, 'light must be a name such as golden');
    args.push('--light', light);
  }
  if (q.get('clear') === 'true') args.push('--clear');
  return { format, args };
}

// Runs in its own process group, so that stopping it also stops its workers and ffmpeg.
function run(args, { signal, timeout }) {
  return new Promise((resolve, reject) => {
    const proc = spawn(process.execPath, args, { detached: true, stdio: ['ignore', 'pipe', 'pipe'] });
    let log = '';
    for (const s of [proc.stdout, proc.stderr]) s.on('data', (d) => { log = (log + d).slice(-4000); });
    let stopped = null;
    const stop = (why) => { stopped ??= why; try { process.kill(-proc.pid, 'SIGKILL'); } catch {} };
    const timer = setTimeout(() => stop(new HttpError(504, `Stopped after ${timeout / 1000} s`)), timeout);
    const aborted = () => stop(new HttpError(499, 'The client left'));
    signal?.addEventListener('abort', aborted);
    if (signal?.aborted) aborted();
    const settle = () => { clearTimeout(timer); signal?.removeEventListener('abort', aborted); };
    proc.on('error', (e) => { settle(); reject(e); });
    proc.on('close', (code) => { settle(); stopped ? reject(stopped) : resolve({ code, log }); });
  });
}

// One render at a time: they share a GPU and each one can use many CPU cores.
let waiting = 0, last = Promise.resolve();
function queued(job) {
  if (waiting >= MAX_QUEUE) throw new HttpError(503, 'Too many renders are waiting');
  waiting++;
  const mine = last.then(job).finally(() => { waiting--; });
  last = mine.catch(() => {});
  return mine;
}

async function readScene(req) {
  // A web page cannot send this type to another site without asking first, and this server never agrees.
  // Otherwise any page you visit could run code here through your browser.
  if (!/^(text|application)\/javascript\b/.test(req.headers['content-type'] ?? '')) {
    throw new HttpError(415, 'Send the scene with Content-Type: text/javascript');
  }
  const parts = []; let size = 0;
  for await (const part of req) {
    size += part.length;
    if (size > MAX_SCENE) throw new HttpError(413, 'A scene can be 1 MiB at most');
    parts.push(part);
  }
  if (!size) throw new HttpError(400, 'The body must be a scene, an ES module that exports build()');
  return Buffer.concat(parts);
}

async function render(req, res, q) {
  const { format, args } = renderArgs(q);
  const gone = new AbortController();
  res.on('close', () => { if (!res.writableFinished) gone.abort(); });
  let scene, source;
  if (req.method === 'POST') source = await readScene(req);
  else {
    scene = q.get('scene');
    if (!sceneNames().includes(scene)) throw new HttpError(404, `scene must be one of ${sceneNames().join(', ')}`);
  }
  await queued(async () => {
    if (gone.signal.aborted) return;
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'render-')), started = performance.now();
    try {
      const file = source ? path.join(dir, 'scene.js') : path.join(SCENES, `${scene}.js`), out = path.join(dir, 'out');
      if (source) { fs.writeFileSync(file, source); fs.writeFileSync(path.join(dir, 'package.json'), '{"type":"module"}'); }
      const { code, log } = await run([path.join(SKILL, 'scripts/render.mjs'), file, ...args, '--out', out], { signal: gone.signal, timeout: TIMEOUT });
      const made = `${out}.${format}`, took = Math.round(performance.now() - started);
      console.log(JSON.stringify({ scene: scene ?? 'uploaded', format, code, ms: took }));
      if (code !== 0 || !fs.existsSync(made)) throw new HttpError(422, log.trim() || 'The render made no file');
      res.writeHead(200, {
        'content-type': TYPES[format], 'content-length': fs.statSync(made).size, 'x-render-ms': took,
        'content-disposition': `inline; filename="${scene ?? 'scene'}.${format}"`,
      });
      await pipeline(fs.createReadStream(made), res);
    } finally { fs.rmSync(dir, { recursive: true, force: true }); }
  });
}

// Asks WebGL what it draws with, in a child process so this one holds no GPU memory.
async function findRenderer() {
  const code = `import createGL from ${JSON.stringify(path.join(SKILL, 'node_modules/gl/index.js'))};
    const gl = createGL(8, 8, { failIfMajorPerformanceCaveat: true }, { contextType: 'webgl2', backend: 'opengles' });
    const d = gl?.getExtension('WEBGL_debug_renderer_info');
    console.log('RENDERER=' + (gl ? gl.getParameter(d ? d.UNMASKED_RENDERER_WEBGL : gl.RENDERER) : ''));`;
  const { log } = await run(['--input-type=module', '-e', code], { timeout: 30000 });
  return /RENDERER=(.+)/.exec(log)?.[1] ?? null;
}

async function api(req, res, url) {
  const route = url.pathname.slice(`${BASE}/api`.length).replace(/\/$/, '');
  res.setHeader('link', `<${BASE}/openapi.json>; rel="service-desc"`);
  if (route === '/render' && ['GET', 'POST'].includes(req.method)) return render(req, res, url.searchParams);
  if (req.method !== 'GET') throw new HttpError(405, 'Use GET, or POST /render');
  if (route === '' || route === '/openapi.json') return json(res, 200, openapi(BASE, sceneNames()));
  if (route === '/scenes') return json(res, 200, sceneNames());
  if (route === '/info') return json(res, 200, { renderer: renderer ?? 'software', gpu: Boolean(renderer), waiting });
  throw new HttpError(404, 'Not found');
}

// ---- start

const isRender = env.ROLE === 'render';
if (!isRender && env.ROLE !== 'site') { console.error('Set ROLE to site or render'); process.exit(1); }
const renderer = isRender ? await findRenderer() : null;
if (isRender) {
  console.log(`WebGL draws with: ${renderer ?? 'the CPU'}`);
  // Without this, a broken driver setup shows up only as slow renders.
  if (!renderer && env.REQUIRE_GPU === 'true') { console.error('REQUIRE_GPU is set and WebGL found no GPU'); process.exit(1); }
}

const server = http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url, 'http://localhost');
    if (url.pathname === '/healthz') return json(res, 200, { ok: true });
    if (isRender && (url.pathname === `${BASE}/api` || url.pathname.startsWith(`${BASE}/api/`))) return await api(req, res, url);
    if (!isRender && (url.pathname === BASE || url.pathname.startsWith(`${BASE}/`))) return await site(req, res, url.pathname);
    throw new HttpError(404, 'Not found');
  } catch (e) {
    if (res.headersSent || res.destroyed) return res.destroy();
    if (!e.status) console.error(e);
    json(res, e.status ?? 500, { error: e.status ? e.message : 'Internal error' });
  }
});
server.requestTimeout = 60000;
server.listen(Number(env.PORT ?? 8000));
process.on('SIGTERM', () => { server.close(() => process.exit(0)); server.closeIdleConnections(); });
