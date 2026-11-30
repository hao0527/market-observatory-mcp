import {DataError, dataIssue, fetchText} from './upstream';
import {loadQuote} from './quote-cache';
import {qualifyQuote} from './freshness';

const base = 'https://farmbucks.com/futures/energy/brent-crude';
const source = 'Farmbucks / DTN';
const timezone = 'America/Chicago';
const monthCodes = 'FGHJKMNQUVXZ';
const months = ['January','February','March','April','May','June','July','August','September','October','November','December'];
const codePattern = /^BZ[FGHJKMNQUVXZ]\d{2}$/;
function invalid(message:string,url=base):never {
 throw new DataError({code:'INVALID_RESPONSE',message,source,source_url:url,retryable:false});
}
function monthCode(name:string,year:string) {
 const month=months.findIndex(m=>m.toLowerCase()===name.toLowerCase()||m.slice(0,3).toLowerCase()===name.toLowerCase());
 return month<0?null:'BZ'+monthCodes[month]+year.slice(-2);
}
/** A continuous symbol or expiration timestamp alone cannot identify Yahoo's selected delivery month. */
export function yahooBrentCode(meta:any):string|null {
 if(meta?.symbol!=='BZ=F'||meta.currency!=='USD'||!['NYM','NYMEX'].includes(meta.exchangeName))return null;
 const label=String(meta.shortName??'');
 const match=/^Brent Crude Oil(?: Last Day Financial Futures)?[, ]+([A-Za-z]+) (20\d{2})$/i.exec(label);
 return match?monthCode(match[1],match[2]):null;
}
function quoteTimestamp(html:string,now:number) {
 const match=/id="coUpdated"[^>]*>\s*([A-Za-z]{3}) (\d{1,2}), (\d{1,2}):(\d{2}) (AM|PM) UTC([+-]\d{1,2})\s*</.exec(html);
 if(!match)invalid('NYMEX备用源报价缺少有时区的时间');
 const month=months.findIndex(m=>m.startsWith(match[1])), day=+match[2], hour=+match[3], minute=+match[4], offset=+match[6];
 if(month<0||day<1||hour<1||hour>12||minute>59||![-5,-6].includes(offset))invalid('NYMEX备用源报价时间无效');
 const year=new Date(now).getUTCFullYear();
 for(const y of [year+1,year,year-1]){
  const local=Date.UTC(y,month,day,(hour%12)+(match[5]==='PM'?12:0),minute);
  if(new Date(local).getUTCDate()!==day)continue;
  const stamp=local-offset*3600000;
  // The provider prints month/day without a year. Only a unique recent date with its stated UTC offset is admissible.
  if(stamp<=now+120000&&now-stamp<31*86400000)return {iso:new Date(stamp).toISOString(),civilDate:new Date(local).toISOString().slice(0,10)};
 }
 return invalid('备用期货报价时间过旧或在未来，无法确定年份');
}
export function parseDatedBrent(html:string,requested:string|null=null,now=Date.now()) {
 const code=/id="fcSymbol">([^<]+)</.exec(html)?.[1];
 const delivery=/id="fcMonth">([A-Za-z]+) (20\d{2})</.exec(html);
 if(!code||!codePattern.test(code)||!delivery||monthCode(delivery[1],delivery[2])!==code||
    !/New York Mercantile Exchange\s*(?:&#xB7;|·)\s*BZ</.test(html)||
    (requested?requested!==code:!html.includes('nearbyContract: "'+code+'"')))invalid('备用期货交易所或交割月份未能核实');
 const url=base+'?contract='+code;
 const value=Number(/id="coLast"[^>]*>\s*\$([\d.]+)\s*<small>\/ bbl<\/small>/.exec(html)?.[1]);
 if(!(Number.isFinite(value)&&value>0))invalid('备用期货美元/桶报价缺失',url);
 const ref=Number(/>Prev\. settlement<\/span>\s*<span[^>]*>([\d.]+)</.exec(html)?.[1]);
 const previous=Number.isFinite(ref)&&ref>0?ref:null;
 const clock=quoteTimestamp(html,now);
 const expiry=/>Expires<\/span>\s*<span[^>]*>([A-Za-z]{3}) (\d{1,2}), (20\d{2})</.exec(html);
 const expMonth=expiry?months.findIndex(m=>m.startsWith(expiry[1])):-1;
 const expiryDate=expiry&&expMonth>=0?expiry[3]+'-'+String(expMonth+1).padStart(2,'0')+'-'+expiry[2].padStart(2,'0'):null;
 if(!expiryDate||expiryDate<clock.civilDate)invalid('备用期货到期日期无效',url);
 const delay=/id="coStatus"[^>]*>[^<]*?Delayed (\d+) min/.exec(html);
 return {id:'brent',name:'布伦特原油（NYMEX '+code+'）',value,as_of:clock.iso,time_precision:'minute',as_of_label:'供应商报价时间，精确到分钟',market_date:clock.civilDate,market_date_basis:'provider_quote_local_civil_date',source_timezone:timezone,market_timezone:timezone,source,source_url:url,provider_symbol:code,exchange:'NYMEX',data_type:'dated_futures_quote',quote_kind:'dated_futures',instrument_id:'nymex_bz_'+code,
  contract_code:code,contract_month:delivery[2]+'-'+String(monthCodes.indexOf(code[2])+1).padStart(2,'0'),contract_expiry:expiryDate,contract_mapping:'provider_identified_delivery_month',contract_match:requested?'exact':'unknown',instrument_changed:!requested,
  contract_note:requested?'Yahoo与备用源均明确提供相同NYMEX BZ交割月':'备用源已核实NYMEX BZ交割月，Yahoo连续合约当期映射未核实',
  source_transition:{from:'Yahoo Finance',to:source,same_instrument:requested?true:null,same_change_basis:false},
  provider_delay_minutes:delay?+delay[1]:null,delay:delay?'供应商标示延迟'+delay[1]+'分钟':'供应商未注明延迟',
  previous_close:previous,previous_date:null,previous_close_label:'同一交割月供应商昨结',change:previous===null?null:value-previous,change_percent:previous===null?null:(value/previous-1)*100,
  change_unit:'absolute_and_percent',change_basis:'same_contract_provider_previous_settlement',change_reference:{kind:'previous_settlement_reference',value:previous,date:null},history:[],quote_source_history_supported:true};
}
async function datedQuote(requested:string|null) {
 const url=requested?base+'?contract='+requested:base;
 const page=await fetchText(url,{attempts:1,timeoutMs:6500});
 return parseDatedBrent(page.text,requested);
}
export async function selectBrentFallback(primary:any,primaryError:ReturnType<typeof dataIssue>,loadCfd:()=>Promise<any>) {
 const causes=[primaryError];
 let best=primary;
 try{
  const q=await datedQuote(primary?.contract_code??null);
  if(!qualifyQuote(q,'commodity').stale)return {...q,fallback_used:true,primary_error:primaryError};
  causes.push({code:'STALE_QUOTE',message:'备用期货报价过期',source,source_url:q.source_url,retryable:false});
  if(!best||Date.parse(q.as_of)>Date.parse(best.as_of))best=q;
 }catch(e){causes.push(dataIssue(e,base))}
 try{
  const cfd=await loadCfd();
  if(!best||(!qualifyQuote({...cfd,id:'brent'},'commodity').stale&&Date.parse(cfd.as_of)>Date.parse(best.as_of)))return {...cfd,futures_fallback_error:causes[1]};
 }catch(e){causes.push(dataIssue(e,'https://hq.sinajs.cn/list=hf_OIL'))}
 if(best)return {...best,fallback_used:best!==primary,...(best!==primary?{primary_error:primaryError}:{}),source_attempt_errors:causes};
 throw new DataError({code:'ALL_PROVIDERS_FAILED',message:'布油上游均失败',retryable:causes.some(e=>e.retryable),causes});
}
export function parseBrentHistory(body:any) {
 const chart=body?.chartData;
 if(chart?.interval!=='1d'||!Array.isArray(chart.labels)||!chart.labels.length||chart.labels.length!==chart.data?.length)invalid('备用期货日线格式无效',base+'/price-history');
 const points=chart.labels.map((date:unknown,i:number)=>{
  const value=chart.data[i],stamp=typeof date==='string'&&/^\d{4}-\d\d-\d\d$/.test(date)?Date.parse(date+'T00:00:00Z'):NaN;
  if(!Number.isFinite(stamp)||new Date(stamp).toISOString().slice(0,10)!==date||stamp>Date.now()+86400000||!Number.isFinite(value)||value<=0||(i&&date<=chart.labels[i-1]))invalid('备用期货日线日期或数值无效',base+'/price-history');
  return {date:date as string,value:value as number};
 });
 if(points.at(-1).date!==chart.asOf)invalid('备用期货日线末日与来源标记不符',base+'/price-history');
 return points as Array<{date:string;value:number}>;
}
/** Keep the discovery cache and each delivery month's bars separate through rolls. */
export async function independentBrentHistory(metric:any,refresh:boolean) {
 const url=base+'/price-history';
 let code:string|null=null;
 try{
  const identity=metric.quote_kind==='dated_futures'?metric:await loadQuote('brent:dated-contract-discovery',async()=>({...await datedQuote(null),fetched_at:new Date().toISOString()}),{refresh,ttlMs:300000});
  code=identity.contract_code;
  if(!code||!codePattern.test(code))invalid('历史合约代码未核实',url);
  const symbol=code;
  const h=await loadQuote('brent:daily-settles:'+symbol,async()=>{
   const res=await fetch(url,{method:'POST',headers:{Accept:'application/json'},body:new URLSearchParams({contract:symbol,window:'1M',ohlc:'true'}),signal:AbortSignal.timeout(8000)});
   if(!res.ok){await res.body?.cancel();throw new DataError({code:'UPSTREAM_HTTP',http_status:res.status,message:'期货历史 HTTP '+res.status,retryable:res.status===429||res.status>=500,source,source_url:url})}
   const history=parseBrentHistory(await res.json()),last=history.at(-1)!;
   return {value:last.value,market_date:last.date,history,instrument_id:'nymex_bz_'+symbol,contract_code:symbol,source,source_url:url,fetched_at:new Date().toISOString()};
  },{refresh,ttlMs:300000});
  // A different symbol never satisfies the per-month cache identity, including a previous nearby contract.
  if(h.contract_code!==code)invalid('历史缓存合约不匹配',url);
  const now=new Date(Date.now()),today=new Intl.DateTimeFormat('en-CA',{timeZone:timezone,year:'numeric',month:'2-digit',day:'2-digit'}).format(now);
  const ageDays=(Date.parse(today)-Date.parse(h.market_date))/86400000;
  const stale=ageDays>4;
  return {...h,status:h.degraded?'degraded':stale?'stale':'available',stale,calendar_verified:false,freshness_note:'按最新日线日期展示；超过4个自然日提示过旧，未核实特殊交易日',frequency:'daily',basis:'provider_daily_settlement',as_of:null,time_precision:'date',market_timezone:timezone,unit:'美元/桶',count:h.history.length,same_instrument_as_quote:metric.instrument_id===h.instrument_id,contract_selection_degraded:identity.degraded===true,contract_selection_error:identity.upstream_error??null};
 }catch(e){return {status:'unavailable',source,source_url:url,contract_code:code,history:[],count:0,market_date:null,as_of:null,stale:null,error:dataIssue(e,url)}}
}
