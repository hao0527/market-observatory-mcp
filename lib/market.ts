import {fetchAsianBatch,parseAsianIndex} from './index-sources';
import {historyState,resolveHistory} from './history';
import {temporalMetadata} from './time-metadata';
import {backupQuote,fetchSinaBatch} from './backup-sources';
import {independentBrentHistory,selectBrentFallback,yahooBrentCode} from './brent-futures';
import {goldQuote} from './gold';
import {fetchText,fetchJson,dataIssue,DataError} from './upstream';
import {loadQuote} from './quote-cache';
import {historyTradingDay,qualifyQuote} from './freshness';
import {volatilityDaily,qualifyVolatility,volatilityDateConsistency} from './volatility';
export const catalog=[
 {id:'vix',name:'VIX',group:'波动率',symbol:'^VIX',unit:'点',kind:'equity'},
 {id:'vxn',name:'VXN',group:'波动率',symbol:'^VXN',unit:'点',kind:'equity'},
 {id:'us2y',name:'美债 2 年期',group:'美债收益率',symbol:'2 Yr',unit:'%',kind:'treasury'},
 {id:'us10y',name:'美债 10 年期',group:'美债收益率',symbol:'10 Yr',unit:'%',kind:'treasury'},
 {id:'us30y',name:'美债 30 年期',group:'美债收益率',symbol:'30 Yr',unit:'%',kind:'treasury'},
 {id:'gold',name:'黄金参考报价',group:'商品',symbol:'hf_XAU',unit:'美元/盎司',kind:'commodity',primary_instrument:'gold_london_cfd',fallback_instrument:'gold_spot_indicative'},
 {id:'brent',name:'布伦特原油参考报价',group:'商品',symbol:'BZ=F',unit:'美元/桶',kind:'commodity',primary_instrument:'brent_front_month_continuous',fallback_instrument:'brent_sina_cfd',primary_description:'Yahoo BZ=F布伦特近月连续期货，非固定到期合约或官方结算价',fallback_chain:['nymex_bz_dated_futures','brent_sina_cfd'],fallback_description:'先检查 Farmbucks / DTN 指定月份 NYMEX BZ 期货，然后检查新浪 hf_OIL CFD',history_policy:'切换为CFD后不得拼接期货历史，不得冒充期货结算价'},
 {id:'sp500',name:'标普 500',group:'美股指数',symbol:'^GSPC',unit:'点',kind:'equity'},
 {id:'nasdaq',name:'纳斯达克综合',group:'美股指数',symbol:'^IXIC',unit:'点',kind:'equity'},
 {id:'dow',name:'道琼斯',group:'美股指数',symbol:'^DJI',unit:'点',kind:'equity'},
 {id:'sox',name:'费城半导体',group:'美股指数',symbol:'^SOX',unit:'点',kind:'equity'},
 {id:'nikkei225',name:'日经 225',group:'日韩指数',symbol:'^N225',unit:'点',kind:'asian_equity',market_timezone:'Asia/Tokyo'},
 {id:'kospi',name:'韩国 KOSPI',group:'日韩指数',symbol:'^KS11',unit:'点',kind:'asian_equity',market_timezone:'Asia/Seoul'},
] as const;
type Metric=typeof catalog[number];
export type SnapshotOptions={refresh?:boolean;include_history?:boolean;include_raw?:boolean};
function dateIn(seconds:number,tz:string){return new Intl.DateTimeFormat('en-CA',{timeZone:tz,year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date(seconds*1000))}
export function csvRows(text:string){return text.replace(/^\uFEFF/,'').trim().split(/\r?\n/).filter(Boolean).map(line=>[...line.matchAll(/(?:^|,)("(?:[^"]|"")*"|[^,]*)/g)].map(m=>m[1].replace(/^"|"$/g,'').replaceAll('""','"')))}
export function treasuryHistory(text:string,symbol:string){
 const rows=csvRows(text);const col=rows[0]?.indexOf(symbol)??-1;if(col<0)throw new DataError({code:'INVALID_RESPONSE',message:'收益率列缺失',retryable:false});
 const dates=new Map<string,number>();
 for(const row of rows.slice(1)){
  const match=row[0]?.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})$/);if(!match||!row[col]?.trim()||row[col]==='N/A')continue;
  const date=`${match[3]}-${match[1].padStart(2,'0')}-${match[2].padStart(2,'0')}`;const stamp=Date.parse(date+'T00:00:00Z');
  const value=Number(row[col]);if(Number.isFinite(stamp)&&new Date(stamp).toISOString().slice(0,10)===date&&Number.isFinite(value)&&value>0)dates.set(date,value);
 }
 return [...dates].sort(([a],[b])=>a.localeCompare(b)).map(([date,value])=>({date,value}));
}
export function yahooQuote(data:any,expectedSymbol?:string){
 const r=data.chart?.result?.[0];if(!r)throw new DataError({code:'INVALID_RESPONSE',message:data.chart?.error?.description||'行情为空',retryable:false});
 const m=r.meta;if(expectedSymbol&&m?.symbol!==expectedSymbol)throw new DataError({code:'INVALID_RESPONSE',message:'上游证券代码不匹配',retryable:false});
 const time=m.regularMarketTime,value=m.regularMarketPrice;
 if(!Number.isFinite(value)||value<=0||!Number.isFinite(time)||time*1000>Date.now()+120000)throw new DataError({code:'INVALID_RESPONSE',message:'缺少有效报价或时间戳',retryable:false});
 const tz=m.exchangeTimezoneName||'America/New_York',day=dateIn(time,tz);
 const points=new Map<string,number>();
 (r.timestamp||[]).forEach((t:number,i:number)=>{const close=r.indicators?.quote?.[0]?.close?.[i];if(Number.isFinite(t)&&Number.isFinite(close)&&close>0&&t<=time)points.set(dateIn(t,tz),close)});
 const history=[...points].sort(([a],[b])=>a.localeCompare(b)).map(([date,value])=>({date,value}));
 const prior=history.filter(p=>p.date<day).at(-1),previous=prior?.value??null;
 return {value,as_of:new Date(time*1000).toISOString(),market_date:day,source_timezone:tz,previous_close:previous,previous_date:prior?.date??null,change:previous===null?null:value-previous,change_percent:previous?((value/previous)-1)*100:null,change_unit:'absolute_and_percent',change_basis:'same_provider_previous_close',change_reference:{kind:'previous_close',value:previous,date:prior?.date??null},history,quote_source_history_supported:true,provider_session:m.currentTradingPeriod?.regular?{start:m.currentTradingPeriod.regular.start,end:m.currentTradingPeriod.regular.end,source:'Yahoo Finance'}:null,exchange:m.fullExchangeName??null};
}
function treasuryUrl(year:number){return `https://home.treasury.gov/resource-center/data-chart-center/interest-rates/daily-treasury-rates.csv/${year}/all?type=daily_treasury_yield_curve&page&_format=csv`}
export function curveCsv(xml:string){
 const rows=['Date,2 Yr,10 Yr,30 Yr'];
 for(const [entry] of xml.matchAll(/<entry\b[^>]*>[\s\S]*?<\/entry>/g)){
  const field=(name:string)=>entry.match(new RegExp('<d:'+name+'(?:\\s[^>]*)?>([^<]*)</d:'+name+'>'))?.[1].trim();
  const date=field('NEW_DATE')?.match(/^(\d{4})-(\d\d)-(\d\d)(?:T|$)/);
  const values=[2,10,30].map(n=>field('BC_'+n+'YEAR'));
  if(date&&values.every(v=>v&&Number.isFinite(Number(v))&&Number(v)>0))
   rows.push([date[2]+'/'+date[3]+'/'+date[1],...values].join(','));
 }
 return rows.join('\n');
}
export async function treasuryText(){
 const year=new Date(Date.now()).getUTCFullYear();
 const xml=(y:number)=>'https://home.treasury.gov/resource-center/data-chart-center/interest-rates/pages/xml?data=daily_treasury_yield_curve&field_tdr_date_value='+y;
 const fred='https://fred.stlouisfed.org/graph/fredgraph.csv?id=DGS2,DGS10,DGS30&cosd='+(year-1)+'-12-01';
 const errors=[];
 for(const url of [xml(year),treasuryUrl(year),fred]){
  try{
   const read=async(u:string)=>fetchText(u,{timeoutMs:4000,attempts:1});
   const r=await read(url);
   const decode=(raw:string)=>{
    if(url===xml(year))return curveCsv(raw);
    if(url!==fred)return raw;
    const [head,...rows]=csvRows(raw);
    const cols=['DGS2','DGS10','DGS30'].map(k=>head?.indexOf(k)??-1);
    return ['Date,2 Yr,10 Yr,30 Yr',...rows.map(row=>[
     row[0].replace(/^(\d{4})-(\d\d)-(\d\d)$/,'$2/$3/$1'),...cols.map(i=>row[i])
    ].join(','))].join('\n');
   };
   let text=decode(r.text);
   if(url!==fred&&new Date(Date.now()).getUTCMonth()===0&&treasuryHistory(text,'2 Yr').length<22){
    const prior=await read(url===xml(year)?xml(year-1):treasuryUrl(year-1));
    text+='\n'+decode(prior.text).split(/\r?\n/).slice(1).join('\n');
   }
   const series=['2 Yr','10 Yr','30 Yr'].map(k=>treasuryHistory(text,k));
   const date=series[0].at(-1)?.date;
   if(!date||date>dateIn(Date.now()/1000,'America/New_York')||series.some(h=>h.length<2||h.at(-1)?.date!==date)||(url!==fred&&qualifyQuote({market_date:date,as_of:null},'treasury').stale))
    throw new Error('收益率曲线过期或不完整');
   return {text,url,attempts:r.attempts,source:url===fred?'FRED':'U.S. Treasury',fallback_used:errors.length>0,primary_error:errors[0]??null};
  }catch(e){errors.push(dataIssue(e,url))}
 }
 throw new DataError({...errors[0],causes:errors});
}

// Worker-local backoff. Other instruments and dated futures remain independent.
let brentResume=0;
function reportChecks(q:any){
 const eligible=q.quality==='available'&&!q.stale&&!q.degraded&&Number.isFinite(q.value);
 const age=Math.floor((Date.now()-Date.parse(q.as_of))/1000);
 const extra:any={usable_for_report:eligible&&(q.kind!=='treasury'||q.market_date===q.expected_last_completed_date)};
 if(q.kind==='asian_equity'){
  extra.quote_age_seconds=Number.isFinite(age)&&age>=0?age:null;
  extra.delay_level=extra.quote_age_seconds===null?'unknown':age>=900?'15m_or_more':age>=300?'5_to_15m':'under_5m';
  if(extra.quote_age_seconds===null)extra.usable_for_report=false;
 }
 if(['sp500','nasdaq','dow','sox'].includes(q.id)){
  const day=q.market_date;
  const valid=!!day&&day===q.expected_last_completed_date&&historyTradingDay(day,'America/New_York','equity')===true;
  let prior=null;
  for(let i=1;valid&&i<=12;i++){
   const d=new Date(Date.parse(day+'T12:00:00Z')-86400000*i).toISOString().slice(0,10);
   const open=historyTradingDay(d,'America/New_York','equity');
   if(open===null)break;
   if(open){prior=d;break}
  }
  const prev=valid&&!!prior&&q.previous_close>0&&q.previous_date===prior&&q.history?.some((p:any)=>p.date===prior&&p.value===q.previous_close)===true;
  const change=prev&&Number.isFinite(q.change_percent)&&Math.abs(q.change_percent-100*(q.value/q.previous_close-1))<0.01;
  Object.assign(extra,{market_date_verified:valid,previous_close_verified:prev,change_verified:change,
   usable_for_report:eligible&&valid,change_usable_for_report:eligible&&change});
 }
 return extra;
}
function metricLoader(item:Metric,sharedTreasury:()=>Promise<Awaited<ReturnType<typeof treasuryText>>>,sinaShared?:()=>Promise<string>,asianShared?:()=>Promise<any>) {
 return async()=>{
  let result:any;
  if(item.id==='vix'||item.id==='vxn')result=await volatilityDaily(item.id);
  else if(item.kind==='treasury'){
   const t=await sharedTreasury(),history=treasuryHistory(t.text,item.symbol),last=history.at(-1),previous=history.at(-2);if(!last)throw new DataError({code:'INVALID_RESPONSE',message:'无有效收益率',retryable:false,source_url:t.url});
   result={value:last.value,as_of:null,market_date:last.date,source_timezone:'America/New_York',previous_close:previous?.value??null,previous_date:previous?.date??null,change:previous?(last.value-previous.value)*100:null,change_percent:null,change_unit:'bp',change_basis:'same_provider_previous_daily_yield',change_reference:{kind:'previous_daily_yield',value:previous?.value??null,date:previous?.date??null},history:history.slice(-22),source:t.source,fallback_used:t.fallback_used,primary_error:t.primary_error,source_url:t.url,data_type:'official_daily_par_yield',quote_kind:'daily_par_yield',instrument_id:item.id,delay:'日终公布；非盘中成交收益率',fetch_attempts:t.attempts};
  }else if(item.id==='gold')result=await goldQuote();
  else{
   let url=`https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(item.symbol)}?interval=1d&range=1mo`;let q:any,parsed:any,fallback=false;
   try{
    if(item.id==='brent'&&Date.now()<brentResume)throw new DataError({code:'COOLDOWN',message:'Yahoo限流冷却中',retryable:true,source_url:url});
    try{q=await fetchJson(url);parsed=yahooQuote(q.data,item.symbol)}catch(error){if(dataIssue(error).http_status===429)throw error;url=url.replace('query1.','query2.');q=await fetchJson(url,{attempts:1});parsed=yahooQuote(q.data,item.symbol);fallback=true}
    result={...parsed,source:'Yahoo Finance',source_url:url,data_type:item.id==='brent'?'front_month_futures_quote':'index_quote',quote_kind:item.id==='brent'?'continuous_front_month_futures':'index',instrument_id:item.id==='brent'?'brent_front_month_continuous':item.id,instrument_changed:false,provider_symbol:item.symbol,market_timezone:'market_timezone'in item?item.market_timezone:parsed.source_timezone,delay:'可能延迟；不承诺交易所实时行情',fetch_attempts:q.attempts,endpoint_fallback:fallback,...(item.id==='brent'?{contract_code:yahooBrentCode(q.data.chart.result[0].meta),contract_expiry:null,provider_delay_minutes:Number.isFinite(q.data.chart.result[0].meta.exchangeDataDelayedBy)&&q.data.chart.result[0].meta.exchangeDataDelayedBy>=0?q.data.chart.result[0].meta.exchangeDataDelayedBy:null,contract_mapping:'continuous_front_month',contract_note:'BZ=F近月连续报价，非官方结算价；换月可能影响涨跌比较'}:{})};
    if(item.id==='brent'&&qualifyQuote({...result,id:'brent'},'commodity').stale){
     const issue={code:'STALE_QUOTE',message:'Yahoo期货行情时间过旧',source:'Yahoo Finance',source_url:url,retryable:false};
     result=await selectBrentFallback(result,issue,()=>backupQuote('brent',issue,sinaShared));
    }
    if(item.kind==='asian_equity'&&qualifyQuote(result,item.kind).stale){
     try{
      const candidate=parseAsianIndex(await(asianShared?asianShared():fetchAsianBatch()),item.id);
      if(Date.parse(candidate.as_of)>Date.parse(result.as_of))result={...candidate,fallback_used:true,primary_error:{code:'STALE_QUOTE',message:'Yahoo报价较旧，采用已核实同一指数的较新备用报价',retryable:false,source_url:url},source_transition:{...candidate.source_transition,reason:'newer_quote_available'}};
     }catch(error){result.backup_error=dataIssue(error)}
    }
   }catch(error){const issue=dataIssue(error,url);if(item.id==='brent'&&issue.http_status===429)brentResume=Date.now()+120000;result=item.id==='brent'?await selectBrentFallback(null,issue,()=>backupQuote('brent',issue,sinaShared)):item.kind==='asian_equity'?{...parseAsianIndex(await(asianShared?asianShared():fetchAsianBatch()),item.id),fallback_used:true,primary_error:dataIssue(error)}:await backupQuote(item.id,dataIssue(error),sinaShared)}
  }
  return {...item,...result,fetched_at:(item.id==='vix'||item.id==='vxn')?result.fetched_at:new Date().toISOString()};
 };
}
/** Preserve instrument identity for both new quotes and pre-upgrade cache entries. */
function brentSymbols(metric:any) {
 const requested_symbol = 'BZ=F';
 const actual_symbol = metric.value == null ? null : metric.provider_symbol
   ?? (metric.instrument_id === 'brent_sina_cfd' ? 'hf_OIL'
       : metric.instrument_id === 'brent_front_month_continuous' ? requested_symbol : null);
 return {...metric, requested_symbol, actual_symbol, symbol:actual_symbol};
}
export function presentMetric(metric:any,includeHistory=false,includeRaw=false){
 const quote = metric.id === 'brent' ? brentSymbols(metric) : metric;
 const result={...historyState(temporalMetadata(quote),includeHistory||metric.history_requested===true),history_included:includeHistory};
 Object.assign(result,reportChecks(result));
 if(!includeHistory)delete result.history;
 if(!includeRaw){delete result.raw_fields;delete result.raw_history_fields}
 return result;
}
async function getMetric(item:Metric,refresh:boolean,shared:()=>Promise<Awaited<ReturnType<typeof treasuryText>>>,sinaShared?:()=>Promise<string>,asianShared?:()=>Promise<any>){
 try{const vol=item.id==='vix'||item.id==='vxn';const saved=await loadQuote(vol?'global-daily-close-v1:'+item.id:'global:'+item.id,metricLoader(item,shared,sinaShared,asianShared),{refresh,...(item.kind==='treasury'?{acceptReplacement:(p:any,n:any)=>n.market_date>=p.market_date}:{}),...(vol?{cacheFresh:(p:any,age:number)=>p.daily_close_contract_version===1&&age<60000,acceptReplacement:(p:any,n:any)=>!(p.quote_kind==='daily_index_close'&&p.market_date>n.market_date)}:{})});const q=qualifyQuote(saved,item.kind);return temporalMetadata(vol?qualifyVolatility(q):q)}
 catch(error){const issue=dataIssue(error);return temporalMetadata({...item,value:null,change:null,change_percent:null,quality:'unavailable',error:issue.message,upstream_error:issue,fetched_at:null,retrieved_at:new Date().toISOString(),history:[],history_supported:false,stale:false})}
}
/** Bundle timestamps describe the saved metric records, never the cache delivery clock. */
export function snapshotMetadata(metrics:any[],generatedAt=new Date(Date.now()).toISOString()){
 const times=metrics.map(m=>typeof m.fetched_at==='string'?Date.parse(m.fetched_at):NaN).filter(Number.isFinite).sort((a,b)=>a-b);
 const oldest=times.length?new Date(times[0]).toISOString():null,latest=times.length?new Date(times[times.length-1]).toISOString():null;
 const counts=new Map<string,number>();
 for(const m of metrics){const quality=typeof m.quality==='string'&&m.quality.trim()?m.quality:'unknown';counts.set(quality,(counts.get(quality)??0)+1)}
 const known=['available','degraded','stale','unavailable','partial','unknown'];
 return {generated_at:generatedAt,retrieved_at:generatedAt,fetched_at:latest,oldest_fetched_at:oldest,latest_fetched_at:latest,
  fetched_at_semantics:'Compatibility alias of latest_fetched_at: latest successful metric fetch in this bundle; oldest_fetched_at and per-metric timestamps describe mixed ages. generated_at is bundle assembly time.',
  quality_flags:{
   instrument_changed:metrics.filter(m=>m.instrument_changed===true).length,
   stale:metrics.filter(m=>m.stale===true || m.quality==='stale').length,
   degraded_cache:metrics.filter(m=>m.degraded===true || m.quality==='degraded').length,
  },
  coverage:{available:counts.get('available')??0,degraded:counts.get('degraded')??0,stale:counts.get('stale')??0,unavailable:counts.get('unavailable')??0,partial:counts.get('partial')??0,unknown:counts.get('unknown')??0,other:[...counts].filter(([quality])=>!known.includes(quality)).reduce((n,[,count])=>n+count,0),total:metrics.length,by_quality:Object.fromEntries(counts)}};
}
async function historyForMetric(metric:any,refresh:boolean) {
 if(metric.id!=='brent')return resolveHistory(metric,refresh);
 const futures=await independentBrentHistory(metric,refresh);
 if(metric.quote_kind==='dated_futures'&&futures.count&&futures.same_instrument_as_quote){
  return {...historyState({...metric,history:futures.history,history_metadata:{source:futures.source,source_url:futures.source_url,series:futures.contract_code,instrument_id:futures.instrument_id,source_timezone:futures.market_timezone,delivery:futures.delivery,degraded:futures.degraded,fetched_at:futures.fetched_at,upstream_error:futures.upstream_error,data_type:'provider_daily_settlement'},history_error:futures.upstream_error??null},true),futures_history:futures};
 }
 return {...await resolveHistory(metric,refresh),futures_history:futures};
}
export async function snapshot(input:boolean|SnapshotOptions=false){
 const options:SnapshotOptions=typeof input==='boolean'?{refresh:input}:input;
 let treasury:ReturnType<typeof treasuryText>|undefined;const shared=()=>treasury??=treasuryText();
 let sina:Promise<string>|undefined;const sinaShared=()=>sina??=fetchSinaBatch();
 let asian:Promise<any>|undefined;const asianShared=()=>asian??=fetchAsianBatch();
 let metrics=await Promise.all(catalog.map(item=>getMetric(item,options.refresh===true,shared,sinaShared,asianShared)));
 if(options.include_history)metrics=await Promise.all(metrics.map(m=>historyForMetric(m,options.refresh===true)));
 return {schema_version:'1.5',...snapshotMetadata(metrics),cache_hit:metrics.every(m=>'delivery'in m&&m.delivery!=='upstream'),report_timezone:'Asia/Shanghai',volatility_date_consistency:volatilityDateConsistency(metrics),metrics:metrics.map(m=>presentMetric(m,options.include_history,options.include_raw)),notes:['逐项fetched_at为上游成功读取时间；retrieved_at为本次工具返回时间。','degraded表示上游失败后返回最近成功数据，不能当作新报价。','默认不附带历史及原始字段；历史通过get_market_history按需读取。','黄金及布油备用源instrument_changed=true时不可拼接为同一品种/合约历史；VIX/VXN备用源为日终值。']};
}
export async function marketHistory(id:string,refresh=false){
 const item=catalog.find(m=>m.id===id);if(!item)throw new DataError({code:'INVALID_ARGUMENT',message:'未知指标',retryable:false});
  // Unsupported history is a normal business result for a valid metric ID.
 if(item.id==='gold'){
  const status=presentMetric({...item,value:null,quality:null,quote_quality:null,quote_requested:false,history:[],source:null},true);
  return {...status,schema_version:'1.5',error:status.history_error,history_basis:null,history_note:'黄金当前来源不提供可比历史，不以期货替代'};
 }
 let treasury:ReturnType<typeof treasuryText>|undefined;const metric=await getMetric(item,refresh,()=>treasury??=treasuryText());
 const resolved=await historyForMetric(metric,refresh),result=presentMetric(resolved,true);
 return {...result,schema_version:'1.5',history_basis:result.history_available?item.kind==='treasury'?'official_daily_par_yield':result.quote_kind==='dated_futures'?'provider_daily_settlement':'provider_daily_close':null,history_note:'quality仅为quote_quality的兼容别名；历史请读取history_quality及history_metadata。未收盘日线标forming，过期日线标stale，不与最新报价拼接或补算涨跌'};
}
