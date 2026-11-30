import { AsyncLocalStorage } from 'node:async_hooks';
import { DataError } from '../lib/upstream';

const context = new AsyncLocalStorage<D1Database | undefined>();
export function runWithBrentDiagnostics<T>(db: D1Database | undefined, work: () => T) {
  return context.run(db, work);
}

const retentionDays = 14;
const dayMs = 86_400_000;
export function brentObservation(metric: any, observedAt: string, refresh: boolean) {
  const now = Date.parse(observedAt);
  const quoteTime = Date.parse(metric.as_of ?? '');
  // Asia/Shanghai is UTC+8 throughout this rolling retention window.
  const beijingClock = new Date(now + 8 * 3_600_000).toISOString().slice(11, 16);
  const unavailable = metric.quality === 'unavailable';
  const degraded = metric.degraded === true;
  const fromCache = metric.delivery === 'memory_cache' || metric.delivery === 'durable_cache';
  let primaryError = metric.primary_error;
  if (degraded || unavailable) {
    // The payload may describe a previous success. Only the latest failed attempt is evidence.
    const failure = metric.upstream_error;
    primaryError = failure?.causes?.find((issue: any) => issue.source_url?.includes('.finance.yahoo.com/'));
    if (!primaryError && failure?.source_url?.includes('.finance.yahoo.com/')) primaryError = failure;
  }
  const primaryStatus = fromCache && !degraded ? 'not_requested'
    : primaryError?.http_status === 429 ? 'rate_limited'
    : primaryError?.code === 'STALE_QUOTE' ? 'stale_quote'
    : primaryError ? 'failed'
    : metric.delivery === 'upstream' && metric.source === 'Yahoo Finance' ? 'ok' : 'unknown';
  return {
    observed_at: observedAt, premarket: beijingClock >= '09:00' && beijingClock < '09:30',
    refresh_requested: refresh, primary_status: primaryStatus,
    primary_error_code: primaryStatus === 'not_requested' ? null : primaryError?.code ?? null,
    primary_http_status: primaryStatus === 'not_requested' ? null : primaryError?.http_status ?? null,
    source: metric.source ?? null, instrument_id: metric.instrument_id ?? null,
    provider_symbol: metric.provider_symbol ?? null, contract_code: metric.contract_code ?? null,
    instrument_changed: metric.instrument_changed === true, delivery: metric.delivery ?? null,
    as_of: metric.as_of ?? null, fetched_at: metric.fetched_at ?? null,
    quote_age_seconds: Number.isFinite(quoteTime) && quoteTime <= now ? Math.floor((now - quoteTime) / 1000) : null,
    freshness: metric.freshness?.status ?? null, stale: metric.stale === true,
    quality: metric.quality ?? 'unknown', degraded,
  };
}

export async function recordBrentObservation(metric: any, observedAt: string, refresh: boolean) {
  const db = context.getStore();
  if (!db || !metric) return 'unavailable';
  try {
    const observation = brentObservation(metric, observedAt, refresh);
    const cutoff = new Date(Date.parse(observedAt) - retentionDays * dayMs).toISOString();
    await db.batch([
      db.prepare('INSERT INTO brent_snapshot_diagnostics (id,observed_at,premarket,payload) VALUES (?,?,?,?)')
        .bind(crypto.randomUUID(), observedAt, Number(observation.premarket), JSON.stringify(observation)),
      db.prepare('DELETE FROM brent_snapshot_diagnostics WHERE observed_at < ?').bind(cutoff),
    ]);
    return 'recorded';
  } catch {
    // Logging failure must not interrupt the quote or look like a successful write.
    return 'write_failed';
  }
}

export async function getBrentDiagnostics({days = 7, window = 'premarket', limit = 30}: {
  days?: number; window?: string; limit?: number;
} = {}) {
  if (!Number.isInteger(days) || days < 1 || days > retentionDays || !Number.isInteger(limit)
      || limit < 1 || limit > 100 || !['all', 'premarket'].includes(window)) {
    throw new DataError({code:'INVALID_ARGUMENT', message:'days 应为 1–14，limit 应为 1–100，window 应为 premarket 或 all', retryable:false});
  }
  const db = context.getStore();
  if (!db) throw new DataError({code:'STORAGE_UNAVAILABLE', message:'布油诊断存储不可用', retryable:true});
  const until = new Date().toISOString();
  const since = new Date(Date.parse(until) - days * dayMs).toISOString();
  const where = 'FROM brent_snapshot_diagnostics WHERE observed_at BETWEEN ? AND ?' + (window === 'premarket' ? ' AND premarket=1' : '');
  const count = (field: string) => 'COUNT(CASE WHEN ' + field + ' THEN 1 END)';
  const query = `SELECT COUNT(*) AS observations,
    ${count("json_extract(payload,'$.primary_status')='rate_limited'")} AS primary_rate_limited,
    ${count("json_extract(payload,'$.instrument_changed')=1")} AS instrument_changed,
    ${count("json_extract(payload,'$.stale')=1")} AS stale,
    ${count("json_extract(payload,'$.degraded')=1")} AS degraded,
    ${count("json_extract(payload,'$.quality')='unavailable'")} AS unavailable ${where}`;
  const [totals, rows] = await db.batch([
    db.prepare(query).bind(since, until),
    db.prepare('SELECT payload ' + where + ' ORDER BY observed_at DESC,id DESC LIMIT ?').bind(since, until, limit),
  ]);
  const summary = totals.results[0] as Record<string,number>;
  return {since, until, window, timezone:'Asia/Shanghai', retention_days:retentionDays,
    scope:'每次成功组装的 MCP get_market_snapshot 调用各记一次，含报价不可用的快照。盘前筛选按北京时间 09:00–09:29，不判定是否为交易日。统计项可重叠。',
    summary, truncated:summary.observations > rows.results.length,
    observations:(rows.results as {payload:string}[]).map(row=>JSON.parse(row.payload))};
}
