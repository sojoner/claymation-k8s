// The public HTTP API: submit a job, follow it, download the file. It is a thin layer over RenderJob
// objects and needs no GPU. Kubernetes checks the options against deploy/rgd/renderjob.yaml.
import fs from 'node:fs';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { HttpError, json, readBody, send, sendFile } from './http.mjs';
import { GUIDES, openapi, openapiYaml } from './openapi.mjs';
import { Queue, isFinished, phaseOf } from './jobs.mjs';

const env = process.env;
const MAX_SCENE = 1024 * 1024, MAX_UNFINISHED = 100, MAX_WAIT = 60;

export function createApi(base, skill, sceneNames) {
  const host = (env.PUBLIC_URL ?? 'http://localhost:8000').replace(/\/$/, ''), apiUrl = `${host}${base}/api`;
  const queue = new Queue({
    namespace: env.NAMESPACE, instance: env.INSTANCE, renderUrl: env.RENDER_URL, apiUrl,
    files: env.FILES_DIR ?? '/files', keepHours: Number(env.KEEP_HOURS ?? 24),
  });
  queue.start();

  function view(job) {
    const { name, creationTimestamp } = job.metadata, { scene, style, finish, detail, format } = job.spec, status = job.status ?? {};
    const ahead = isFinished(job) ? 0 : queue.unfinished().findIndex((other) => other.metadata.name === name);
    return {
      id: name, phase: phaseOf(job),
      message: ahead > 0 ? `${ahead} ${ahead === 1 ? 'job' : 'jobs'} ahead` : status.message ?? 'Waiting',
      position: isFinished(job) ? null : ahead + 1,
      scene: scene ?? null, style: style ?? null, finish: finish ?? null, detail, format,
      created_at: creationTimestamp, started_at: status.startTime ?? null, finished_at: status.completionTime ?? null,
      status_url: `${apiUrl}/jobs/${name}`, file_url: status.fileUrl ?? null,
    };
  }

  async function readSpec(req, q) {
    const type = req.headers['content-type'] ?? '';
    // A web page cannot send these types to another site without asking first, and this server never agrees.
    // Otherwise any page you visit could run code here through your browser.
    if (/^application\/json\b/.test(type)) {
      // Characters can take more space as JSON than in the scene itself.
      const body = await readBody(req, 2 * MAX_SCENE);
      let spec;
      try { spec = JSON.parse(body); } catch { throw new HttpError(400, 'The body is not valid JSON'); }
      if (!spec || typeof spec !== 'object' || Array.isArray(spec)) throw new HttpError(400, 'The body must be a JSON object');
      return spec;
    }
    if (/^(text|application)\/javascript\b/.test(type)) {
      const spec = { source: await readBody(req, MAX_SCENE) };
      for (const [key, value] of q) {
        if (key === 'source') throw new HttpError(400, 'The body is the source');
        // What is no number or boolean stays text, and Kubernetes then explains what is wrong with it.
        if (['at', 'seconds', 'fps'].includes(key)) spec[key] = value.trim() && Number.isFinite(Number(value)) ? Number(value) : value;
        else if (key === 'clear') spec[key] = { true: true, false: false }[value] ?? value;
        else spec[key] = value;
      }
      return spec;
    }
    throw new HttpError(415, 'Send options as application/json, or a scene as text/javascript');
  }

  async function submit(req, res, q) {
    const spec = await readSpec(req, q);
    if (spec.scene && !sceneNames().includes(spec.scene)) throw new HttpError(400, `scene must be one of ${sceneNames().join(', ')}`);
    if (typeof spec.style === 'string' && !await queue.style(spec.style)) {
      throw new HttpError(400, `There is no style ${spec.style}. There are: ${(await queue.styles()).map((s) => s.name).join(', ')}`);
    }
    if (queue.unfinished().length >= MAX_UNFINISHED) throw new HttpError(429, `${MAX_UNFINISHED} jobs are waiting, try again later`, { 'retry-after': '60' });
    const job = view(await queue.create(spec));
    json(res, 202, job, { location: job.status_url, 'retry-after': '1' });
  }

  function find(name) {
    const job = queue.jobs.get(name);
    if (!job) throw new HttpError(404, 'There is no such job. Finished jobs are deleted after a while');
    return job;
  }

  async function status(res, name, q) {
    const wait = Number(q.get('wait') ?? 0);
    if (!(wait >= 0 && wait <= MAX_WAIT)) throw new HttpError(400, `wait must be from 0 to ${MAX_WAIT}`);
    const end = Date.now() + wait * 1000;
    while (!isFinished(find(name)) && Date.now() < end && !res.destroyed) await sleep(200);
    json(res, 200, view(find(name)), isFinished(find(name)) ? {} : { 'retry-after': '1' });
  }

  function download(req, res, name) {
    const job = find(name);
    if (phaseOf(job) !== 'Succeeded') throw new HttpError(409, `There is no file, the job is ${phaseOf(job)}: ${view(job).message}`);
    if (!fs.existsSync(queue.file(job))) throw new HttpError(404, 'The file of this job is gone');
    return sendFile(req, res, queue.file(job), { headers: { 'content-disposition': `inline; filename="${job.spec.scene ?? 'scene'}.${job.spec.format}"` } });
  }

  async function oneStyle(res, name) {
    const style = await queue.style(name);
    if (!style) throw new HttpError(404, `There is no such style. GET ${apiUrl}/styles lists them`);
    json(res, 200, style);
  }

  function source(req, res, name) {
    if (!sceneNames().includes(name)) throw new HttpError(404, `There is no such scene. GET ${apiUrl}/scenes lists them`);
    return sendFile(req, res, path.join(skill, 'assets/scenes', `${name}.js`));
  }

  function guide(req, res, name) {
    if (!name) return sendFile(req, res, path.join(import.meta.dirname, 'guide.md'));
    if (!Object.hasOwn(GUIDES, name)) throw new HttpError(404, `The guides are ${Object.keys(GUIDES).join(', ')}`);
    return sendFile(req, res, path.join(skill, GUIDES[name].file));
  }

  async function route(req, res, url) {
    const q = url.searchParams, rest = url.pathname.slice(`${base}/api`.length).replace(/\/$/, '');
    const [, name, file] = /^\/jobs\/([^/]+)(\/file)?$/.exec(rest) ?? [];
    const [, kind, item] = /^\/(styles|scenes|guide)\/([a-z0-9-]+)$/.exec(rest) ?? [];
    const calls = name && file ? { GET: () => download(req, res, name), HEAD: () => download(req, res, name) }
      : name ? { GET: () => status(res, name, q), DELETE: async () => { await queue.delete(find(name)); res.writeHead(204); res.end(); } }
      : rest === '/jobs' ? { GET: () => json(res, 200, queue.all().reverse().map(view)), POST: () => submit(req, res, q) }
      : rest === '/scenes' ? { GET: () => json(res, 200, sceneNames()) }
      : rest === '/styles' ? { GET: async () => json(res, 200, await queue.styles()) }
      : rest === '/guide' ? { GET: () => guide(req, res) }
      : kind ? { GET: () => ({ styles: () => oneStyle(res, item), scenes: () => source(req, res, item), guide: () => guide(req, res, item) })[kind]() }
      : rest === '/openapi.yaml' ? { GET: () => send(res, 'application/yaml', openapiYaml(base, sceneNames(), host)) }
      : rest === '' || rest === '/openapi.json' ? { GET: () => json(res, 200, openapi(base, sceneNames(), host)) }
      : null;
    if (rest === '/render') throw new HttpError(410, `Renders are jobs now: POST ${apiUrl}/jobs`);
    if (!calls) throw new HttpError(404, 'Not found');
    if (!calls[req.method]) throw new HttpError(405, `Use ${Object.keys(calls).join(' or ')}`, { allow: Object.keys(calls).join(', ') });
    return calls[req.method]();
  }

  return async (req, res, url) => {
    // These two are outside the base path, so the Ingress does not publish them.
    if (url.pathname === '/healthz' || url.pathname === '/queue') {
      if (!queue.synced) throw new HttpError(503, 'The jobs are not loaded yet');
      // KEDA reads this number and keeps the renderer running while it is above 0.
      return json(res, 200, { unfinished: queue.unfinished().length });
    }
    if (url.pathname !== `${base}/api` && !url.pathname.startsWith(`${base}/api/`)) throw new HttpError(404, 'Not found');
    if (!queue.synced) throw new HttpError(503, 'The API is starting', { 'retry-after': '2' });
    try { return await route(req, res, url); } catch (e) { throw fromKubernetes(e); }
  };
}

// Turns the refusal of an invalid job into an answer for the client.
function fromKubernetes(e) {
  if (!e.code || !e.body) return e;
  const body = typeof e.body === 'string' ? (() => { try { return JSON.parse(e.body); } catch { return {}; } })() : e.body;
  if (e.code === 413 || /too large|larger than max/i.test(body.message)) return new HttpError(413, 'The scene is too large');
  if (e.code === 400 || e.code === 422) {
    // A cause without a field only says that Kubernetes skipped some checks because of the others.
    const causes = body.details?.causes?.filter((c) => c.field && c.field !== '<nil>').map((c) => `${c.field}: ${c.message}`);
    return new HttpError(400, causes?.length ? causes.join('; ') : body.message);
  }
  console.error(e.message);
  return new HttpError(503, 'Kubernetes did not accept the request', { 'retry-after': '5' });
}
