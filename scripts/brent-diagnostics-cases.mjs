import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { readFile } from 'node:fs/promises';

export async function testBrentDiagnostics(diagnostics, mcp) {
  const db = new DatabaseSync(':memory:');
  try {
    db.exec(await readFile('drizzle/0002_brent_snapshot_diagnostics.sql', 'utf8'));
    const binding = {
      prepare: sql => ({bind: (...args) => ({sql, args})}),
      batch: async commands => commands.map(({sql, args}) => {
        const statement = db.prepare(sql);
        if (sql.startsWith('SELECT')) return {results:statement.all(...args)};
        statement.run(...args);
        return {results:[]};
      }),
    };
    const utcDay = new Date(Date.now() - 86400000).toISOString().slice(0,10);
    const premarket = utcDay + 'T01:15:02.000Z';
    const limit = {code:'UPSTREAM_HTTP',http_status:429,source_url:'https://query1.finance.yahoo.com/v8/finance/chart/BZ%3DF'};
    const metric = {source:'新浪财经',primary_error:limit,as_of:utcDay+'T01:15:00.000Z',
      quality:'available',instrument_changed:true,delivery:'upstream',provider_symbol:'hf_OIL'};
    const run = fn => diagnostics.runWithBrentDiagnostics(binding, fn);
    const write = (q,time)=>run(()=>diagnostics.recordBrentObservation(q,time,true));
    assert.equal(await write(metric, '2001-01-01T01:15:00.000Z'), 'recorded');
    assert.equal(await write(metric, premarket), 'recorded');
    assert.equal(await write({...metric,delivery:'memory_cache'}, premarket), 'recorded');
    assert.equal(await write({...metric,delivery:'durable_cache',degraded:true,stale:true,quality:'degraded',
      upstream_error:{causes:[{...limit,http_status:503}]}},utcDay+'T01:30:00.000Z'), 'recorded');
    const pre = await run(()=>mcp.callMarketTool('get_brent_diagnostics',{limit:1}));
    assert.equal(pre.summary.observations, 2);
    assert.equal(pre.summary.primary_rate_limited, 1);
    assert.equal(pre.summary.instrument_changed, 2);
    assert.equal(pre.truncated,true);
    assert.equal(pre.observations[0].quote_age_seconds,2);
    const all = await run(()=>mcp.callMarketTool('get_brent_diagnostics',{window:'all'}));
    assert.equal(all.summary.degraded,1);
    assert.equal(all.summary.stale,1);
    assert.equal(all.observations[0].primary_http_status,503);
    assert.equal(all.observations.find(row=>row.delivery==='memory_cache').primary_status,'not_requested');
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM brent_snapshot_diagnostics').get().n,3);
    await assert.rejects(()=>mcp.callMarketTool('get_brent_diagnostics',{limit:999}), /limit/);
    await assert.rejects(()=>mcp.callMarketTool('get_brent_diagnostics'), /不可用/);
    db.exec('DROP TABLE brent_snapshot_diagnostics');
    assert.equal(await write(metric,premarket), 'write_failed');
    console.log('PASS: Brent MCP diagnostics storage, rolling retention, premarket window, primary failures and cache observations');
  } finally { db.close(); }
}
