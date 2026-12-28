/**
 * Actor-bound, explicitly unverified client activity reports.
 * No business mutation, payment verification, target authorization or audit
 * completeness is established here. Keep authoritative server events separate.
 */
const MAX_BODY_BYTES = 8192;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const CONTROL = /[\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/u;
const encoder = new TextEncoder();
type ActorRole = "customer" | "barber" | "staff" | "admin" | "super-admin";
type Rule = { category: string; label: string; roles: readonly ActorRole[]; self?: boolean };
const EVERYONE = ["customer", "barber", "staff", "admin", "super-admin"] as const;
const OPERATORS = ["barber", "admin", "super-admin"] as const;
const ADMINS = ["admin", "super-admin"] as const;
const CUSTOMERS = ["customer"] as const;
const selfRule = (label: string): Rule => ({category:"user",label,roles:EVERYONE,self:true});
const regular = (category: string,label: string,roles: readonly ActorRole[]): Rule => ({category,label,roles});
const RULES: Readonly<Record<string,Rule>> = Object.freeze({
  user_login: selfRule("sign-in activity"), user_logout: selfRule("sign-out activity"),
  user_registered: selfRule("registration activity"),
  password_changed: selfRule("password change activity"), profile_updated: selfRule("profile update activity"),
  avatar_uploaded: selfRule("avatar upload activity"), sign_out_all_devices: selfRule("device sign-out activity"),
  new_device_login: selfRule("new-device sign-in activity"),
  appointment_created: regular("appointment","appointment creation activity",EVERYONE),
  appointment_pending: regular("appointment","appointment pending-status activity",OPERATORS),
  appointment_approved: regular("appointment","appointment approval activity",OPERATORS),
  appointment_verified: regular("appointment","appointment verification activity",OPERATORS),
  appointment_confirmed: regular("appointment","appointment confirmation activity",OPERATORS),
  appointment_upcoming: regular("appointment","appointment upcoming-status activity",OPERATORS),
  appointment_completed: regular("appointment","appointment completion activity",OPERATORS),
  appointment_cancelled: regular("appointment","appointment cancellation activity",EVERYONE),
  appointment_rejected: regular("appointment","appointment rejection activity",OPERATORS),
  appointment_rescheduled: regular("appointment","appointment rescheduling activity",EVERYONE),
  appointment_cancelled_by_barber: regular("appointment","barber cancellation activity",["barber"]),
  appointment_cancelled_by_admin: regular("appointment","admin cancellation activity",ADMINS),
  payment_verified: regular("appointment","payment verification activity",OPERATORS),
  payment_approved: regular("payment","payment approval activity",OPERATORS),
  payment_rejected: regular("payment","payment rejection activity",OPERATORS),
  payment_proof_uploaded: regular("payment","payment-proof upload activity",EVERYONE),
  review_submitted: regular("review","review submission activity",CUSTOMERS),
  service_created: regular("service","service creation activity",ADMINS),
  service_updated: regular("service","service update activity",ADMINS),
  user_created: regular("user","account creation activity",ADMINS),
  user_updated: regular("user","account update activity",ADMINS),
  user_suspended: regular("user","account suspension activity",ADMINS),
  user_unsuspended: regular("user","account reactivation activity",ADMINS),
  barber_created: regular("barber","barber creation activity",ADMINS),
  barber_updated: regular("barber","barber update activity",ADMINS),
  settings_changed: regular("settings","settings update activity",ADMINS),
  report_generated: regular("report","report generation activity",ADMINS),
  data_exported: regular("export","export activity",ADMINS),
});
// Deliberately no delete, refund, settlement, login-failed or arbitrary event.
// An allowed report is not authorization for the underlying business action.
const BODY_KEYS = new Set(["action","entity_type","entity_id","user_id","user_role","user_name","user_email","status","details"]);
type Row = {
  user_id: string; username: string; resource: ActorRole;
  entity_type: "user"; entity_id: string; action: string; status: "warning";
  details: { provenance: "client_reported_v1"; verification: "unverified"; reported_action: string; reported_category: string; description: string };
};
type Failure = {ok:false;status:400|401|403|413|415;code:string};
const fail = (status:Failure["status"],code:string):Failure => ({ok:false,status,code});
function plain(x:unknown): x is Record<string,unknown> {
  return x !== null && typeof x === "object" &&
    (Object.getPrototypeOf(x) === Object.prototype || Object.getPrototypeOf(x) === null);
}
function text(x:unknown,max:number): x is string {
  return typeof x === "string" && x.length > 0 && !CONTROL.test(x) && encoder.encode(x).length <= max;
}
function role(x:unknown):ActorRole|null {
  if (typeof x !== "string") return null;
  const s = x.trim().toLowerCase().replace(/_/g,"-");
  return (EVERYONE as readonly string[]).includes(s) ? s as ActorRole : null;
}
/** JSON.parse has already checked grammar. Reject duplicate top-level keys
 * including escape-equivalent keys; nested legacy details are never retained. */
function duplicateTopKeys(s:string):boolean {
  const seen=new Set<string>();
  let depth=0;
  for(let i=0;i<s.length;i++){
    const ch=s[i];
    if(ch==='"'){
      const begin=i++;
      for(;i<s.length;i++){if(s[i]==="\\"){i++;continue;}if(s[i]==='"')break;}
      if(depth===1){
        let j=i+1;while(j<s.length && /[\t\n\r ]/.test(s[j]))j++;
        if(s[j]===":"){const key=JSON.parse(s.slice(begin,i+1)) as string;if(seen.has(key))return true;seen.add(key);}
      }
    }else if(ch==="{"||ch==="[")depth++;
    else if(ch==="}"||ch==="]")depth--;
  }
  return false;
}
export async function readClientAuditReportBody(req:Request):Promise<{ok:true;body:unknown}|Failure>{
  if(!/^application\/json(?:[ \t]*;[ \t]*charset=utf-8)?$/i.test(req.headers.get("content-type")||""))
    return fail(415,"AUDIT_REPORT_CONTENT_TYPE");
  const declared=req.headers.get("content-length");
  if(declared!==null){
    if(!/^(?:0|[1-9][0-9]{0,8})$/.test(declared))return fail(400,"AUDIT_REPORT_BODY");
    if(Number(declared)>MAX_BODY_BYTES)return fail(413,"AUDIT_REPORT_TOO_LARGE");
  }
  if(!req.body)return fail(400,"AUDIT_REPORT_BODY");
  const reader=req.body.getReader(),buffer=new Uint8Array(MAX_BODY_BYTES);let offset=0;
  try{
    while(true){
      const {done,value}=await reader.read();if(done)break;
      if(!value||value.byteLength>MAX_BODY_BYTES-offset){try{await reader.cancel();}catch{/* fixed rejection */}return fail(413,"AUDIT_REPORT_TOO_LARGE");}
      buffer.set(value,offset);offset+=value.byteLength;
    }
    if(!offset||(declared!==null&&Number(declared)!==offset))return fail(400,"AUDIT_REPORT_BODY");
    const raw=new TextDecoder("utf-8",{fatal:true,ignoreBOM:true}).decode(buffer.subarray(0,offset));
    const body:unknown=JSON.parse(raw);
    if(duplicateTopKeys(raw))return fail(400,"AUDIT_REPORT_DUPLICATE_KEYS");
    return {ok:true,body};
  }catch{return fail(400,"AUDIT_REPORT_BODY");}
  finally{reader.releaseLock();}
}
export function buildClientAuditReport(actor:unknown,body:unknown):{ok:true;row:Row}|Failure{
  if(!plain(actor)||actor.is_active!==true||typeof actor.id!=="string"||!UUID.test(actor.id))
    return fail(401,"AUDIT_REPORT_ACTIVE_ACTOR_REQUIRED");
  const actorRole=role(actor.role);
  if(!actorRole)return fail(403,"AUDIT_REPORT_ROLE");
  const actorId=actor.id.toLowerCase();
  const username=text(actor.name,128)&&actor.name.trim()?actor.name.trim():"Account";
  if(!plain(body)||Object.keys(body).some(k=>!BODY_KEYS.has(k)))return fail(400,"AUDIT_REPORT_FIELDS");
  if(typeof body.action!=="string"||!Object.hasOwn(RULES,body.action))return fail(400,"AUDIT_REPORT_ACTION");
  const action=body.action,rule=RULES[action];
  if(!rule.roles.includes(actorRole))return fail(403,"AUDIT_REPORT_ACTION_ROLE");
  if(Object.hasOwn(body,"user_id")&&(typeof body.user_id!=="string"||!UUID.test(body.user_id)||body.user_id.toLowerCase()!==actorId))
    return fail(403,"AUDIT_REPORT_ACTOR_MISMATCH");
  if(Object.hasOwn(body,"user_role")&&role(body.user_role)!==actorRole)
    return fail(403,"AUDIT_REPORT_ACTOR_MISMATCH");
  if(Object.hasOwn(body,"user_name")&&(!text(body.user_name,128)||body.user_name!==actor.name))
    return fail(403,"AUDIT_REPORT_ACTOR_MISMATCH");
  if(Object.hasOwn(body,"user_email")&&(!text(body.user_email,254)||body.user_email!==actor.email))
    return fail(403,"AUDIT_REPORT_ACTOR_MISMATCH");
  if(Object.hasOwn(body,"entity_type")&&body.entity_type!==rule.category)return fail(400,"AUDIT_REPORT_ENTITY_HINT");
  if(Object.hasOwn(body,"entity_id")&&!text(body.entity_id,128))return fail(400,"AUDIT_REPORT_ENTITY_HINT");
  if(rule.self&&Object.hasOwn(body,"entity_id")&&(!UUID.test(body.entity_id as string)||(body.entity_id as string).toLowerCase()!==actorId))
    return fail(403,"AUDIT_REPORT_ENTITY_HINT");
  if(Object.hasOwn(body,"status")&&!["success","error","warning"].includes(body.status as string))
    return fail(400,"AUDIT_REPORT_STATUS_HINT");
  if(Object.hasOwn(body,"details")&&(!plain(body.details)||Object.keys(body.details).length>32))
    return fail(400,"AUDIT_REPORT_DETAILS");
  // Body actor/status/target/metadata never assign authoritative columns.
  // No email, branch, caller timestamps or unverified business entity saved.
  return {ok:true,row:{
    user_id:actorId,username,resource:actorRole,entity_type:"user",entity_id:actorId,
    action:"client_reported_"+action,status:"warning",details:{
      provenance:"client_reported_v1",verification:"unverified",reported_action:action,
      reported_category:rule.category,description:"Unverified client report: "+rule.label+". No business outcome confirmed."
    }
  }};
}
