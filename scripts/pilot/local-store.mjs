/**
 * Minimal Upstash-Redis-compatible REST server for the local pilot.
 *
 * Implements the subset of commands this repo uses, on 127.0.0.1 only, and
 * persists to one JSON file. Not for production: single process, no clustering.
 */
import http from 'node:http';
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';

const glob = (p) => new RegExp(`^${p.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*').replace(/\?/g, '.')}$`);

export class LocalStore {
  /** @type {Map<string, {v: any, exp: number}>} exp 0 = never */
  #db = new Map();
  dirty = false;

  constructor(entries = []) { for (const [k, e] of entries) this.#db.set(k, e); }

  #entry(key) {
    const e = this.#db.get(key);
    if (e?.exp && e.exp <= Date.now()) { this.#db.delete(key); return undefined; }
    return e;
  }
  #typed(key, isType, make) {
    let e = this.#entry(key);
    if (!e) { if (!make) return undefined; e = { v: make(), exp: 0 }; this.#db.set(key, e); }
    if (!isType(e.v)) throw new Error('WRONGTYPE Operation against a key holding the wrong kind of value');
    return e;
  }
  #list(key, make) { return this.#typed(key, (v) => Array.isArray(v), make && (() => [])); }
  #hash(key, make) { return this.#typed(key, (v) => v?.h, make && (() => ({ h: {} }))); }
  #zset(key, make) { return this.#typed(key, (v) => v?.z, make && (() => ({ z: {} }))); }
  #string(key) { return this.#typed(key, (v) => typeof v === 'string'); }

  entries() { return [...this.#db.keys()].filter((k) => this.#entry(k)).map((k) => [k, this.#db.get(k)]); }

  exec(command) {
    if (!Array.isArray(command) || command.length === 0) throw new Error('ERR empty command');
    const [rawName, ...rest] = command;
    const name = String(rawName).toUpperCase();
    const a = rest.map((x) => (typeof x === 'object' && x !== null ? JSON.stringify(x) : String(x)));
    const range = (arr, from, to) => {
      const n = arr.length;
      const s = from < 0 ? Math.max(0, n + from) : from;
      const e = to < 0 ? n + to : to;
      return arr.slice(s, e + 1);
    };
    if (!/^(GET|MGET|EXISTS|TTL|LRANGE|LLEN|STRLEN|HGET|HGETALL|ZCARD|ZRANGE|SCAN|KEYS|PING|DBSIZE)$/.test(name)) this.dirty = true;

    switch (name) {
      case 'PING': return 'PONG';
      case 'DBSIZE': return this.entries().length;
      case 'GET': return this.#string(a[0])?.v ?? null;
      case 'MGET': return a.map((k) => { const v = this.#entry(k)?.v; return typeof v === 'string' ? v : null; });
      case 'STRLEN': return this.#string(a[0])?.v.length ?? 0;
      case 'SET': {
        let exp = 0;
        const flags = a.slice(2).map((x) => x.toUpperCase());
        for (let i = 0; i < flags.length; i++) {
          if (flags[i] === 'EX') exp = Date.now() + Number(a[2 + ++i]) * 1000;
          else if (flags[i] === 'PX') exp = Date.now() + Number(a[2 + ++i]);
          else if (flags[i] === 'NX') { if (this.#entry(a[0])) return null; }
          else if (flags[i] === 'XX') { if (!this.#entry(a[0])) return null; }
          else throw new Error('ERR syntax error');
        }
        if (Number.isNaN(exp)) throw new Error('ERR value is not an integer or out of range');
        this.#db.set(a[0], { v: a[1], exp });
        return 'OK';
      }
      case 'DEL': return a.filter((k) => this.#entry(k) && this.#db.delete(k)).length;
      case 'EXISTS': return a.filter((k) => this.#entry(k)).length;
      case 'EXPIRE': case 'PEXPIRE': {
        const e = this.#entry(a[0]);
        if (!e) return 0;
        e.exp = Date.now() + Number(a[1]) * (name === 'EXPIRE' ? 1000 : 1);
        return 1;
      }
      case 'TTL': { const e = this.#entry(a[0]); return !e ? -2 : e.exp ? Math.ceil((e.exp - Date.now()) / 1000) : -1; }
      case 'INCR': case 'INCRBY': {
        const e = this.#string(a[0]);
        const n = Number(e?.v ?? 0) + (name === 'INCR' ? 1 : Number(a[1]));
        if (!Number.isInteger(n)) throw new Error('ERR value is not an integer or out of range');
        this.#db.set(a[0], { v: String(n), exp: e?.exp ?? 0 });
        return n;
      }
      case 'LPUSH': { const e = this.#list(a[0], true); for (const x of a.slice(1)) e.v.unshift(x); return e.v.length; }
      case 'RPUSH': { const e = this.#list(a[0], true); e.v.push(...a.slice(1)); return e.v.length; }
      case 'LLEN': return this.#list(a[0])?.v.length ?? 0;
      case 'LRANGE': return range(this.#list(a[0])?.v ?? [], Number(a[1]), Number(a[2]));
      case 'LTRIM': { const e = this.#list(a[0]); if (e) e.v = range(e.v, Number(a[1]), Number(a[2])); return 'OK'; }
      case 'HSET': {
        const e = this.#hash(a[0], true);
        let added = 0;
        for (let i = 1; i < a.length; i += 2) { if (!(a[i] in e.v.h)) added++; e.v.h[a[i]] = a[i + 1]; }
        return added;
      }
      case 'HGET': return this.#hash(a[0])?.v.h[a[1]] ?? null;
      case 'HGETALL': return Object.entries(this.#hash(a[0])?.v.h ?? {}).flat();
      case 'ZADD': {
        const e = this.#zset(a[0], true);
        let added = 0;
        for (let i = 1; i < a.length; i += 2) { if (!(a[i + 1] in e.v.z)) added++; e.v.z[a[i + 1]] = Number(a[i]); }
        return added;
      }
      case 'ZCARD': return Object.keys(this.#zset(a[0])?.v.z ?? {}).length;
      case 'ZRANGE': {
        let members = Object.entries(this.#zset(a[0])?.v.z ?? {}).sort((x, y) => x[1] - y[1]).map(([m]) => m);
        if (a.slice(3).some((x) => x.toUpperCase() === 'REV')) members = members.reverse();
        return range(members, Number(a[1]), Number(a[2]));
      }
      case 'KEYS': { const re = glob(a[0]); return this.entries().map(([k]) => k).filter((k) => re.test(k)); }
      case 'SCAN': {
        const i = a.findIndex((x) => x.toUpperCase() === 'MATCH');
        const re = glob(i > 0 ? a[i + 1] : '*');
        return ['0', this.entries().map(([k]) => k).filter((k) => re.test(k))];
      }
      case 'EVAL': {
        // Only the "delete the lock if I still own it" script used by the seeds.
        const [script, , key, token] = a;
        if (!/redis\.call\(["']get["']/i.test(script) || !/redis\.call\(["']del["']/i.test(script)) throw new Error('ERR EVAL is not supported by the local pilot store');
        return this.#entry(key)?.v === token && this.#db.delete(key) ? 1 : 0;
      }
      default: throw new Error(`ERR unknown command '${name}'`);
    }
  }
}

/** Start the server. Returns { url, token, store, close }. */
export async function startLocalStore({ file, port = 0, token }) {
  let initial = [];
  if (file && existsSync(file)) {
    try { initial = JSON.parse(readFileSync(file, 'utf8')); } catch { console.warn(`[pilot] ${file} is unreadable, starting empty`); }
  }
  const store = new LocalStore(initial);

  const save = () => {
    if (!file || !store.dirty) return;
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(`${file}.tmp`, JSON.stringify(store.entries()));
    renameSync(`${file}.tmp`, file); // never leave a half-written file
    store.dirty = false;
  };
  const timer = setInterval(save, 5_000);
  timer.unref();

  const run = (cmd) => {
    try { return { result: store.exec(cmd) }; } catch (err) { return { error: err.message }; }
  };

  // Server handlers put whole JSON values in the URL (/set/key/value), hence the header limit.
  const server = http.createServer({ maxHeaderSize: 32 * 1024 * 1024 }, async (req, res) => {
    const send = (status, body) => { res.writeHead(status, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(body)); };
    if (req.headers.authorization !== `Bearer ${token}`) return send(401, { error: 'Unauthorized' });
    try {
      const chunks = [];
      for await (const c of req) chunks.push(c);
      const body = chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : null;
      const path = (req.url || '/').split('?')[0].replace(/^\/|\/$/g, '');
      if (path === 'pipeline' || path === 'multi-exec') return send(200, body.map(run));
      const out = run(path ? path.split('/').map(decodeURIComponent) : body);
      return send(out.error ? 400 : 200, out);
    } catch (err) {
      return send(400, { error: `ERR ${err.message}` });
    }
  });
  await new Promise((ok, fail) => server.once('error', fail).listen(port, '127.0.0.1', ok));

  return {
    url: `http://127.0.0.1:${server.address().port}`,
    token,
    store,
    save,
    close: () => { clearInterval(timer); save(); server.closeAllConnections?.(); return new Promise((r) => server.close(r)); },
  };
}
