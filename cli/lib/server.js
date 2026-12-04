// The local bridge: a small HTTP server on 127.0.0.1 that the CWS Agent
// extension's background worker calls. It serves one job and its files, and
// takes progress, reports and pulled listings. Every request needs the pairing
// key; web pages are turned away by their Origin, and other hosts by Host.
import { createReadStream } from 'node:fs';
import { createServer } from 'node:http';
import { timingSafeEqual } from 'node:crypto';
import { CliError } from './config.js';

export const PORTS = [47615, 47616, 47617, 47618];
const JSON_LIMIT = 5 * 1024 * 1024;
const PULL_LIMIT = 1024 * 1024 * 1024;

const sameKey = (a, b) => {
  const x = Buffer.from(String(a));
  const y = Buffer.from(String(b));
  return x.length === y.length && timingSafeEqual(x, y);
};

function readBody(req, limit) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', (c) => {
      size += c.length;
      if (size > limit) { reject(new Error('too large')); req.destroy(); return; }
      chunks.push(c);
    });
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}

function listen(server, port) {
  return new Promise((resolve, reject) => {
    const fail = (e) => { server.off('listening', ok); reject(e); };
    const ok = () => { server.off('error', fail); resolve(port); };
    server.once('error', fail);
    server.once('listening', ok);
    server.listen(port, '127.0.0.1');
  });
}

/**
 * Starts the bridge for one job on the first free port. onEvent receives
 * { type: 'poll' | 'job' | 'file' | 'progress' | 'report' | 'pull', ... }.
 * files: Map of job path → absolute path on disk.
 */
export async function startBridge({ key, job, files, onEvent }) {
  let claimed = false;
  const server = createServer(async (req, res) => {
    const send = (status, body) => {
      res.writeHead(status, body === undefined ? {} : { 'Content-Type': 'application/json' });
      res.end(body === undefined ? undefined : JSON.stringify(body));
    };
    try {
      // DNS rebinding: only our own address names this server.
      if (!/^(127\.0\.0\.1|localhost):\d+$/.test(req.headers.host ?? '')) return send(403, { error: 'Wrong host' });
      // Pages send their own Origin; only the extension's is accepted.
      const origin = req.headers.origin;
      if (origin && !origin.startsWith('chrome-extension://')) return send(403, { error: 'Only the CWS Agent extension may call this bridge' });
      const auth = /^Bearer (.+)$/.exec(req.headers.authorization ?? '')?.[1];
      if (!auth || !sameKey(auth, key)) return send(401, { error: 'Wrong pairing key' });

      const url = new URL(req.url ?? '/', 'http://127.0.0.1');
      const extensionId = origin?.slice('chrome-extension://'.length) ?? null;

      if (req.method === 'GET' && url.pathname === '/v1/job') {
        // Peek: a console tab asks whether any job is waiting (no item, nothing claimed),
        // so the extension can use (or quietly open) that item's tab instead of the CLI opening another.
        if (req.headers['x-cwsagent-peek'] === '1') {
          onEvent({ type: 'peek', extensionId });
          if (!job || claimed) return send(204);
          return send(200, { job: { id: job.id, kind: job.kind, store: job.store, itemId: job.itemId } });
        }
        const item = String(req.headers['x-cwsagent-item'] ?? '');
        const install = String(req.headers['x-cwsagent-install'] ?? '');
        onEvent({ type: 'poll', item, install, extensionId });
        if (!job || item !== job.itemId || claimed) return send(204);
        // One page takes the job: a second tab of the same item (the one the CLI
        // opened next to a tab already waiting) gets nothing.
        claimed = true;
        onEvent({ type: 'job', install, extensionId });
        return send(200, { job: { ...job, files: job.files.map(({ path, size, type }) => ({ path, size, type })) } });
      }

      if (req.method === 'GET' && url.pathname === '/v1/file') {
        if (url.searchParams.get('job') !== job.id) return send(404, { error: 'No such job' });
        const path = url.searchParams.get('path') ?? '';
        const abs = files.get(path);
        if (!abs) return send(404, { error: 'Not a file of this job' });
        const entry = job.files.find((f) => f.path === path);
        onEvent({ type: 'file', path });
        res.writeHead(200, { 'Content-Type': entry?.type ?? 'application/octet-stream', ...(entry ? { 'Content-Length': entry.size } : {}) });
        createReadStream(abs).on('error', () => res.destroy()).pipe(res);
        return;
      }

      if (req.method === 'POST' && url.pathname === '/v1/progress') {
        const body = JSON.parse((await readBody(req, JSON_LIMIT)).toString('utf8') || '{}');
        if (body.job !== job.id) return send(404, { error: 'No such job' });
        onEvent({ type: 'progress', text: String(body.text ?? ''), facts: body.facts ?? null });
        return send(200, { ok: true });
      }

      if (req.method === 'POST' && url.pathname === '/v1/report') {
        const body = JSON.parse((await readBody(req, JSON_LIMIT)).toString('utf8') || '{}');
        if (body.job !== job.id) return send(404, { error: 'No such job' });
        onEvent({
          type: 'report', tab: body.tab ?? null, done: !!body.done, loginRequired: !!body.loginRequired,
          records: Array.isArray(body.records) ? body.records : [], browser: body.browser ?? null, item: body.item ?? null, extensionId,
        });
        return send(200, { ok: true });
      }

      if (req.method === 'POST' && url.pathname === '/v1/pull') {
        if (url.searchParams.get('job') !== job.id || job.kind !== 'pull') return send(404, { error: 'No such job' });
        const zip = await readBody(req, PULL_LIMIT);
        onEvent({ type: 'pull', zip });
        return send(200, { ok: true });
      }

      return send(404, { error: 'Not found' });
    } catch (e) {
      if (!res.headersSent) send(400, { error: e.message });
    }
  });

  for (const port of PORTS) {
    try {
      await listen(server, port);
      return { port, close: () => new Promise((r) => { server.closeAllConnections?.(); server.close(() => r()); }) };
    } catch (e) {
      if (e.code !== 'EADDRINUSE') throw e;
    }
  }
  throw new CliError(`Ports ${PORTS[0]}–${PORTS.at(-1)} are all busy. Is another cwsagent push or pull still running?`);
}
