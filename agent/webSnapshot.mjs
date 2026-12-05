/**
 * Web 的 per-app 狀態快照:瀏覽器的 cookie、localStorage 與 IndexedDB。
 *
 * 為什麼需要:網頁遊戲每次測試都是全新的瀏覽器(Fargate task 用完即丟),AI 每次都要重走
 * 「登入 → 新手教學 → 關公告」。這些狀態全都在瀏覽器儲存裡:
 *   - cookie:登入 session(大多數網站)
 *   - localStorage:前端框架的 token、設定、「已看過教學」旗標
 *   - IndexedDB:Unity WebGL 的 PlayerPrefs 與存檔(/idbfs)、Firebase 登入、大型快取
 * 存起來,下次測試先還原再開網址,就從「已登入、走過教學」開始。
 *
 * 範圍刻意不含 sessionStorage(分頁關掉就沒了,網站本來就不期待它留著)與 HTTP 快取
 * (只影響速度,不影響狀態;而且可能很大)。
 *
 * S3 佈局(與 infra/lambda/api/snapshots.ts 的 WEB_NAME_RE 必須一致):
 *   tenants/<t>/apps/<appId>/websnap-<host>-<w>x<h>.json        完整狀態(單一物件 = 原子寫入)
 *   tenants/<t>/apps/<appId>/websnap-<host>-<w>x<h>.meta.json   摘要(快照分頁看的;不含任何值)
 * key 帶主機名與視埠:不同網站的 cookie 不能混用;RWD 網站換視埠可能是另一套版面與狀態。
 *
 * 與 Android / Windows 快照相同的規則:use 預設關、save 預設開、只在 pass 時建立。
 */

/** 快照主體 key(不含副檔名)。任何一段不合形狀回 null —— 不要猜。 */
export function webSnapBase({ tenantId, appId, url, width, height }) {
  const ok = (s) => typeof s === 'string' && /^[A-Za-z0-9_-]{1,120}$/.test(s);
  if (!ok(tenantId) || !ok(appId)) return null;
  let host = '';
  try { host = new URL(String(url)).hostname.toLowerCase(); } catch { return null; }
  if (!/^[a-z0-9.-]{1,200}$/.test(host)) return null;
  const w = Number(width), h = Number(height);
  if (!Number.isInteger(w) || !Number.isInteger(h) || w <= 0 || h <= 0) return null;
  return `tenants/${tenantId}/apps/${appId}/websnap-${host}-${w}x${h}`;
}

/**
 * 摘要:只有名稱、數量與大小,**沒有任何值**。
 * cookie 與 localStorage 的值就是登入 token;摘要會顯示在前端,不能把它們帶出去。
 */
export function summarizeWebState(snap) {
  const cookies = (snap?.state?.cookies ?? []).map((c) => ({
    domain: String(c.domain ?? ''),
    name: String(c.name ?? ''),
    expires: Number.isFinite(c.expires) && c.expires > 0 ? new Date(c.expires * 1000).toISOString() : 'session',
    httpOnly: !!c.httpOnly,
    secure: !!c.secure,
  }));
  const local = (snap?.state?.origins ?? []).map((o) => ({
    origin: String(o.origin ?? ''),
    keys: (o.localStorage ?? []).length,
    bytes: (o.localStorage ?? []).reduce((a, kv) => a + String(kv.name ?? '').length + String(kv.value ?? '').length, 0),
    names: (o.localStorage ?? []).map((kv) => String(kv.name ?? '')).slice(0, 50),
  }));
  const idb = [];
  for (const o of snap?.idb ?? []) {
    for (const db of o.dbs ?? []) {
      idb.push({
        origin: String(o.origin ?? ''),
        name: String(db.name ?? ''),
        version: Number(db.version) || 1,
        stores: (db.stores ?? []).map((s) => ({ name: String(s.name ?? ''), records: (s.records ?? []).length })),
      });
    }
  }
  return { cookies, localStorage: local, indexedDB: idb };
}

// ── 瀏覽器端(page.evaluate 執行;不能引用外部變數) ─────────────────────────────

