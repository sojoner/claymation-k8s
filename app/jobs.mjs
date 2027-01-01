// The controller for RenderJob objects, which are the queue. It sends the oldest unfinished job to the
// renderer, keeps the file the renderer returns, and records the outcome in the job's status.
// Run only one. The renderer itself has no access to Kubernetes.
import fs from 'node:fs';
import path from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { setTimeout as sleep } from 'node:timers/promises';
import * as k8s from '@kubernetes/client-node';

const GROUP = 'claymation.homelab.dev', VERSION = 'v1alpha1', PLURAL = 'renderjobs', STYLES = 'claystyles';
const MAX_ATTEMPTS = 3, MAX_FINISHED = 200;
const MERGE = k8s.setHeaderOptions('Content-Type', k8s.PatchStrategy.MergePatch);

export const phaseOf = (job) => job.status?.phase ?? 'Queued';
export const isFinished = (job) => ['Succeeded', 'Failed'].includes(phaseOf(job));
const version = (job) => BigInt(job.metadata.resourceVersion);
const now = () => new Date().toISOString().replace(/\.\d+/, '');
const byAge = (a, b) => {
  const [x, y] = [a, b].map((j) => `${new Date(j.metadata.creationTimestamp).toISOString()} ${j.metadata.name}`);
  return x < y ? -1 : 1;
};

export class Queue {
  jobs = new Map();
  synced = false;
  current = null;

  constructor({ namespace, instance, renderUrl, files, apiUrl, keepHours }) {
    Object.assign(this, { namespace, instance, renderUrl, files, apiUrl, keepHours });
    this.kc = new k8s.KubeConfig();
    this.kc.loadFromDefault();
    this.objects = this.kc.makeApiClient(k8s.CustomObjectsApi);
    this.core = this.kc.makeApiClient(k8s.CoreV1Api);
    this.ref = { group: GROUP, version: VERSION, namespace, plural: PLURAL };
  }

  start() { this.follow(); this.work(); this.clean(); }

  file(job) { return path.join(this.files, `${job.metadata.uid}.${job.spec.format}`); }
  all() { return [...this.jobs.values()].sort(byAge); }
  unfinished() { return this.all().filter((job) => !isFinished(job)); }

  // Watch events and answers to our own writes arrive in any order: the newest version wins.
  remember(job) {
    const { name, uid } = job.metadata, old = this.jobs.get(name);
    if (old?.metadata.uid === uid && version(old) > version(job)) return old;
    if (old && old.metadata.uid !== uid) this.forget(old);
    this.jobs.set(name, job);
    return job;
  }

  forget(job) {
    const { name, uid } = job.metadata;
    if (this.jobs.get(name)?.metadata.uid === uid) this.jobs.delete(name);
    if (this.current?.uid === uid) this.current.abort.abort();
    fs.rmSync(this.file(job), { force: true });
  }

  async create(spec) {
    // Starts with the time, so that jobs from the same second stay in order.
    const name = `render-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8).padEnd(6, '0')}`;
    const body = { apiVersion: `${GROUP}/${VERSION}`, kind: 'RenderJob', metadata: { name }, spec };
    // Strict: a misspelled option is an error and is not silently dropped.
    return this.remember(await this.objects.createNamespacedCustomObject({ ...this.ref, body, fieldValidation: 'Strict' }));
  }

  async delete(job) {
    try { await this.objects.deleteNamespacedCustomObject({ ...this.ref, name: job.metadata.name }); }
    catch (e) { if (e.code !== 404) throw e; }
    this.forget(job);
  }

  async styles() {
    const { items } = await this.objects.listNamespacedCustomObject({ ...this.ref, plural: STYLES });
    return items.map(({ metadata, spec }) => ({ name: metadata.name, ...spec }));
  }

  // Undefined if there is no such style.
  async style(name) {
    if (!/^[a-z0-9]([a-z0-9-]*[a-z0-9])?$/.test(name)) return undefined;
    try {
      const { metadata, spec } = await this.objects.getNamespacedCustomObject({ ...this.ref, plural: STYLES, name });
      return { name: metadata.name, ...spec };
    } catch (e) { if (e.code !== 404) throw e; }
  }

  // False if the job was deleted in the meantime.
  async setStatus(job, status) {
    const old = this.jobs.get(job.metadata.name)?.status ?? {};
    if (Object.entries(status).every(([key, value]) => old[key] === value)) return true;
    try {
      this.remember(await this.objects.patchNamespacedCustomObjectStatus({ ...this.ref, name: job.metadata.name, body: { status } }, MERGE));
      return true;
    } catch (e) {
      if (e.code !== 404) throw e;
      this.forget(job);
      return false;
    }
  }

  async finish(job, ok, message, status = {}) {
    const time = now();
    // `kubectl wait --for=condition=Complete` reads the condition.
    const condition = { type: ok ? 'Complete' : 'Failed', status: 'True', reason: ok ? 'FileReady' : 'RenderFailed', message, lastTransitionTime: time };
    await this.setStatus(job, { phase: ok ? 'Succeeded' : 'Failed', message, completionTime: time, conditions: [condition], ...status });
    console.log(JSON.stringify({ job: job.metadata.name, ok, message: message.slice(-300) }));
  }

