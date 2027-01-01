// ROLE=site serves the website. ROLE=api takes jobs and runs the queue. ROLE=render turns scenes into
// pictures, films and models.
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { HttpError, json, send, sendFile } from './http.mjs';
import { openapi, openapiYaml } from './openapi.mjs';

const env = process.env;
const BASE = (env.BASE_PATH ?? '/claymation').replace(/\/$/, '');
const HOST = (env.PUBLIC_URL ?? '').replace(/\/$/, '');
const SITE = env.SITE_DIR ?? '/srv/site';
const SKILL = env.SKILL_DIR ?? '/opt/claymation/skills/claymation';
const SCENES = path.join(SKILL, 'assets/scenes');
const sceneNames = () => fs.readdirSync(SCENES).filter((f) => f.endsWith('.js')).map((f) => f.slice(0, -3)).sort();

async function site(req, res, { pathname }) {
  if (pathname === '/healthz') return json(res, 200, { ok: true });
  if (pathname !== BASE && !pathname.startsWith(`${BASE}/`)) throw new HttpError(404, 'Not found');
  if (req.method !== 'GET' && req.method !== 'HEAD') throw new HttpError(405, 'Use GET');
  if (pathname === `${BASE}/openapi.json`) return json(res, 200, openapi(BASE, sceneNames(), HOST));
  if (pathname === `${BASE}/openapi.yaml`) return send(res, 'application/yaml', openapiYaml(BASE, sceneNames(), HOST));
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
  if (!stat?.isFile()) { file = path.join(SITE, '404.html'); status = 404; }
  await sendFile(req, res, file, { status });
}

const roles = {
  site: () => site,
  api: async () => (await import('./api.mjs')).createApi(BASE, SKILL, sceneNames),
  render: async () => (await import('./render.mjs')).createRenderer(SKILL, sceneNames),
};
if (!Object.hasOwn(roles, env.ROLE)) { console.error('Set ROLE to site, api or render'); process.exit(1); }
const handle = await roles[env.ROLE]();

const server = http.createServer(async (req, res) => {
  try {
    if (env.ROLE !== 'render') res.setHeader('link', `<${BASE}/openapi.json>; rel="service-desc"`);
    await handle(req, res, new URL(req.url, 'http://localhost'));
  } catch (e) {
    if (res.headersSent || res.destroyed) return res.destroy();
    if (!e.status) console.error(e);
    json(res, e.status ?? 500, { error: e.status ? e.message : 'Internal error' }, e.headers);
  }
});
server.requestTimeout = 60000;
server.listen(Number(env.PORT ?? 8000));
process.on('SIGTERM', () => {
  server.close(() => process.exit(0)); server.closeIdleConnections();
  // The queue lives in Kubernetes, so the API can stop at once. The renderer finishes its render.
  if (env.ROLE === 'api') setTimeout(() => process.exit(0), 3000);
});