/**
 * 在頁面裡把這個 origin 的 IndexedDB 全部讀出來。
 * 值用「帶標籤」的 JSON 表示:二進位(Unity 的存檔就是 Uint8Array)轉 base64,Date / Blob 也各有標籤。
 * 超過 maxBytes 就停手並標 truncated —— 寧可不存,也不要存一份缺資料的狀態。
 */
export async function browserDumpIdb(maxBytes) {
  const out = { origin: location.origin, dbs: [], bytes: 0, truncated: false, error: '' };
  if (!('indexedDB' in self) || typeof indexedDB.databases !== 'function') return out;
  const b64 = (u8) => { let s = ''; for (let i = 0; i < u8.length; i += 0x8000) s += String.fromCharCode.apply(null, u8.subarray(i, i + 0x8000)); return btoa(s); };
  const enc = async (v) => {
    if (v === null || typeof v !== 'object') return v;
    if (v instanceof Date) return { __pa: 'date', v: v.getTime() };
    if (v instanceof ArrayBuffer) return { __pa: 'ab', b: b64(new Uint8Array(v)) };
    if (ArrayBuffer.isView(v)) return { __pa: 'ta', t: v.constructor.name, b: b64(new Uint8Array(v.buffer, v.byteOffset, v.byteLength)) };
    if (typeof Blob !== 'undefined' && v instanceof Blob) return { __pa: 'blob', type: v.type, b: b64(new Uint8Array(await v.arrayBuffer())) };
    if (Array.isArray(v)) { const a = []; for (const x of v) a.push(await enc(x)); return a; }
    if (v instanceof Map) { const a = []; for (const [k, x] of v) a.push([await enc(k), await enc(x)]); return { __pa: 'map', v: a }; }
    if (v instanceof Set) { const a = []; for (const x of v) a.push(await enc(x)); return { __pa: 'set', v: a }; }
    const o = {};
    for (const k of Object.keys(v)) o[k] = await enc(v[k]);
    return o;
  };
  const req = (r) => new Promise((res, rej) => { r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); });
  try {
    for (const info of await indexedDB.databases()) {
      if (!info.name) continue;
      const db = await req(indexedDB.open(info.name));
      const d = { name: info.name, version: db.version, stores: [] };
      for (const sn of Array.from(db.objectStoreNames)) {
        const tx = db.transaction(sn, 'readonly');
        const st = tx.objectStore(sn);
        const s = {
          name: sn, keyPath: st.keyPath, autoIncrement: st.autoIncrement,
          indexes: Array.from(st.indexNames).map((n) => { const ix = st.index(n); return { name: n, keyPath: ix.keyPath, unique: ix.unique, multiEntry: ix.multiEntry }; }),
          records: [],
        };
        const [keys, vals] = await Promise.all([req(st.getAllKeys()), req(st.getAll())]);
        for (let i = 0; i < keys.length; i++) {
          const rec = [await enc(keys[i]), await enc(vals[i])];
          out.bytes += JSON.stringify(rec).length;
          if (out.bytes > maxBytes) { out.truncated = true; break; }
          s.records.push(rec);
        }
        d.stores.push(s);
        if (out.truncated) break;
      }
      db.close();
      out.dbs.push(d);
      if (out.truncated) break;
    }
  } catch (e) {
    out.error = String(e && e.message || e);
  }
  return out;
}

