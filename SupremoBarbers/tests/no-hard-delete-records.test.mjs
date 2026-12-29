import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { stripTypeScriptTypes } from 'node:module';
import vm from 'node:vm';

// Source-only fictional contract: no route server, browser, localStorage,
// real API, provider or repository data is loaded or executed.
const read = async path => (await readFile(new URL(path, import.meta.url), 'utf8')).replace(/\r\n/g, '\n');
const [server, api, local, servicesUI, legacyUI] = await Promise.all([
  read('../supabase/functions/server/index.tsx'),
  read('../src/services/api.service.ts'),
  read('../src/services/local-backend.service.ts'),
  read('../src/features/admin/ServicesModule.tsx'),
  read('../src/features/admin/ServiceManagement.tsx'),
]);
function section(source, start, end) {
  assert.equal(source.split(start).length, 2, start);
  const a = source.indexOf(start), b = source.indexOf(end, a + start.length);
  assert.ok(b > a, end);
  return source.slice(a,b);
}
function evaluate(code, sandbox) {
  const context = vm.createContext(sandbox,{ codeGeneration:{strings:false,wasm:false} });
  vm.runInContext(stripTypeScriptTypes(code,{mode:'strip'}),context,{timeout:1000});
  return context;
}
function failPort(name) { return () => { throw new Error('Unexpected fictional port: '+name); }; }
const cases = [
  {kind:'service',collection:'services',code:'SERVICE_DELETE_DISABLED',message:'Service deletion is disabled. Records are retained.'},
  {kind:'appointment',collection:'appointments',code:'APPOINTMENT_DELETE_DISABLED',message:'Appointment deletion is disabled. Records are retained.'},
];
function handlerFor(c) {
  const route = '/make-server-70e1fc66/api/'+c.collection+'/:id';
  const snippet = section(server, 'app.delete("'+route+'", (c) => {', '\n});')+'\n});';
  let handler, count=0;
  evaluate(snippet, {
    app:{delete(path, callback) {assert.equal(path,route);count++;handler=callback;}},
    requirePrivilegedUser:failPort('authorization read'),
    getAdminClient:failPort('database'),
    console:{error:failPort('error log'),warn:failPort('warning log')},
  });
  assert.equal(count,1); return handler;
}
function deleteFrom(source, collection, type) {
  const start = type === 'facade' ? '  // ==================== '+collection.toUpperCase()+' ====================\n' :
    '  // '+collection[0].toUpperCase()+collection.slice(1)+' endpoints\n';
  assert.equal(source.split(start).length,2);
  const offset = source.indexOf(start);
  const marker = type === 'facade' ? '\n    delete: async ' : '\n    delete(';
  const a = source.indexOf(marker,offset);
  const nextSection = source.indexOf(type==='facade'?'\n  // ====================':'\n  // ',offset+start.length);
  assert.ok(a>offset && (nextSection<0 || a<nextSection));
  const b = source.indexOf('\n    },',a);
  assert.ok(b>a);
  return source.slice(a+1,b+'\n    },'.length);
}
function isolatedMethod(source, collection, type, localMode) {
  const body = deleteFrom(source,collection,type);
  const fail = name => new Proxy(Object.create(null),{get:failPort(name),set:failPort(name)});
  const context=evaluate('globalThis.handler=({'+body+'}).delete;',{
    USE_LOCAL_BACKEND:localMode, LocalBackend:fail('LocalBackend'),
    apiCall:failPort('apiCall'), apiCache:fail('apiCache'),
    getFromStorage:failPort('getFromStorage'), saveToStorage:failPort('saveToStorage'),
    STORAGE_KEYS:fail('STORAGE_KEYS'), localStorage:fail('localStorage'), sessionStorage:fail('sessionStorage'),
    fetch:failPort('fetch'), console:{error:failPort('log')},
  });
  return context.handler;
}
for (const c of cases) {
  test(c.kind+' route: fixed 410, id-independent, no body/lookup/DB/audit',()=>{
    const h=handlerFor(c);
    for (const scenario of ['anonymous','customer','barber','admin','super-admin','malformed-target']) {
      let responseCount=0;
      const context=new Proxy({json(body,status){
        responseCount++;
        assert.equal(status,410);
        assert.deepEqual(JSON.parse(JSON.stringify(body)),{success:false,error:c.message,code:c.code});
        return {status};
      }},{get(target,key){ if(key==='json') return target.json; throw Error('Unexpected context access '+scenario+':'+String(key)); }});
      assert.equal(h(context).status,410);assert.equal(responseCount,1);
    }
  });
  for (const localMode of [false,true]) {
    test(c.kind+' facade: '+(localMode?'explicit local':'connected')+' rejects before backend or cache',async()=>{
      const h=isolatedMethod(api,c.collection,'facade',localMode);
      for (const target of ['FX-record-A','FX-record-B','',undefined,Object.freeze({id:'FX-record-C'})]) {
        await assert.rejects(h(target), e=>e?.message==='Permanent '+c.kind+' deletion is disabled. Records are retained.');
      }
    });
  }
  test(c.kind+' direct local function rejects before reading/writing mock records',()=>{
    const h=isolatedMethod(local,c.collection,'direct',true);
    for (const target of ['FX-record-A','FX-record-B','',undefined]) {
      assert.throws(()=>h(target),e=>e?.message==='Permanent '+c.kind+' deletion is disabled. Records are retained.');
    }
  });
}
test('current ServicesModule removes both permanent-delete buttons and modal without fake success',()=>{
  for(const token of ['handleDeleteService','deleteConfirmation','setDeleteConfirmation','isDeleting','setIsDeleting','API.services.delete','PasswordConfirmationDialog','Delete this service permanently','Service deleted successfully','Delete Service']) {
    assert.ok(!servicesUI.includes(token),token);
  }
  assert.equal((servicesUI.match(/<Trash2\b/g)||[]).length,1,'retain image-removal icon only');
  assert.ok(servicesUI.includes('onClick={removeImage}'));
  assert.equal((servicesUI.match(/handleOpenDialog\(service\)/g)||[]).length,2,'desktop and mobile edit');
  assert.equal((servicesUI.match(/handleToggleStatus\(service\)/g)||[]).length,2,'pre-existing status controls');
  assert.ok(servicesUI.includes('onBookService(service.id)'));
  assert.ok(servicesUI.includes('const handleSaveService = async'));
});
test('legacy ServiceManagement removes delete route, modal branch and fabricated offline success',()=>{
  for(const token of ['handleDeleteService','confirmDeleteService','API.services.delete','action: \'delete\'','action === \'delete\'','Confirm Service Deletion','Service deleted','Failed to delete service','<Trash2']) assert.ok(!legacyUI.includes(token),token);
  assert.ok(legacyUI.includes('title="Confirm Service Edit"'));
  assert.ok(legacyUI.includes("action: 'edit' | null;"));
  assert.ok(legacyUI.includes("if (passwordConfirmation.action === 'edit')"));
  assert.ok(legacyUI.includes('Permanent deletion is disabled.'));
  assert.ok(legacyUI.includes('onClick={() => handleEditClick(service)}'));
  assert.ok(legacyUI.includes('const handleEditService = async'));
});
test('legacy actual edit-confirm callback still opens selected service editor (no provider)',()=>{
  const code=section(legacyUI,'  const handleEditClick = ','  const handleEditService = ');
  const fixture={id:'FX-service',name:'Fixture service',imageUrl:'fixture.invalid'};
  let state={isOpen:false,action:null,serviceId:null,serviceName:null},selected=null,preview=null,opened=false;
  const context=evaluate(code+'\nglobalThis.h={handleEditClick,confirmEditService};',{
    services:[fixture],setPasswordConfirmation:value=>{state=value;},get passwordConfirmation(){return state;},
    setEditingService:value=>{selected=value;},setEditImagePreview:value=>{preview=value;},setIsEditDialogOpen:value=>{opened=value;},
  });
  context.h.handleEditClick(fixture);
  assert.equal(state.action,'edit');assert.equal(state.serviceId,fixture.id);
  context.h.confirmEditService();
  assert.equal(selected,fixture);assert.equal(preview,fixture.imageUrl);assert.equal(opened,true);
});
test('separate existing edit and cancellation contracts are not relabeled as deletion',()=>{
  assert.ok(api.includes('cancel: async (customerId: string, appointmentId: string, reason?: string)'));
  assert.ok(api.includes('LocalBackend.appointments.update(appointmentId, { status: \'cancelled\' })'));
  assert.ok(server.includes('app.put("/make-server-70e1fc66/api/services/:id"'));
  assert.ok(servicesUI.includes('isActive: !service.isActive'));
  // Presence is preservation evidence, not branch-safe authority or refund verification.
});