  async whyWaiting() {
    const labelSelector = `app.kubernetes.io/name=claymation-render,app.kubernetes.io/instance=${this.instance}`;
    const { items } = await this.core.listNamespacedPod({ namespace: this.namespace, labelSelector });
    const pod = items.find((p) => !p.metadata.deletionTimestamp);
    const scheduled = pod?.status.conditions?.find((c) => c.type === 'PodScheduled');
    if (scheduled?.status === 'False') {
      return scheduled.message?.includes('vram-gib') ? 'Waiting for GPU memory that another service is using'
        : `The renderer cannot be scheduled: ${scheduled.message}`;
    }
    const stuck = pod?.status.containerStatuses?.[0]?.state?.waiting?.reason;
    return stuck && stuck !== 'ContainerCreating' ? `The renderer does not start: ${stuck}` : 'The renderer is starting';
  }

  async run(job) {
    const attempts = job.status?.attempts ?? 0;
    if (attempts >= MAX_ATTEMPTS) return this.finish(job, false, `The renderer stopped ${MAX_ATTEMPTS} times during this job`);
    // The renderer has no access to Kubernetes, so it gets the style itself and not its name.
    const style = job.spec.style && await this.style(job.spec.style);
    if (job.spec.style && !style) return this.finish(job, false, `There is no style ${job.spec.style}`);
    const ready = await fetch(`${this.renderUrl}/healthz`, { signal: AbortSignal.timeout(3000) }).then((r) => r.ok, () => false);
    if (!ready) {
      // No time limit here: the job keeps its place until the GPU is free.
      await this.setStatus(job, { phase: 'Queued', message: await this.whyWaiting() });
      return sleep(1000);
    }
    const abort = new AbortController();
    this.current = { uid: job.metadata.uid, abort };
    const file = this.file(job), part = `${file}.part`;
    try {
      if (!await this.setStatus(job, { phase: 'Running', message: 'Rendering', startTime: now(), attempts: attempts + 1 })) return;
      const res = await fetch(`${this.renderUrl}/run`, { method: 'POST', body: JSON.stringify({ ...job.spec, style }), signal: abort.signal });
      if (res.status === 422) return await this.finish(job, false, (await res.json()).error);
      if (!res.ok) throw new Error(`The renderer answered ${res.status}`);
      await pipeline(Readable.fromWeb(res.body), fs.createWriteStream(part));
      if (abort.signal.aborted) return;
      fs.renameSync(part, file);
      await this.finish(job, true, 'The file is ready', { fileUrl: `${this.apiUrl}/jobs/${job.metadata.name}/file` });
    } catch (e) {
      if (abort.signal.aborted) return; // deleted, which also stopped the render
      console.error(job.metadata.name, e);
      await this.setStatus(job, { phase: 'Queued', message: 'The renderer stopped, trying again' });
      await sleep(1000);
    } finally {
      this.current = null;
      fs.rmSync(part, { force: true });
    }
  }

  // The three loops below run for as long as the process.

  async follow() {
    const list = () => this.objects.listNamespacedCustomObject(this.ref);
    const informer = k8s.makeInformer(this.kc, `/apis/${GROUP}/${VERSION}/namespaces/${this.namespace}/${PLURAL}`, list);
    const start = async () => {
      try {
        await informer.start();
        if (informer.latestResourceVersion()) this.synced = true;
      } catch (e) { failed(e); }
    };
    const failed = (e) => { console.error('Lost the watch on RenderJobs, starting again:', e.message); setTimeout(start, 2000); };
    informer.on('add', (job) => this.remember(job));
    informer.on('update', (job) => this.remember(job));
    informer.on('delete', (job) => this.forget(job));
    informer.on('error', failed);
    await start();
  }

  // One job at a time: a render can use the whole GPU and many CPU cores.
  async work() {
    for (;;) {
      try {
        const next = this.synced && this.unfinished()[0];
        await (next ? this.run(next) : sleep(200));
      } catch (e) { console.error('Could not process the queue, trying again:', e); await sleep(5000); }
    }
  }

  // Deletes old jobs, and files whose job was deleted while this process was not running.
  async clean() {
    for (;; await sleep(60000)) {
      if (!this.synced) continue;
      try {
        const limit = Date.now() - this.keepHours * 3600000;
        const done = this.all().filter(isFinished).reverse();
        for (const [i, job] of done.entries()) {
          if (i >= MAX_FINISHED || Date.parse(job.status.completionTime) < limit) await this.delete(job);
        }
        const known = new Set([...this.jobs.values()].map((job) => job.metadata.uid));
        for (const name of fs.readdirSync(this.files)) {
          if (/^[0-9a-f-]{36}\./.test(name) && !known.has(name.slice(0, 36))) fs.rmSync(path.join(this.files, name), { force: true });
        }
      } catch (e) { console.error('Could not clean up, trying again:', e); }
    }
  }
}
