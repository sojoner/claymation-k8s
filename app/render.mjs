// The renderer: runs one scene and returns the file. Only jobs.mjs calls it. Scenes are programs, so this
// process has no secrets and its pod has no network access.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import { HttpError, json, readBody, sendFile } from './http.mjs';

const env = process.env;
const TIMEOUT = Number(env.RENDER_TIMEOUT_SECONDS ?? 120) * 1000;
const FORMATS = { png: '--still', mp4: '--mp4', webp: '--webp', gif: '--gif', glb: '--glb' };

// The options were checked against the RenderJob schema.
function renderArgs({ format, at, seconds, fps, size, light, clear }) {
  const args = [FORMATS[format]];
  if (format === 'png') args.push(String(at ?? 0));
  for (const [name, value] of Object.entries({ seconds, fps, size, light })) if (value !== undefined) args.push(`--${name}`, String(value));
  if (clear) args.push('--clear');
  return args;
}

// Runs in its own process group, so that stopping it also stops its workers and ffmpeg.
function run(args, { signal, timeout, tmp = os.tmpdir() }) {
  return new Promise((resolve, reject) => {
    const proc = spawn(process.execPath, args, { detached: true, stdio: ['ignore', 'pipe', 'pipe'], env: { ...env, TMPDIR: tmp } });
    let log = '';
    for (const s of [proc.stdout, proc.stderr]) s.on('data', (d) => { log = (log + d).slice(-4000); });
    let stopped = null;
    const stop = (why) => { stopped ??= why; try { process.kill(-proc.pid, 'SIGKILL'); } catch {} };
    const timer = setTimeout(() => stop(new HttpError(422, `Stopped after ${timeout / 1000} s`)), timeout);
    const aborted = () => stop(new HttpError(499, 'The client left'));
    signal?.addEventListener('abort', aborted);
    if (signal?.aborted) aborted();
    const settle = () => { clearTimeout(timer); signal?.removeEventListener('abort', aborted); };
    proc.on('error', (e) => { settle(); reject(e); });
    proc.on('close', (code) => { settle(); stopped ? reject(stopped) : resolve({ code, log }); });
  });
}

async function render(req, res, skill, sceneNames) {
  const gone = new AbortController();
  res.on('close', () => { if (!res.writableFinished) gone.abort(); });
  const spec = JSON.parse(await readBody(req, 8 * 1024 * 1024)), { scene, source, format, style, finish, detail } = spec;
  if (!source && !sceneNames().includes(scene)) throw new HttpError(422, `scene must be one of ${sceneNames().join(', ')}`);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'render-')), started = performance.now();
  try {
    const file = source ? path.join(dir, 'scene.js') : path.join(skill, 'assets/scenes', `${scene}.js`), out = path.join(dir, 'out');
    if (source) fs.writeFileSync(file, source);
    fs.writeFileSync(path.join(dir, 'package.json'), '{"type":"module"}');
    // claymation loads this module, which is the scene in the style of the job.
    const styled = path.join(dir, 'styled.js'), url = (p) => JSON.stringify(pathToFileURL(p).href);
    fs.writeFileSync(styled, `import * as scene from ${url(file)};
import { restyle } from ${url(path.join(import.meta.dirname, 'style.mjs'))};
export const { meta, build } = restyle(scene, ${JSON.stringify({ style, finish, detail })});
`);
    const { code, log } = await run([path.join(skill, 'scripts/render.mjs'), styled, ...renderArgs(spec), '--out', out], { signal: gone.signal, timeout: TIMEOUT, tmp: dir });
    console.log(JSON.stringify({ scene: scene ?? 'uploaded', style: style?.name, format, code, ms: Math.round(performance.now() - started) }));
    const made = `${out}.${format}`;
    if (code !== 0 || !fs.existsSync(made)) throw new HttpError(422, log.trim() || 'The render made no file');
    await sendFile(req, res, made);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
}

// Asks WebGL what it draws with, in a child process so this one holds no GPU memory.
async function findGpu(skill) {
  const code = `import createGL from ${JSON.stringify(path.join(skill, 'node_modules/gl/index.js'))};
    const gl = createGL(8, 8, { failIfMajorPerformanceCaveat: true }, { contextType: 'webgl2', backend: 'opengles' });
    const d = gl?.getExtension('WEBGL_debug_renderer_info');
    console.log('RENDERER=' + (gl ? gl.getParameter(d ? d.UNMASKED_RENDERER_WEBGL : gl.RENDERER) : ''));`;
  const { log } = await run(['--input-type=module', '-e', code], { timeout: 30000 });
  return /RENDERER=(.+)/.exec(log)?.[1] ?? null;
}

export async function createRenderer(skill, sceneNames) {
  const gpu = await findGpu(skill);
  console.log(`WebGL draws with: ${gpu ?? 'the CPU'}`);
  // Without this, a broken driver setup shows up only as slow renders.
  if (!gpu && env.REQUIRE_GPU === 'true') { console.error('REQUIRE_GPU is set and WebGL found no GPU'); process.exit(1); }
  return async (req, res, url) => {
    if (url.pathname === '/healthz') return json(res, 200, { ok: true });
    if (url.pathname === '/run' && req.method === 'POST') return render(req, res, skill, sceneNames);
    throw new HttpError(404, 'Not found');
  };
}
