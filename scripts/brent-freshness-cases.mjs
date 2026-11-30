import assert from 'node:assert/strict';

export function testBrentFreshness(freshness) {
  const futures = {instrument_id:'brent_front_month_continuous'};
  const cfd = {instrument_id:'brent_sina_cfd'};
  const check = (quote, asOf, now) => freshness({...quote, as_of:asOf}, 'commodity', Date.parse(now));

  // Monday 09:15 Beijing, while it is still Sunday on the trading venue clock.
  const winter = '2026-11-30T01:15:00Z';
  const friday = '2026-11-27T18:00:00Z';
  const previous = check(futures, friday, winter);
  assert.equal(previous.expected_date, '2026-11-30');
  assert.equal(previous.session_status, 'regular_trading');
  assert.equal(previous.stale, true);
  assert.equal(check(futures, '2026-11-30T01:10:00Z', winter).stale, false);
  assert.equal(check(futures, '2026-07-12T22:01:00Z', '2026-07-12T22:02:00Z').expected_date, '2026-07-13');

  const last = '2026-12-04T21:59:00Z';
  assert.equal(check(futures, last, '2026-12-06T22:59:00Z').status, 'latest_session');
  assert.equal(check(futures, last, '2026-12-06T23:02:00Z').status, 'awaiting_update');
  assert.equal(check(futures, friday, '2026-12-05T09:00:00Z').stale, true);
  const maintenance = check(futures, '2026-11-30T21:59:00Z', '2026-11-30T22:35:00Z');
  assert.equal(maintenance.session_status, 'regular_maintenance');
  assert.equal(maintenance.status, 'latest_session');
  assert.equal(maintenance.calendar_verified, false);
  assert.equal(check({...futures, provider_delay_minutes:10}, '2026-11-30T00:59:00Z', winter).stale, true);

  assert.equal(check(cfd, friday, winter).stale, true);
  const currentCFD = check(cfd, '2026-11-30T01:14:00Z', winter);
  assert.equal(currentCFD.session_status, 'unknown');
  assert.equal(currentCFD.expected_date, null);
  assert.equal(currentCFD.status, 'recent_quote');
  assert.equal(check(cfd, null, winter).status, 'unknown');
  assert.equal(check(cfd, '2026-11-30T02:00:00Z', winter).status, 'invalid_time');
  assert.equal(check({exchange:'NYMEX', instrument_id:'nymex_bz_202701'}, friday, winter).stale,true);
}
