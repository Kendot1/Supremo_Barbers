// Native standalone synthetic smoke only. Runnable only in reviewed child.
import fs from "node:fs";
import http from "node:http";
import net from "node:net";
import os from "node:os";
import {createHash} from "node:crypto";
import {spawn,spawnSync} from "node:child_process";
import {PAGE_URL,DOM_READ_EXPR,syntheticPointerCommands,isBrowserCDP} from "./smoke-contract.mjs";
const PIN=JSON.parse(fs.readFileSync("/smoke-input/smoke-pins.json","utf8"));
const env={HOME:"/tmp/smoke-home",TMPDIR:"/tmp/smoke-tmp",PATH:"/usr/bin:/bin",LANG:"C.UTF-8",TZ:"UTC"};
const chrome="/ms-playwright/chromium-1260/chrome-linux64/chrome";
const wait=ms=>new Promise(r=>setTimeout(r,ms));
let stage="CHILD_PREFLIGHT", browser=null, server=null, ws=null, nativeStarted=false, rc=2, result=null;
const maxmsg=262144;
function require(ok,reason){if(!ok){const e=new Error(reason);e.safe=reason;throw e;}}
function exactEnv(){const k=Object.keys(process.env).sort();return k.length===Object.keys(env).length&&k.every(x=>process.env[x]===env[x]);}
function boundedFile(path,max=1048576){const st=fs.statSync(path);require(st.isFile()&&st.size<=max,"FILE_BOUND");const b=fs.readFileSync(path);require(b.length<=max,"FILE_BOUND");return b;}
function hashfile(p){const h=createHash("sha256");const fd=fs.openSync(p,"r");try{const b=Buffer.alloc(65536);let count=0,n;while((n=fs.readSync(fd,b,0,b.length,null))>0){count+=n;require(count<=300*1024*1024,"HASH_BOUND");h.update(b.subarray(0,n));}return h.digest("hex");}finally{fs.closeSync(fd)}}
function executable(path,args,max=262144){
 const r=spawnSync(path,args,{env,encoding:"utf8",stdio:["ignore","pipe","pipe"],timeout:12000,maxBuffer:max});require(r.status===0&&!r.error,"LOCAL_COMMAND");return r.stdout;
}
function routeProof(){
 const intfs=os.networkInterfaces();require(Object.keys(intfs).length===1&&Object.hasOwn(intfs,"lo"),"INTERFACE");
 require(intfs.lo.some(x=>x.address==="127.0.0.1")&&intfs.lo.every(x=>x.internal&&["127.0.0.1","::1"].includes(x.address)),"ADDRESS");
 const ip=["/usr/sbin/ip","/usr/bin/ip","/sbin/ip"].find(x=>fs.existsSync(x));require(ip,"IP_TOOL_MISSING");
 for(const family of ["-4","-6"]){
  const list=JSON.parse(executable(ip,["-j",family,"route","show","table","all"]));
  require(Array.isArray(list)&&list.length<=64,"ROUTE_TABLE");
  for(const r of list){
   // Linux may report a default unreachable sentinel. Never accept a usable default.
   if(r.dst==="default"){require(r.type==="unreachable"&&!r.gateway&&!r.via&&(!r.dev||r.dev==="lo"),"DEFAULT_ROUTE");continue;}
   require(r.dev==="lo"&&!r.gateway&&!r.via&&["127.0.0.0/8","127.0.0.1","127.0.0.1/32","127.255.255.255","127.255.255.255/32","::1","::1/128"].includes(r.dst),"EXTERNAL_ROUTE");
  }
 }
}
async function canary(host,family){
 return await new Promise((resolve,reject)=>{const sock=new net.Socket();const t=setTimeout(()=>{sock.destroy();reject(new Error("CANARY_TIMEOUT"));},1500);
 sock.once("error",e=>{clearTimeout(t);sock.destroy();if(["ENETUNREACH","EHOSTUNREACH"].includes(e.code))resolve();else reject(new Error("CANARY_NOT_NO_ROUTE"));});
 sock.once("connect",()=>{clearTimeout(t);sock.destroy();reject(new Error("CANARY_CONNECTED"));});sock.connect({host,port:9,family});});
}
function localJSON(path){
 return new Promise((resolve,reject)=>{let bytes=0,all=[];const r=http.get({host:"127.0.0.1",port:18766,path,timeout:1500},res=>{
 if(res.statusCode!==200){res.resume();reject(new Error("CDP_HTTP"));return;}
 res.on("data",b=>{bytes+=b.length;if(bytes>maxmsg){r.destroy(new Error("CDP_BOUND"));return;}all.push(b);});
 res.on("end",()=>{try{resolve(JSON.parse(Buffer.concat(all).toString("utf8")))}catch(e){reject(e)}});
 });r.on("error",reject);r.on("timeout",()=>r.destroy(new Error("CDP_TIMEOUT")));});
}
function cdpConnect(url){
 require(isBrowserCDP(url),"CDP_URL");
 return new Promise((resolve,reject)=>{const s=new WebSocket(url);const timer=setTimeout(()=>{s.close();reject(new Error("CDP_CONNECT_TIMEOUT"));},3000);
 s.addEventListener("open",()=>{clearTimeout(timer);resolve(s)},{once:true});s.addEventListener("error",()=>{clearTimeout(timer);reject(new Error("CDP_CONNECT"))},{once:true});});
}
function protocol(s){
 let next=1,fatal=null;const pending=new Map(),events=[];
 s.addEventListener("message",e=>{try{
  require(typeof e.data==="string"&&Buffer.byteLength(e.data)<=maxmsg,"CDP_FRAME");
  const m=JSON.parse(e.data);require(m&&typeof m==="object"&&!Array.isArray(m),"CDP_SHAPE");
  if(Object.hasOwn(m,"id")){const p=pending.get(m.id);require(p&&m.sessionId===p.session,"CDP_RESPONSE_ID");pending.delete(m.id);clearTimeout(p.timer);
   if(m.error||!Object.hasOwn(m,"result"))p.reject(new Error("CDP_COMMAND"));else p.resolve(m.result);
  } else {require(typeof m.method==="string"&&events.length<1200,"CDP_EVENT_BOUND");events.push(m);}
 }catch(e){fatal=e;}});
 s.addEventListener("error",()=>{fatal=new Error("CDP_SOCKET");});s.addEventListener("close",()=>{fatal=new Error("CDP_CLOSED")});
 function cmd(method,params={},session){
  require(!fatal&&pending.size===0,"CDP_STATE");
  const id=next++;require(id<100,"CDP_COMMAND_BOUND");
  return new Promise((resolve,reject)=>{const timer=setTimeout(()=>{pending.delete(id);reject(new Error("CDP_COMMAND_TIMEOUT"));},4000);
   pending.set(id,{resolve,reject,session,timer});s.send(JSON.stringify({id,method,params,...(session?{sessionId:session}:{})}));});
 }
 async function event(method,session,from=0){
  for(let i=0;i<100;i++){require(!fatal,"CDP_STATE");const hit=events.slice(from).find(e=>e.method===method&&e.sessionId===session);if(hit)return hit;await wait(50);}
  throw new Error("CDP_EVENT_TIMEOUT");
 }
 return {cmd,event,events,healthy:()=>!fatal};
}
async function target(p,url){
 const {targetId}=await p.cmd("Target.createTarget",{url:"about:blank"});
 require(typeof targetId==="string"&&/^[0-9A-Fa-f]{32}$/.test(targetId),"TARGET_ID");
 const {sessionId}=await p.cmd("Target.attachToTarget",{targetId,flatten:true});
 require(typeof sessionId==="string"&&/^[0-9A-Fa-f]{32}$/.test(sessionId),"SESSION_ID");
 await p.cmd("Page.enable",{},sessionId);await p.cmd("Network.enable",{},sessionId);await p.cmd("Runtime.enable",{},sessionId);
 const from=p.events.length;const nav=await p.cmd("Page.navigate",{url},sessionId);
 require(!nav.errorText,"PAGE_NAVIGATE");await p.event("Page.loadEventFired",sessionId,from);
 return {targetId,sessionId,from};
}
async function evaluate(p,target,expression){
 const r=await p.cmd("Runtime.evaluate",{expression,returnByValue:true,awaitPromise:false},target.sessionId);
 require(!r.exceptionDetails&&r.result&&Object.hasOwn(r.result,"value"),"EVALUATE");
 return r.result.value;
}
function rendererProof(browserPid){
 const rootStatus=boundedFile("/proc/"+browserPid+"/status").toString();
 const rootFilters=Number(rootStatus.match(/^Seccomp_filters:\s+(\d+)$/m)?.[1]);
 require(Number.isSafeInteger(rootFilters)&&rootFilters>0,"BROWSER_PROC_FILTERS");
 require(fs.readlinkSync("/proc/"+browserPid+"/exe")===chrome,"OWNED_BROWSER_EXE");
 const all=[];
 for(const n of fs.readdirSync("/proc").filter(x=>/^\d+$/.test(x)).slice(0,256)){
  try{
   const status=boundedFile("/proc/"+n+"/status",65536).toString();
   const pp=Number(status.match(/^PPid:\s+(\d+)$/m)?.[1]);
   const cmd=boundedFile("/proc/"+n+"/cmdline",65536).toString();
   all.push({pid:Number(n),pp,status,cmd});
  }catch{}
 }
 const owned=new Set([browserPid]);
 for(let i=0;i<32;i++)for(const q of all)if(owned.has(q.pp))owned.add(q.pid);
 const renderer=all.filter(q=>owned.has(q.pid)&&q.cmd.split("\0").includes("--type=renderer"));
 require(renderer.length>0,"RENDERER_MISSING");
 // A renderer must have additional filters and no-new-privileges beyond
 // container baseline. Browser internal sandbox page is a separate witness.
 require(renderer.every(q=>/^NoNewPrivs:\s+1$/m.test(q.status)&&/^Seccomp:\s+2$/m.test(q.status)&&Number(q.status.match(/^Seccomp_filters:\s+(\d+)$/m)?.[1])>rootFilters),"RENDERER_FILTERS");
}
function closeServer(s){return new Promise(r=>{if(!s)return r();s.close(()=>r());s.closeAllConnections()});}
async function stopBrowser(){
 if(!browser)return true;
 if(browser.exitCode===null&&browser.signalCode===null){
  try{process.kill(-browser.pid,"SIGTERM")}catch{}
  for(let i=0;i<40&&browser.exitCode===null&&browser.signalCode===null;i++)await wait(50);
  if(browser.exitCode===null&&browser.signalCode===null){try{process.kill(-browser.pid,"SIGKILL")}catch{}}
  for(let i=0;i<40&&browser.exitCode===null&&browser.signalCode===null;i++)await wait(50);
 }
 if(browser.exitCode===null&&browser.signalCode===null)return false;
 // Only the private process group created here may be inspected/signalled.
 try{process.kill(-browser.pid,0);return false}catch(e){return e.code==="ESRCH";}
}
async function main(){
 try{
  require(exactEnv()&&process.getuid()===1000&&process.getgid()===1000&&process.version==="v24.24.0","CHILD_IDENTITY");
  const status=boundedFile("/proc/self/status").toString();
  require(/^CapEff:\s+0+$/m.test(status)&&/^CapBnd:\s+0+$/m.test(status)&&/^NoNewPrivs:\s+1$/m.test(status)&&/^Seccomp:\s+2$/m.test(status),"CHILD_SECURITY");
  require(!fs.existsSync("/var/run/docker.sock")&&!fs.existsSync("/run/docker.sock"),"DOCKER_SOCKET");
  routeProof();stage="NO_ROUTE";await canary("192.0.2.1",4);await canary("2001:db8::1",6);
  stage="BROWSER_IDENTITY";const rs=fs.realpathSync(chrome);require(rs===chrome,"BROWSER_PATH");
  const browserSHA=hashfile(chrome),nodeSHA=hashfile("/smoke-input/node");
  const elf=fs.openSync(chrome,"r");try{const b=Buffer.alloc(64);require(fs.readSync(elf,b,0,64,0)===64&&b.subarray(0,4).equals(Buffer.from([0x7f,0x45,0x4c,0x46]))&&b[4]===2&&b[5]===1&&b.readUInt16LE(18)===62,"ELF_AMD64")}finally{fs.closeSync(elf)}
  const readelf=["/usr/bin/readelf","/bin/readelf"].find(p=>fs.existsSync(p));require(readelf,"LOADER_TOOL");
  const ld=executable(readelf,["-l",chrome]);const loader=ld.match(/Requesting program interpreter: ([^\]]+)\]/);
  require(loader&&loader[1]==="/lib64/ld-linux-x86-64.so.2"&&fs.existsSync(loader[1]),"ELF_LOADER");
  const deps=executable("/usr/bin/ldd",[chrome]);require(deps.length>0&&!deps.includes("not found"),"ELF_DEPENDENCY");
  const page=boundedFile("/smoke-input/smoke.html");require(createHash("sha256").update(page).digest("hex")===PIN.page_sha256,"PAGE_HASH");
  fs.mkdirSync(env.HOME,{mode:0o700});fs.mkdirSync(env.TMPDIR,{mode:0o700});
  stage="LOCAL_SERVER";let calls=0,bad=0;
  server=http.createServer((req,res)=>{
   if(req.method!=="GET"||req.url!=="/smoke.html"||req.headers.host!=="127.0.0.1:18765"){bad++;res.writeHead(404);res.end();return;}
   calls++;res.writeHead(200,{"Content-Type":"text/html; charset=utf-8","Content-Security-Policy":PIN.http_csp,"Cache-Control":"no-store","Content-Length":page.length});res.end(page);
  });
  await new Promise((resolve,reject)=>{server.once("error",reject);server.listen(18765,"127.0.0.1",resolve)});
  stage="BROWSER_LAUNCH";
  browser=spawn(chrome,["--headless=new","--remote-debugging-address=127.0.0.1","--remote-debugging-port=18766","--user-data-dir="+env.HOME+"/profile","--no-first-run","--no-default-browser-check","--disable-background-networking","--window-size=800,600","about:blank"],{env,stdio:"ignore",detached:true});
  nativeStarted=true;browser.on("error",()=>{});
  let version=null;for(let i=0;i<50;i++){if(browser.exitCode!==null||browser.signalCode!==null)throw new Error("BROWSER_EXIT");try{version=await localJSON("/json/version");break}catch{await wait(100)}}
  require(version&&version.Browser==="Chrome/161.0.8219.4"&&isBrowserCDP(version.webSocketDebuggerUrl),"CDP_VERSION");
  ws=await cdpConnect(version.webSocketDebuggerUrl);const p=protocol(ws);
  const ver=await p.cmd("Browser.getVersion");require(ver.product==="Chrome/161.0.8219.4","BROWSER_VERSION");
  stage="SANDBOX_PROOF";const sandbox=await target(p,"chrome://sandbox/");
  let sandboxText="";
  for(let i=0;i<20;i++){sandboxText=await evaluate(p,sandbox,"document.body.innerText");if(typeof sandboxText==="string"&&sandboxText.includes("You are adequately sandboxed"))break;await wait(100)}
  require(typeof sandboxText==="string"&&sandboxText.includes("You are adequately sandboxed")&&!/NOT adequately sandboxed/i.test(sandboxText)&&/PID namespaces\s+Yes/i.test(sandboxText)&&/Seccomp-BPF sandbox\s+Yes/i.test(sandboxText),"BROWSER_SANDBOX_STATUS");
  await p.cmd("Target.closeTarget",{targetId:sandbox.targetId});
  stage="SYNTHETIC_PAGE";const pageTarget=await target(p,PAGE_URL);
  require(await evaluate(p,pageTarget,"location.href")===PAGE_URL,"PAGE_ORIGIN");
  const before=await evaluate(p,pageTarget,DOM_READ_EXPR);const pointer=syntheticPointerCommands(before);require(pointer!==null,"BEFORE_DOM");
  require(await evaluate(p,pageTarget,'(() => {const b=document.getElementById("smoke-button"); const r=b.getBoundingClientRect(); return b.contains(document.elementFromPoint(r.left+r.width/2,r.top+r.height/2));})()')===true,"POINTER_HIT_TARGET");
  for(const x of pointer)await p.cmd(x.method,x.params,pageTarget.sessionId);
  const after=await evaluate(p,pageTarget,DOM_READ_EXPR);
  require(after&&after.count==="1"&&after.status==="Activated"&&after.visible===true&&after.viewportWidth===before.viewportWidth&&after.viewportHeight===before.viewportHeight,"AFTER_DOM");
  await wait(250);
  const local=p.events.slice(pageTarget.from).filter(e=>e.sessionId===pageTarget.sessionId);
  const requests=local.filter(e=>e.method==="Network.requestWillBeSent");
  require(requests.length===1&&requests[0].params.request.url===PAGE_URL&&!requests[0].params.redirectResponse&&
    local.filter(e=>e.method==="Network.responseReceived"&&e.params.response.url===PAGE_URL&&e.params.response.status===200).length===1&&
    !local.some(e=>["Network.loadingFailed","Runtime.exceptionThrown"].includes(e.method))&&calls===1&&bad===0&&p.healthy(),"PAGE_NETWORK");
  rendererProof(browser.pid);
  await p.cmd("Target.closeTarget",{targetId:pageTarget.targetId});
  stage="OWNED_CLEANUP"; try{await p.cmd("Browser.close")}catch{}
  ws.close();ws=null;require(await stopBrowser(),"BROWSER_RESIDUAL");browser=null;
  await closeServer(server);server=null;
  result={status:"SYNTHETIC_NATIVE_SMOKE_PASS",actualBrowser:true,actualApp:false,nodeExecutableSHA256:nodeSHA,browserExecutableSHA256:browserSHA,sandboxPositive:true,noRouteCanaries:true,loopbackPageOnly:true,buttonCount:1,ownedBrowserExited:true};
  rc=0;
 }catch(e){
  result={status:"HOLD",stage,reason:typeof e.safe==="string"?e.safe:"UNEXPECTED_OR_RUNTIME_HOLD",actualBrowser:nativeStarted,actualApp:false};
 }finally{
  try{if(ws)ws.close();const stopped=await stopBrowser();await closeServer(server);if(!stopped){rc=2;result={status:"HOLD",stage:"OWNED_CLEANUP",reason:"BROWSER_RESIDUAL",actualBrowser:nativeStarted,actualApp:false};}}
  catch{rc=2;result={status:"HOLD",stage:"OWNED_CLEANUP",reason:"CLEANUP_FAILURE",actualBrowser:nativeStarted,actualApp:false};}
 }
 console.log(JSON.stringify(result));process.exitCode=rc;
}
main().catch(()=>{console.log(JSON.stringify({status:"HOLD",stage:"DRIVER",actualApp:false}));process.exitCode=2});
