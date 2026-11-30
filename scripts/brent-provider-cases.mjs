import assert from 'node:assert/strict';

const quotePage = `<h1>New York Mercantile Exchange &#xB7; BZ</h1>
 <span id="fcMonth">February 2027</span><span id="fcSymbol">BZG27</span>
 <span id="coLast">$91.86 <small>/ bbl</small></span>
 <span>Prev. settlement</span><span>90.84</span><span>Expires</span><span>Dec 30, 2026</span>
 <div id="coUpdated">Nov 29, 10:38 PM UTC-6</div>
 <div id="coStatus">NYMEX · Delayed 10 min</div>nearbyContract: "BZG27"`;
const chart={chartData:{interval:'1d',labels:['2026-11-25','2026-11-27'],data:[90.64,90.84],asOf:'2026-11-27'}};
export async function testBrentProvider(b,market,cache){
 const clock=Date.now,realFetch=globalThis.fetch;
 try {
  Date.now=()=>Date.parse('2026-11-30T04:49:00Z');
  const quote=b.parseDatedBrent(quotePage);
  assert.equal(quote.as_of,'2026-11-30T04:38:00.000Z');
  assert.equal(quote.contract_month,'2027-02');
  assert.equal(quote.contract_match,'unknown');
  assert.equal(quote.previous_close,90.84);
  assert.equal(b.parseDatedBrent(quotePage,'BZG27').contract_match,'exact');
  assert.throws(()=>b.parseDatedBrent(quotePage,'BZJ27'));
  assert.throws(()=>b.parseDatedBrent(quotePage.replace('February 2027','March 2027')));
  assert.throws(()=>b.parseDatedBrent(quotePage.replace('Mercantile','Stock')));
  assert.throws(()=>b.parseDatedBrent(quotePage.replace('Nov 29','Nov 31')));
  assert.throws(()=>b.parseDatedBrent(quotePage.replace('UTC-6','')));
  assert.equal(b.yahooBrentCode({symbol:'BZ=F',currency:'USD',exchangeName:'NYM',shortName:'Brent Crude Oil Feb 2027'}),'BZG27');
  assert.equal(b.yahooBrentCode({symbol:'BZ=F',currency:'USD',exchangeName:'NYM',shortName:'Brent Crude Oil Last Day Financial Futures'}),null);
  assert.throws(()=>b.parseBrentHistory({chartData:{...chart.chartData,labels:['2026-11-25','2026-11-25']}}));
  let html=quotePage,seenContract=null,failBars=false;
  globalThis.fetch=async(url,init)=>{
   if(url.includes('/price-history')){
    seenContract=init.body.get('contract');
    return failBars?new Response('outage',{status:503}):Response.json(chart);
   }
   if(url.includes('farmbucks'))return new Response(html);
   if(url.includes('sinajs'))return new Response(Buffer.concat([Buffer.from('var hq_str_hf_OIL="91.9,,91,92,93,90,12:48:00,91,91,0,2,2,2026-11-30,'),Buffer.from([0xb2,0xbc,0xc2,0xd7,0xcc,0xd8]),Buffer.from('";')]));
   return new Response('limit',{status:429});
  };
  cache.clearQuoteMemory();
  const result=await market.marketHistory('brent',true);
  assert.equal(result.contract_code,'BZG27');
  assert.equal(result.primary_error.http_status,429);
  assert.equal(result.time_precision,'minute');
  assert.equal(result.history_available,true);
  assert.equal(seenContract,'BZG27');
  assert.deepEqual(result.futures_history.history,[{date:'2026-11-25',value:90.64},{date:'2026-11-27',value:90.84}]);
  html=html.replace('10:38 PM','08:00 PM');
  const cfd=await market.marketHistory('brent',true);
  assert.equal(cfd.provider_symbol,'hf_OIL');
  assert.equal(cfd.previous_close,91);
  assert.equal(cfd.history_available,false);
  assert.equal(cfd.futures_history.same_instrument_as_quote,false);
  assert.equal(cfd.futures_history.count,2);
  failBars=true;
  assert.equal((await market.marketHistory('brent',true)).futures_history.status,'degraded');
  html=html.replaceAll('BZG27','BZH27').replace('February 2027','March 2027');
  const rolled=await market.marketHistory('brent',true);
  assert.equal(rolled.futures_history.status,'unavailable');
  assert.equal(rolled.futures_history.count,0);
 } finally {Date.now=clock;globalThis.fetch=realFetch;cache.clearQuoteMemory()}
}