/** 在頁面裡把 browserDumpIdb 的結果寫回(同一個 origin)。回寫入的筆數。 */
export async function browserRestoreIdb(dump) {
  const unb64 = (s) => { const bin = atob(s); const u8 = new Uint8Array(bin.length); for (let i = 0; i < bin.length; i++) u8[i] = bin.charCodeAt(i); return u8; };
  const dec = (v) => {
    if (v === null || typeof v !== 'object') return v;
    if (Array.isArray(v)) return v.map(dec);
    switch (v.__pa) {
      case 'date': return new Date(v.v);
      case 'ab': return unb64(v.b).buffer;
      case 'ta': { const u8 = unb64(v.b); const C = self[v.t] || Uint8Array; return C === Uint8Array ? u8 : new C(u8.buffer, 0, u8.byteLength / (C.BYTES_PER_ELEMENT || 1)); }
      case 'blob': return new Blob([unb64(v.b)], { type: v.type || '' });
      case 'map': return new Map(v.v.map(([k, x]) => [dec(k), dec(x)]));
      case 'set': return new Set(v.v.map(dec));
      default: { const o = {}; for (const k of Object.keys(v)) o[k] = dec(v[k]); return o; }
    }
  };
  const req = (r) => new Promise((res, rej) => { r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); });
  let n = 0;
  for (const d of dump.dbs || []) {
    await req(indexedDB.deleteDatabase(d.name)).catch(() => {});
    const open = indexedDB.open(d.name, d.version || 1);
    open.onupgradeneeded = () => {
      const db = open.result;
      for (const s of d.stores) {
        const st = db.createObjectStore(s.name, { ...(s.keyPath !== null && s.keyPath !== undefined ? { keyPath: s.keyPath } : {}), autoIncrement: !!s.autoIncrement });
        for (const ix of s.indexes || []) st.createIndex(ix.name, ix.keyPath, { unique: !!ix.unique, multiEntry: !!ix.multiEntry });
      }
    };
    const db = await req(open);
    for (const s of d.stores) {
      if (!s.records.length) continue;
      const tx = db.transaction(s.name, 'readwrite');
      const st = tx.objectStore(s.name);
      const inline = s.keyPath !== null && s.keyPath !== undefined;
      for (const [k, v] of s.records) { if (inline) st.put(dec(v)); else st.put(dec(v), dec(k)); n++; }
      await new Promise((res, rej) => { tx.oncomplete = res; tx.onerror = () => rej(tx.error); tx.onabort = () => rej(tx.error); });
    }
    db.close();
  }
  return n;
}

// ── Node 端 ────────────────────────────────────────────────────────────────────

/**
 * 從開著的 context 擷取狀態。IndexedDB 要在該 origin 的頁面裡才讀得到,
 * 所以走過主頁面與每個 frame(遊戲常放在 iframe 裡,而 iframe 是另一個 origin)。
 */
export async function captureWebState(context, page, { maxIdbBytes = 48 << 20, log = () => {} } = {}) {
  const state = await context.storageState();
  const idb = [];
  const seen = new Set();
  let budget = maxIdbBytes;
  for (const f of page.frames()) {
    let origin = '';
    try { origin = new URL(f.url()).origin; } catch { continue; }
    if (!/^https?:/.test(origin) || seen.has(origin)) continue;
    seen.add(origin);
    const d = await f.evaluate(browserDumpIdb, budget).catch((e) => ({ origin, dbs: [], bytes: 0, truncated: false, error: String(e?.message || e) }));
    if (d.error) log(`[snapshot] IndexedDB 讀取失敗(${origin}):${d.error.slice(0, 160)}`);
    if (d.truncated) {
      // 缺一半的存檔比沒有更糟(遊戲讀到壞資料會當成新玩家,或直接報錯)。整個 origin 不收。
      log(`[snapshot] ${origin} 的 IndexedDB 超過 ${Math.round(maxIdbBytes / 1048576)} MB,這個 origin 的 IndexedDB 不存`);
      continue;
    }
    budget -= d.bytes;
    if (d.dbs.length) idb.push({ origin, dbs: d.dbs });
  }
  return { state, idb };
}

/**
 * 還原 IndexedDB:對每個 origin 開一個「不連到真站」的空白頁(page.route 攔截),寫完再離開。
 * 不直接開真網址的理由:遊戲一載入就會讀 IndexedDB,先開真站再寫等於寫得太晚。
 */
export async function restoreIdb(page, idb, { log = () => {} } = {}) {
  let total = 0;
  for (const o of idb ?? []) {
    const url = `${o.origin}/__playagent_restore__`;
    const handler = (route) => route.fulfill({ status: 200, contentType: 'text/html', body: '<!doctype html><title>restore</title>' });
    try {
      await page.route(url, handler);
      await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 20_000 });
      const n = await page.evaluate(browserRestoreIdb, o);
      total += n;
      log(`[snapshot] 已還原 ${o.origin} 的 IndexedDB:${o.dbs.length} 個資料庫、${n} 筆`);
    } catch (e) {
      log(`[snapshot] 還原 ${o.origin} 的 IndexedDB 失敗:${String(e?.message || e).slice(0, 200)}`);
    } finally {
      await page.unroute(url, handler).catch(() => {});
    }
  }
  return total;
}
