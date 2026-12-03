// Writes a ZIP (from `cwsagent pull`) into a folder. Stored and deflated
// entries only, which is all CWS Agent writes. Entry names that would escape
// the folder are refused.
import { mkdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, resolve, sep } from 'node:path';
import { inflateRawSync } from 'node:zlib';

/** Entries of a ZIP buffer; only: a name filter, so other entries aren't inflated. */
export function entries(buf, only = () => true) {
  let eocd = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 65557); i--) if (buf.readUInt32LE(i) === 0x06054b50) { eocd = i; break; }
  if (eocd < 0) throw new Error('The pulled listing is not a ZIP');
  const out = [];
  let p = buf.readUInt32LE(eocd + 16);
  for (let n = buf.readUInt16LE(eocd + 10); n > 0; n--) {
    const method = buf.readUInt16LE(p + 10);
    const size = buf.readUInt32LE(p + 20);
    const nameLen = buf.readUInt16LE(p + 28);
    const extra = buf.readUInt16LE(p + 30);
    const comment = buf.readUInt16LE(p + 32);
    const local = buf.readUInt32LE(p + 42);
    const name = buf.toString('utf8', p + 46, p + 46 + nameLen);
    p += 46 + nameLen + extra + comment;
    if (name.endsWith('/') || !only(name)) continue;
    const start = local + 30 + buf.readUInt16LE(local + 26) + buf.readUInt16LE(local + 28);
    const raw = buf.subarray(start, start + size);
    if (method !== 0 && method !== 8) throw new Error(`${name}: unsupported compression`);
    out.push({ name, data: method === 8 ? inflateRawSync(raw) : raw });
  }
  return out;
}

/** Replaces `target` with the ZIP's contents. Returns the number of files written. */
export function extractTo(buf, target) {
  const list = entries(buf);
  const root = resolve(target);
  const temp = `${root}.tmp-${process.pid}`;
  rmSync(temp, { recursive: true, force: true });
  for (const { name, data } of list) {
    const file = resolve(temp, name);
    if (!file.startsWith(temp + sep)) throw new Error(`Refused a file outside the folder: ${name}`);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, data);
  }
  mkdirSync(temp, { recursive: true });
  rmSync(root, { recursive: true, force: true });
  renameSync(temp, root);
  return list.length;
}
