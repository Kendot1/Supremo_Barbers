import {readFileSync} from 'node:fs';
import vm from 'node:vm';
import {stripTypeScriptTypes} from 'node:module';
import assert from 'node:assert/strict';
import test from 'node:test';
const exact=name=>readFileSync(new URL('../'+name,import.meta.url),'utf8');
const revenue=exact('src/features/admin/RevenueModule.tsx'),util=exact('src/utils/exportUtils.ts'),coverage=exact('src/utils/revenueReportCoverage.ts');
const section=(src,a,b)=>{const start=src.indexOf(a);assert(start>=0);const end=src.indexOf(b,start+a.length);assert(end>start);return src.slice(start,end);};
const handler=section(revenue,'  const handleExportRevenue = () => {','  if (isLoadingData) {');
const scope=coverage.slice(coverage.indexOf('export function revenueReportScope('));
assert(scope.startsWith('export function revenueReportScope'));
const code=stripTypeScriptTypes(util.replace(/^export /gm,'')+'\n'+scope.replace(/^export /gm,'')+'\nconst REVENUE_REPORT_LIMIT=100;\n'+handler+'\nglobalThis.run=handleExportRevenue;globalThis.exportCSV=exportToCSV;globalThis.download=downloadCSV;');
const tx=[{id:'FICT-ROW-ID',serviceName:'Fiction service',barber:'Fiction staff',date:'2030-01-02',price:250}];
function fake({download=true,throwsAt='',retireAt='',current=true,rows=tx,omit='',source='first-page',removeFails=false,timerFails=false}={}) {
 const calls=[],messages=[],blobs=[],timers=[];
 let stillCurrent=current;
 const hit=(point)=>{calls.push(point);if(retireAt===point)stillCurrent=false;if(throwsAt===point)throw Error('fiction-at-'+point);};
 const link={attrs:{},style:{},parentNode:null,setAttribute(k,v){this.attrs[k]=v;hit('set:'+k);},click(){hit('click');},remove(){hit('remove-own');this.parentNode=null;}};
 if(download)link.download='';
 const body={appendChild(l){assert.equal(l,link);l.parentNode=body;hit('append');},removeChild(l){assert.equal(l,link);assert.equal(l.parentNode,body);calls.push('remove');if(removeFails)throw Error('fiction-remove');l.parentNode=null;}};
 const document={createElement(tag){assert.equal(tag,'a');hit('create-anchor');return link;},body};
 const URL={createObjectURL(){hit('create-url');return 'blob:fiction-only';},revokeObjectURL(u){assert.equal(u,'blob:fiction-only');hit('revoke');}};
 const Blob=class {constructor(parts,options){hit('make-blob');blobs.push({parts:[...parts],options});}};
 const window={setTimeout(cb,ms){assert.equal(ms,1000);calls.push('timer');if(timerFails)throw Error('fiction-timer');timers.push(cb);}};
 const toast={info:s=>messages.push(['info',s]),error:s=>messages.push(['error',s]),success:s=>messages.push(['unexpected-success',s])};
 const page={appointments:[{id:'FICT-LOADED-ONLY'}],source:source==='local'?{kind:'local'}:{kind:'first-page',reportedTotal:167,hasMore:true}};
 const activeReport={isCurrent:()=>stillCurrent,page};
 const context={document,URL,Blob,window,toast,activeReport,filteredTransactions:rows,sortedTransactions:rows};
 if(omit==='body')document.body=null;
 else if(omit==='url')URL.createObjectURL=undefined;
 else if(omit==='revoke')URL.revokeObjectURL=undefined;
 else if(omit==='timer')window.setTimeout=undefined;
 else if(omit==='click')link.click=undefined;
 else if(omit)delete context[omit];
 const ctx=vm.createContext(context,{codeGeneration:{strings:false,wasm:false}});
 vm.runInContext(code,ctx,{timeout:1000});
 return {calls,messages,blobs,link,timers,run:ctx.run,exportCSV:ctx.exportCSV,download:ctx.download,retire:()=>{stillCurrent=false;},isCurrent:()=>stillCurrent};
}
test('supported existing three-argument shared helper remains callable, returns request not saved',()=>{
 const f=fake();assert.equal(f.exportCSV([{Header:'Fiction'}],['Header'],'fiction'),'requested');
 assert.equal(f.messages.length,0);assert.equal(f.link.parentNode,null);
 assert.equal(f.timers.length,1);assert.equal(f.calls.at(-1),'timer');assert(!f.calls.includes('revoke'));
 f.timers[0]();assert.equal(f.calls.at(-1),'revoke');
 assert.equal(f.blobs[0].parts.join(''),'\uFEFF"Header"\n"Fiction"');
 assert.equal(f.blobs[0].options.type,'text/csv;charset=utf-8;');
 assert.match(f.link.attrs.download,/^fiction_\d{4}-\d{2}-\d{2}\.csv$/);
});
test('unsupported anchor reports actual UI unavailable, no Blob, URL, click or success',()=>{
 const f=fake({download:false});f.run();
 assert.deepEqual(f.calls,['create-anchor']);assert.deepEqual(f.messages,[['error','CSV download is unavailable in this browser.']]);
 assert.equal(f.timers.length,0);assert.equal(f.link.parentNode,null);
});
test('missing browser capabilities unsupported before generating blob/click',()=>{
 for(const omit of ['document','body','Blob','URL','window','url','revoke','timer','click']){
  const f=fake({omit});f.run();assert.equal(f.blobs.length,0);assert(!f.calls.includes('click'));
  assert.deepEqual(f.messages,[['error','CSV download is unavailable in this browser.']]);
 }
});
test('actual successful request uses info wording, full loaded scope, safe text, no raw ids',()=>{
 const f=fake({rows:[{...tx[0],serviceName:' =fiction'}]});f.run();
 assert.deepEqual(f.messages,[['info','CSV export requested for 1 loaded completed appointments. Check your browser downloads.']]);
 assert.deepEqual(f.calls,['create-anchor','make-blob','create-url','set:href','set:download','append','click','remove','timer']);
 assert.equal(f.link.parentNode,null);assert.equal(f.timers.length,1);f.timers[0]();
 assert.equal(f.calls.at(-1),'revoke');
 const csv=f.blobs[0].parts.join('');assert(csv.includes('167 appointments'));assert(csv.includes('Additional pages reported but not loaded.'));
 assert(csv.includes('Full history and branch coverage are unverified'));assert(csv.includes('not verified settled payments'));
 assert(csv.includes('TOTAL (loaded filtered records)'));assert(csv.includes("\"' =fiction\""));
 assert(!csv.includes('FICT-ROW-ID'));assert(!csv.includes('FICT-LOADED-ONLY'));
 assert(csv.includes('₱250.00'));assert(csv.includes('"Service","Barber","Date","Amount"'));
});
test('shared utility exact failure propagates; mounted handler catches it without false success',()=>{
 for(const throwsAt of ['create-anchor','make-blob','create-url','set:href','set:download','append','click']){
  const f=fake({throwsAt});f.run();
  assert.deepEqual(f.messages,[['error','Could not request the loaded revenue CSV. Check your browser downloads.']]);
  assert.equal(f.link.parentNode,null);assert.equal(f.timers.length,0);
  if(['set:href','set:download','append','click'].includes(throwsAt))assert(f.calls.includes('revoke'));
  else assert(!f.calls.includes('revoke'));
 }
});
test('append then throw and click throw both release own anchor and URL immediately',()=>{
 for(const throwsAt of ['append','click']){
  const f=fake({throwsAt});f.run();assert.equal(f.link.parentNode,null);
  assert(f.calls.includes('remove'));assert.equal(f.calls.at(-1),'revoke');
  assert.equal(f.timers.length,0);
 }
});
test('cleanup scheduling failure remains a request only; best-effort immediate revoke',()=>{
 const f=fake({timerFails:true});f.run();assert.equal(f.timers.length,0);assert.equal(f.link.parentNode,null);
 assert.equal(f.calls.at(-1),'revoke');assert(f.messages[0][1].startsWith('CSV export requested'));
});
test('owned-anchor fallback removes exact link if body removal fails',()=>{
 const f=fake({removeFails:true});f.run();assert(f.calls.includes('remove-own'));assert.equal(f.link.parentNode,null);
 assert.equal(f.timers.length,1);f.timers[0]();assert.equal(f.calls.at(-1),'revoke');
});
test('retired report/no filtered rows still cannot request any download',()=>{
 const stale=fake({current:false});stale.run();assert.equal(stale.calls.length,0);assert.equal(stale.messages[0][0],'error');
 const empty=fake({rows:[]});empty.run();assert.equal(empty.calls.length,0);assert.equal(empty.messages[0][0],'error');
});
test('report retired in preparation never clicks or emits a new session message; owned resources released',()=>{
 for(const retireAt of ['create-anchor','make-blob','create-url','set:href','set:download','append']){
  const f=fake({retireAt});f.run();assert(!f.calls.includes('click'));assert.equal(f.messages.length,0);
  assert.equal(f.link.parentNode,null);assert.equal(f.timers.length,0);
  if(['create-url','set:href','set:download','append'].includes(retireAt))assert(f.calls.includes('revoke'));
  else assert(!f.calls.includes('create-url'));
 }
});
test('retirement at click suppresses old UI feedback while scheduled cleanup remains',()=>{
 const f=fake({retireAt:'click'});f.run();assert(f.calls.includes('click'));
 assert.equal(f.messages.length,0);assert.equal(f.link.parentNode,null);assert.equal(f.timers.length,1);
 f.timers[0]();assert.equal(f.calls.at(-1),'revoke');
});
test('retired direct helper reports retired and does no browser setup',()=>{
 const f=fake();assert.equal(f.exportCSV([{X:'Fiction'}],['X'],'fiction',()=>false),'retired');
 assert.deepEqual(f.calls,[]);assert.equal(f.blobs.length,0);
});
test('local loaded scope remains distinct, no server coverage claim',()=>{
 const f=fake({source:'local'});f.run();const s=f.blobs[0].parts.join('');
 assert(s.includes('Local data: 1 appointments loaded.'));assert(!s.includes('server reported'));
 assert.equal(f.messages[0][0],'info');
});
test('PDF absent remains separate design gate, actual CSV canonical labels unchanged',()=>{
 assert(revenue.includes('aria-label="Export loaded appointment amounts as CSV"'));
 assert(!/\bPDF\b|\bwindow\.print\b|\bexportToPDF\b/i.test(revenue));
 assert(!/\bPDF\b|\bwindow\.print\b|\bexportToPDF\b/i.test(util));
 assert(!revenue.includes('Exported '));
});
