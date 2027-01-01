// What the website, the API and the renderer share.
import fs from 'node:fs';
import path from 'node:path';
import { pipeline } from 'node:stream/promises';

export const TYPES = {
  html: 'text/html; charset=utf-8', js: 'text/javascript; charset=utf-8', css: 'text/css; charset=utf-8',
  json: 'application/json', svg: 'image/svg+xml', png: 'image/png', jpg: 'image/jpeg', webp: 'image/webp',
  gif: 'image/gif', mp4: 'video/mp4', glb: 'model/gltf-binary', woff2: 'font/woff2', txt: 'text/plain; charset=utf-8', md: 'text/markdown; charset=utf-8',
};

export class HttpError extends Error {
  constructor(status, message, headers = {}) { super(message); this.status = status; this.headers = headers; }
}

export const send = (res, type, text) => { res.writeHead(200, { 'content-type': type }); res.end(text); };

export const json = (res, status, body, headers = {}) => {
  res.writeHead(status, { 'content-type': TYPES.json, ...headers }); res.end(JSON.stringify(body, null, 2) + '\n');
};

export async function readBody(req, max) {
  const parts = []; let size = 0;
  for await (const part of req) {
    size += part.length;
    if (size > max) throw new HttpError(413, `The body can be ${max} bytes at most`);
    parts.push(part);
  }
  return Buffer.concat(parts).toString();
}

export async function sendFile(req, res, file, { status = 200, headers = {} } = {}) {
  const stat = fs.statSync(file);
  headers = {
    'content-type': TYPES[path.extname(file).slice(1)] ?? 'application/octet-stream',
    'cache-control': 'no-cache', 'last-modified': stat.mtime.toUTCString(), 'accept-ranges': 'bytes', ...headers,
  };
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
