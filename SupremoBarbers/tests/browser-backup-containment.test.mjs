import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { stripTypeScriptTypes } from "node:module";
import vm from "node:vm";

const source = await readFile(new URL("../src/features/admin/SystemSettings.tsx", import.meta.url), "utf8");
// The actual product component is inspected as source. Its non-JSX prelude
// is evaluated with closed fictional ports; no React app or browser is loaded.
const head = "export function SystemSettings() {\n";
const tail = "\n  return (\n";
assert.equal(source.split(head).length, 2);
assert.equal(source.split(tail).length, 2);
const prelude = source.split(head)[1].split(tail)[0];
const code = stripTypeScriptTypes(prelude + "\nglobalThis.exposed = { handleSave, handleRestoreBackup, backupType: typeof handleCreateBackup };");
const backup = source.match(/<Button\b[^>]*aria-describedby="backup-export-unavailable"[^>]*>[\s\S]*?<\/Button>/g);
assert.equal(backup?.length, 1);
const attrs = backup[0].slice(0, backup[0].indexOf(">") + 1);

function mock(options = {}) {
  const calls = [], messages = [], state = [], effects = [];
  const forbidden = new Proxy(Object.create(null), { get(_obj, prop) { calls.push("UNEXPECTED:" + String(prop)); throw Error("Forbidden fictional port"); }, apply() { calls.push("UNEXPECTED:call"); throw Error("Forbidden fictional port"); }});
  const settings = {
    get: async () => { calls.push("settings.get"); if (options.getReject) throw Error("fictional"); return {businessHours:{openTime:"10:00", closeTime:"19:00"}, loyaltySettings:{pointsPerVisit:11,pointsPerDollar:2},bookingPolicies:{cancellationNoticeDays:3,downPaymentPercentage:40}}; },
    update: async payload => { calls.push(["settings.update",JSON.parse(JSON.stringify(payload))]); if (options.updateReject) throw Error("fictional"); }
  };
  const api = new Proxy({settings},{get(o,p){return p==="settings"?o.settings:forbidden[p];}});
  const context = vm.createContext({
    useState(initial) { const idx=state.length; state.push(options.saving && idx===2 ? true : initial); return [state[idx], next=>{state[idx]=next;}]; },
    useEffect(fn) { effects.push(fn); },
    API:api, toast:{ success:msg=>messages.push(["success",msg]), error:msg=>messages.push(["error",msg]), info:msg=>messages.push(["info",msg]), loading:msg=>messages.push(["loading",msg]) },
    console:{error(){}}, document:forbidden, URL:forbidden, window:forbidden, localStorage:forbidden, sessionStorage:forbidden, navigator:forbidden, Blob:forbidden, ZipWriter:forbidden, BlobWriter:forbidden, TextReader:forbidden, convertToCSV:forbidden, fetch:forbidden,
  },{codeGeneration:{strings:false,wasm:false}});
  vm.runInContext(code,context,{timeout:1000});
  return { calls,messages,state,effects,exposed:context.exposed };
}
async function settle() { await Promise.resolve(); await Promise.resolve(); await Promise.resolve(); }
function staticDisabled() { return /\bdisabled(?=\s|>)/.test(attrs) && !/\bdisabled\s*=/.test(attrs) && !/\bonClick\s*=|\bonKey\w*\s*=|\bhref\s*=|\bformAction\s*=/.test(attrs); }
function attemptFictionalBackupActivation(m, trigger) {
  assert.ok(["click","keyboard","programmatic"].includes(trigger));
  // Static source projection has an inert button, with no event route. This
  // is not a browser click simulation or accessibility/runtime acceptance.
  assert.equal(staticDisabled(),true);
  assert.equal(m.exposed.backupType,"undefined");
}
test("no old data export route, ZIP dependency or download path in SystemSettings",()=>{
  assert.doesNotMatch(source,/handleCreateBackup|ZipWriter|BlobWriter|TextReader|convertToCSV|@zip\.js\/zip\.js|\.getAll\s*\(|createObjectURL|document\.createElement|\.download\s*=|zipCrypto|backup-toast|Password[- ]Protected ZIP|every database table/i);
  assert.deepEqual([...source.matchAll(/\bAPI\.([a-zA-Z]+)\.([a-zA-Z]+)\s*\(/g)].map(m=>m[1]+"."+m[2]),["settings.get","settings.update"]);
});
test("one disabled and inert backup control, with clear unavailable explanation",()=>{
  assert.equal(staticDisabled(),true);
  assert.match(attrs,/type="button"/);
  assert.match(backup[0],/>\s*Backup unavailable\s*<\/Button>/);
  assert.equal((source.match(/id="backup-export-unavailable"/g)||[]).length,1);
  assert.match(source,/Browser backup export is unavailable until a secure, authorized backup process is verified\. No database data is exported here\./);
  assert.doesNotMatch(source,/Download Config|Password-Locked ZIP file/);
});
test("fictional prelude and repeated backup activation attempts have zero data/API/download success activity",()=>{
  const m=mock();
  assert.equal(m.effects.length,1);
  for(const k of ["click","keyboard","programmatic","click"])attemptFictionalBackupActivation(m,k);
  assert.deepEqual(m.calls,[]);assert.deepEqual(m.messages,[]);
});
test("fictional settings mount remains available without backup fetching, success or download",async()=>{
  const m=mock();
  m.effects[0]();await settle();
  assert.deepEqual(m.calls,["settings.get"]);assert.deepEqual(m.messages,[]);
  assert.equal(m.state[0].openTime,"10:00");assert.equal(m.state[1],false);assert.equal(m.state[3],true);
  attemptFictionalBackupActivation(m,"click");
  assert.deepEqual(m.calls,["settings.get"]);assert.deepEqual(m.messages,[]);
});
test("fictional settings load failure does not expose any export path",async()=>{
  const m=mock({getReject:true});
  m.effects[0]();await settle();
  assert.deepEqual(m.calls,["settings.get"]);assert.equal(m.state[1],false);assert.equal(m.state[3],false);
  attemptFictionalBackupActivation(m,"keyboard");assert.deepEqual(m.calls,["settings.get"]);assert.deepEqual(m.messages,[]);
});
test("saving state cannot re-enable the unavailable backup control",()=>{
  const m=mock({saving:true});
  assert.equal(m.state[2],true);
  attemptFictionalBackupActivation(m,"programmatic");assert.deepEqual(m.calls,[]);assert.deepEqual(m.messages,[]);
});
test("unchanged fictional settings save sends only existing settings update",async()=>{
  const m=mock();await m.exposed.handleSave();
  assert.deepEqual(m.calls,[["settings.update",{businessHours:{openTime:"09:00",closeTime:"18:00"},loyaltySettings:{pointsPerVisit:10,pointsPerDollar:1},bookingPolicies:{cancellationNoticeDays:2,downPaymentPercentage:50}}]]);
  assert.equal(m.messages.length,1);assert.match(m.messages[0][1],/Settings saved/);assert.equal(m.state[2],false);assert.equal(m.state[3],true);
  attemptFictionalBackupActivation(m,"click");assert.equal(m.calls.length,1);assert.equal(m.messages.length,1);
});
test("fictional settings save failure retains prior failure behavior without backup side effect",async()=>{
  const m=mock({updateReject:true});await m.exposed.handleSave();
  assert.equal(m.calls.length,1);assert.equal(m.calls[0][0],"settings.update");
  assert.equal(m.messages.length,1);assert.match(m.messages[0][1],/Failed to save settings/);assert.equal(m.state[2],false);assert.equal(m.state[3],false);
  attemptFictionalBackupActivation(m,"click");assert.equal(m.calls.length,1);assert.equal(m.messages.length,1);
});
test("unchanged restore placeholder does not perform any data action (fictional input only)",async()=>{
  const m=mock();const e={target:{value:"FX-PLACEHOLDER"}};
  await m.exposed.handleRestoreBackup(e);
  assert.equal(e.target.value,"");assert.deepEqual(m.calls,[]);assert.equal(m.messages[0][0],"error");
});
