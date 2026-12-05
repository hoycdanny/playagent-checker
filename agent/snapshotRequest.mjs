/**
 * 手動建立快照的兩個訊號(兩個 runner 共用):
 *   1. 測試人員按了「存成快照」→ API 寫 <job>/snapshot-request.json → runner 收尾(state=pass),
 *      主機 / web runner 依 job.json 的快照計畫存檔。
 *   2. 時間上限(job.json snapshot.manualMinutes,預設 30)到了還沒按 → 收尾、不存。
 *
 * 只有 job.json 的 snapshot.target.on === 'request' 時才有作用;其他任務 active=false,
 * 兩個檢查都直接回 false,不多打 S3。
 */
export function createSnapshotWatch({ s3, bucket, prefix, GetObjectCommand, job, now = () => Date.now() }) {
  const active = job?.snapshot?.target?.on === 'request';
  const minutes = Math.max(5, Math.min(180, Number(job?.snapshot?.manualMinutes) || 30));
  const deadline = now() + minutes * 60_000;
  let seen = false;
  let checkedAt = 0;
  return {
    active,
    minutes,
    /** 測試人員按了「存成快照」嗎(maxAgeMs 內用快取)。 */
    async requested(maxAgeMs = 2000) {
      if (!active) return false;
      if (seen) return true;
      if (maxAgeMs && now() - checkedAt < maxAgeMs) return false;
      checkedAt = now();
      try {
        await s3.send(new GetObjectCommand({ Bucket: bucket, Key: `${prefix}/snapshot-request.json` }));
        seen = true;
      } catch { /* 還沒按 */ }
      return seen;
    },
    /** 手動模式的時間上限到了嗎。 */
    expired() {
      return active && now() > deadline;
    },
  };
}
