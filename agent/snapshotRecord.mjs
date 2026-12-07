/**
 * 快照記錄的寫入(三個平台共用):資料本體存好之後,寫 snapshots/<id>.json。
 *
 * 誰呼叫:
 *   - Android 容器主機(engine/emulator/run.sh):`node snapshotRecord.mjs`
 *   - Windows 主機(winHostMain.ps1):`node snapshotRecord.mjs`
 *   - Web runner:import writeSnapshotRecord
 *
 * 記錄的範本由 API 在送出任務時放進 job.json(snapshot.target.record);這裡只補上
 * 這次存檔的事實(大小、檔案數、任務、時間),並處理兩件只有存檔當下才知道的事:
 *   1. 手動建立快照時,測試人員按「存成快照」那一刻填的名稱 / 備註(snapshot-request.json)。
 *   2. 任務執行期間,使用者在快照分頁改過名稱或備註 —— 不能被這次存檔蓋回去。
 *
 * 環境變數(CLI):PA_BUCKET PA_DATA_REGION PA_PREFIX(tenants/<t>/jobs/<job>)PA_JOB
 *   PA_SNAP_SIZE(位元組)PA_SNAP_FILES(檔案數,選填)
 * stdout 最後一行是 JSON 結果。
 */
import { pathToFileURL } from 'node:url';

/**
 * 純函式:範本 + 既有記錄 + 存檔請求 + 這次的事實 → 新記錄。
 * 既有記錄若是 manual(使用者命名或編輯過),名稱 / 備註 / 網頁版本以它為準。
 */
export function mergeSnapshotRecord({ template, existing, request, facts, now }) {
  const at = now ?? new Date().toISOString();
  const keepUser = existing && existing.kind === 'manual';
  const rec = {
    ...(existing ?? {}),
    ...template,
    ...(keepUser ? pick(existing, ['name', 'notes', 'webVersion']) : {}),
    ...(request ? pick(request, ['name', 'notes', 'webVersion']) : {}),
    // 使用者編輯過(manual)就一直是 manual:不然下一次自動存檔會把它當成自動快照覆寫。
    ...(keepUser ? { kind: 'manual' } : {}),
    sizeBytes: Number(facts?.sizeBytes) || 0,
    ...(Number.isFinite(Number(facts?.files)) && Number(facts.files) > 0 ? { files: Number(facts.files) } : {}),
    ...(facts?.jobId ? { jobId: facts.jobId } : {}),
    createdAt: existing?.createdAt ?? at,
    updatedAt: at,
  };
  for (const k of ['name', 'notes', 'webVersion']) if (rec[k] === '') delete rec[k];
  if (!rec.name) rec.name = existing?.name ?? template?.name ?? '快照';
  return rec;
}

function pick(o, keys) {
  const out = {};
  for (const k of keys) if (typeof o?.[k] === 'string' && o[k].trim()) out[k] = o[k].trim();
  return out;
}

async function getJson(s3, m, bucket, key) {
  try {
    const r = await s3.send(new m.GetObjectCommand({ Bucket: bucket, Key: key }));
    return JSON.parse(await r.Body.transformToString());
  } catch {
    return null;
  }
}

/**
 * 寫記錄。job.json 沒有 snapshot.target 回 { ok:false }(這次本來就不該存)。
 * @param {{ s3:any, m:any, bucket:string, prefix:string, sizeBytes:number, files?:number, jobId?:string }} o
 */
export async function writeSnapshotRecord({ s3, m, bucket, prefix, sizeBytes, files, jobId }) {
  const job = await getJson(s3, m, bucket, `${prefix}/job.json`);
  const target = job?.snapshot?.target;
  if (!target?.recordKey || !target?.record) return { ok: false, reason: 'no-target' };
  const [existing, request] = await Promise.all([
    getJson(s3, m, bucket, target.recordKey),
    getJson(s3, m, bucket, `${prefix}/snapshot-request.json`),
  ]);
  // 存檔那一刻的畫面:把任務的最新即時幀(<job>/live)複製一份到快照旁邊。
  // 快照分頁顯示縮圖,API 再拿它產生摘要。任務被刪了截圖還在(放在 App 底下,不在任務底下)。
  // 舊的摘要是上一份畫面的,換了截圖就要重寫,所以一併清掉。
  const shotKey = `${target.dataBase}.shot`;
  let shot = false;
  try {
    await s3.send(new m.CopyObjectCommand({ Bucket: bucket, Key: shotKey, CopySource: `${bucket}/${encodeURI(`${prefix}/live`)}` }));
    shot = true;
  } catch { /* 沒有即時幀(很早就結束的任務):沒有截圖,其他照存 */ }
  const merged = mergeSnapshotRecord({
    template: { ...target.record, dataBase: target.dataBase },
    existing,
    request,
    facts: { sizeBytes, files, jobId: jobId ?? job.jobId },
  });
  const rec = shot ? { ...merged, shotKey } : merged;
  if (shot) { delete rec.summary; delete rec.summaryModel; delete rec.summaryAt; }
  await s3.send(new m.PutObjectCommand({ Bucket: bucket, Key: target.recordKey, Body: JSON.stringify(rec), ContentType: 'application/json' }));
  return { ok: true, id: rec.id, name: rec.name };
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  (async () => {
    const m = await import('@aws-sdk/client-s3');
    const s3 = new m.S3Client({ region: process.env.PA_DATA_REGION || process.env.AWS_DEFAULT_REGION || 'us-west-2' });
    return writeSnapshotRecord({
      s3, m,
      bucket: process.env.PA_BUCKET,
      prefix: process.env.PA_PREFIX,
      sizeBytes: Number(process.env.PA_SNAP_SIZE || 0),
      files: Number(process.env.PA_SNAP_FILES || 0),
      jobId: process.env.PA_JOB,
    });
  })()
    .then((r) => console.log(JSON.stringify(r)))
    .catch((e) => console.log(JSON.stringify({ ok: false, reason: `error ${e?.message ?? e}` })));
}
