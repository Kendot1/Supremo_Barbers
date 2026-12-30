// Private, pure source-only contract. No I/O, browser or transport implementation.
// The actual runner must independently prove origin of the normalized evidence.
// A pure PASS cannot authorize execution, create an image or validate the host.
export const PAGE_URL = "http://127.0.0.1:18765/smoke.html";
export const PAGE_PORT = 18765;
export const CDP_PORT = 18766;
export const PUBLISHED_COMMIT = "60f297ae4d0c24cb59eb6e1ea667eec546248403";
export const PUBLISHED_TREE = "cbe43d838f9c7d424d374ef4a39868093559f37f";
export const EXPECTED_ENV = Object.freeze({
  HOME: "/tmp/smoke-home",
  TMPDIR: "/tmp/smoke-tmp",
  PATH: "/opt/smoke-node/bin:/usr/bin:/bin",
  LANG: "C.UTF-8",
  TZ: "UTC",
});
const own = (o, k) => Object.getOwnPropertyDescriptor(o,k);
function exact(o, keys) {
  if (!o || typeof o !== "object" || Object.getPrototypeOf(o)!==Object.prototype) return false;
  const ks=Reflect.ownKeys(o);
  return ks.length===keys.length && keys.every(k=>{
    const d=own(o,k); return d && d.enumerable && Object.hasOwn(d,"value");
  });
}
const shape=(o,expected)=>exact(o,Object.keys(expected))&&Object.keys(expected).every(k=>o[k]===expected[k]);
function strictArray(a) {
  if (!Array.isArray(a) || a.length>64 || Reflect.ownKeys(a).length!==a.length+1) return false;
  return Array.from({length:a.length},(_,i)=>i).every(i=>{
    const d=own(a,String(i));return d?.enumerable && Object.hasOwn(d,"value");
  });
}
const unique = a => strictArray(a) && new Set(a).size===a.length;
const hold = code => Object.freeze({status:"HOLD",code,actualRuntimeVerified:false});
const pass = () => Object.freeze({status:"PURE_CONTRACT_PASS_RUNTIME_HOLD",actualRuntimeVerified:false});
const mintedPreflights = new WeakSet();
const NO_ROUTE = new Set(["ENETUNREACH","EHOSTUNREACH"]);

// Only MOCK evidence is accepted here. HostConfig, effective child identity,
// image child/layer/content, route tables, sandbox, cleanup must be measured
// by a future independently reviewed controller, never supplied by page JS.
export function syntheticPreflight(e) {
  try {
    if (!exact(e,["kind","commit","tree","container","env","network","canaries","browser","cleanup"])) return hold("SHAPE");
    if (e.kind!=="FICTIONAL_SMOKE_EVIDENCE" || e.commit!==PUBLISHED_COMMIT || e.tree!==PUBLISHED_TREE) return hold("IDENTITY");
    if (!shape(e.container,{networkMode:"none",nonroot:true,readonlyRoot:true,capDropAll:true,
      noNewPrivileges:true,seccompRestricted:true,privateIPC:true,privatePID:true,
      noHostPorts:true,noHostMounts:true,noDevices:true,noDockerSocket:true,pullNever:true})) return hold("CONTAINER");
    if (!shape(e.env,EXPECTED_ENV)) return hold("ENVIRONMENT");
    if (!exact(e.network,["interfaces","addresses","routes","allTablesMeasured"]) ||
        e.network.allTablesMeasured!==true ||
        !unique(e.network.interfaces) || e.network.interfaces.length!==1 || e.network.interfaces[0]!=="lo" ||
        !unique(e.network.addresses) || !e.network.addresses.includes("127.0.0.1/8") ||
        e.network.addresses.some(a=>!["127.0.0.1/8","::1/128"].includes(a)) ||
        !strictArray(e.network.routes) || e.network.routes.length===0 ||
        !e.network.routes.some(r=>exact(r,["interface","destination","gateway"]) && ["127.0.0.0/8","127.0.0.1/32"].includes(r.destination)) ||
        e.network.routes.some(r=>!exact(r,["interface","destination","gateway"]) ||
          r.interface!=="lo" || r.gateway!==null ||
          !["127.0.0.0/8","127.0.0.0/32","127.0.0.1/32","127.255.255.255/32","::1/128"].includes(r.destination))) return hold("NETWORK");
    if (!exact(e.canaries,["v4","v6"]) ||
        !exact(e.canaries.v4,["address","error"]) || e.canaries.v4.address!=="192.0.2.1" || !NO_ROUTE.has(e.canaries.v4.error) ||
        !exact(e.canaries.v6,["address","error"]) || e.canaries.v6.address!=="2001:db8::1" || !NO_ROUTE.has(e.canaries.v6.error)) return hold("NO_ROUTE_CANARY");
    if (!shape(e.browser,{version:"161.0.8219.4",revision:1260,
        browserSandboxPositive:true,rendererSandboxPositive:true,
        loopbackOnly:true,ownedChild:true,noForbiddenFlags:true})) return hold("BROWSER");
    if (!shape(e.cleanup,{ownedChildOnly:true,descendantsExited:true,tempCleaned:true,noResidualPort:true})) return hold("CLEANUP");
    const receipt=pass();mintedPreflights.add(receipt);return receipt;
  } catch {return hold("SHAPE");}
}
// Exact URL strings, not URL normalization: no hostname aliases, odd IPv4,
// credentials, redirects or URL fragments. Real socket binding still held.
export function isPageURL(value) {return value===PAGE_URL;}
export function isBrowserCDP(value) {
  return typeof value==="string" && /^ws:\/\/127\.0\.0\.1:18766\/devtools\/browser\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}(?![\s\S])/.test(value);
}
// Driver sequence is a closed specification, not a general evaluation runner.
// Native implementation must independently bound waits, command IDs/session,
// response shape, target origin, viewport and event ordering. This source
// contains no browser launch or real transport.
export const STEPS = Object.freeze([
 "browser_version", "fresh_blank_target", "attach_owned_session",
 "page_network_runtime_enable", "navigate_exact_local_page", "load",
 "before_dom", "physical_click", "after_dom", "network_audit", "cleanup"
]);
export const DOM_READ_EXPR = `(() => {
 const b=document.getElementById("smoke-button");
 const r=b.getBoundingClientRect();
 const s=getComputedStyle(b);
 return {count:document.getElementById("smoke-count").textContent,
 status:document.getElementById("smoke-status").textContent,
 visible:r.width>0&&r.height>0&&s.display!=="none"&&s.visibility==="visible"&&!b.disabled,
 x:r.left+r.width/2,y:r.top+r.height/2,viewportWidth:innerWidth,viewportHeight:innerHeight};
})()`;
const layout = d=>exact(d,["count","status","visible","x","y","viewportWidth","viewportHeight"]) &&
 d.visible===true && [d.x,d.y,d.viewportWidth,d.viewportHeight].every(Number.isFinite) &&
 d.viewportWidth>0 && d.viewportWidth<=1920 && d.viewportHeight>0 && d.viewportHeight<=1080 &&
 d.x>0 && d.y>0 && d.x<d.viewportWidth && d.y<d.viewportHeight;
// Permit only one reviewed pointer click with bounded computed viewport coords.
export function syntheticPointerCommands(d) {
  try {
    if (!layout(d)||d.count!=="0"||d.status!=="Ready") return null;
    return Object.freeze([
      Object.freeze({method:"Input.dispatchMouseEvent",params:Object.freeze({type:"mousePressed",x:d.x,y:d.y,button:"left",clickCount:1})}),
      Object.freeze({method:"Input.dispatchMouseEvent",params:Object.freeze({type:"mouseReleased",x:d.x,y:d.y,button:"left",clickCount:1})}),
    ]);
  } catch {return null;}
}
// Validate a closed fictional transcript receipt. A native test must observe
// actual CDP request/response/network/error events, not manufacture these fields.
export function syntheticJourney(t, preflight) {
  try{
    if (!mintedPreflights.has(preflight) || preflight?.status!=="PURE_CONTRACT_PASS_RUNTIME_HOLD" || preflight.actualRuntimeVerified!==false)
      return hold("PREFLIGHT");
    if (!exact(t,["kind","steps","pageURL","cdpURL","before","pointer","after","networkRequests","redirects","errors","cleanup"]) ||
        t.kind!=="FICTIONAL_CDP_TRANSCRIPT" || !strictArray(t.steps) ||
        t.steps.length!==STEPS.length || !STEPS.every((s,i)=>t.steps[i]===s)) return hold("SEQUENCE");
    if (!isPageURL(t.pageURL)||!isBrowserCDP(t.cdpURL)) return hold("LOOPBACK");
    const p=syntheticPointerCommands(t.before);
    if (!p || !strictArray(t.pointer) || t.pointer.length!==2 ||
        !t.pointer.every((x,i)=>exact(x,["method","params"])&&x.method===p[i].method&&shape(x.params,p[i].params)))
      return hold("POINTER");
    if (!layout(t.after)||t.after.count!=="1"||t.after.status!=="Activated"||
        t.after.viewportWidth!==t.before.viewportWidth||t.after.viewportHeight!==t.before.viewportHeight)
      return hold("DOM");
    if (!strictArray(t.networkRequests)||t.networkRequests.length!==1||t.networkRequests[0]!==PAGE_URL||
        !strictArray(t.redirects)||t.redirects.length!==0||!strictArray(t.errors)||t.errors.length!==0) return hold("NETWORK_EVENTS");
    if (!shape(t.cleanup,{ownedTargetClosed:true,ownedBrowserExited:true,noResidualPort:true})) return hold("CLEANUP");
    return pass();
  } catch {return hold("SHAPE");}
}
