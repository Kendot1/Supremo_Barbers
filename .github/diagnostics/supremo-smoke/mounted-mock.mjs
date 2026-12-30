import {isValidAppointmentStatusTransition} from "./supabase/functions/server/appointmentRules.ts";
// All strings and rows are made up. No original provider is called.
export const U="10000000-0000-4000-8000-000000000001";
export const B="10000000-0000-4000-8000-000000000002";
export const A="10000000-0000-4000-8000-000000000003";
export const C="10000000-0000-4000-8000-000000000004";
export const S="10000000-0000-4000-8000-000000000005";
export const B2="10000000-0000-4000-8000-000000000006";
export const A2="10000000-0000-4000-8000-000000000007";
export const user=Object.freeze({id:U,name:"Fixture Barber",email:"fixture-barber@example.invalid",role:"barber",is_active:true,active:true});
const anon="fixture-public-anon-only";
const prefix="https://fixture-supremo-invalid.supabase.co/functions/v1/make-server-70e1fc66/api";
export const token="eyJhbGciOiJub25lIn0."+btoa(JSON.stringify({sub:U,exp:2200000000})).replace(/=+$/,"")+".synthetic-only";
const initial=Object.freeze({id:A,customer_id:C,customer_name:"Fixture Own Customer",barber_id:B,barber_name:"Fixture Barber",service_id:S,service_name:"Fixture Cut",appointment_date:"2030-06-18",appointment_time:"10:00",status:"pending",payment_status:"pending",price:100,total_amount:100,down_payment:0,remaining_amount:100});
const clone=x=>structuredClone(x);
const json=(data,status=200)=>new Response(JSON.stringify(data),{status,headers:{"Content-Type":"application/json"}});
const ok=data=>json({success:true,data});
const err=()=>json({success:false,error:"Synthetic fixture rejected"},400);
export function makeMock({foreign=false}={}) {
 let row=clone(initial),reads=0,profileReads=0,gets=0,unexpected=0,issues=0,acks=0,mutations=0,profileHold=null,putHold=null,readHold=null,blockAck=false,blockRead=false,blockProfile=false;
 const trace=[],maximum=100;
 const record=(type,detail)=>{if(trace.length>=maximum)throw Error("TRACE_BOUND");trace.push({type,...(detail?{detail}:{})})};
 function deny(){unexpected++;record("denied");throw Error("FAKE_ROUTE_DENIED")}
 function waitOn(setter){return new Promise(resolve=>setter(resolve))}
 const fixtureRows=()=>foreign?[{...clone(initial),id:A2,customer_name:"Fixture Foreign Customer",barber_id:B2}]:[clone(row)];
 async function fetchMock(input,init={}){
  if(typeof input!=="string"||!input.startsWith(prefix+"/")||input.includes("?")||input.includes("#"))return deny();
  const path=input.slice(prefix.length),method=(init.method||"GET").toUpperCase(),h=new Headers(init.headers);
  if(h.get("authorization")!=="Bearer "+token||h.get("apikey")!==anon||h.get("Content-Type")!=="application/json"||[...h.keys()].some(k=>!["authorization","apikey","content-type"].includes(k)))return deny();
  if(init.signal?.aborted)return deny();
  if(method==="POST"&&path==="/auth/verify"&&!init.body){record("verify");return ok({user:clone(user)})}
  if(method==="GET"&&!init.body){
   if(path==="/users/"+U){record("profile_user");return ok(clone(user))}
   if(path==="/barbers/user/"+U){profileReads++;record("profile_barber");if(blockProfile){blockProfile=false;await waitOn(x=>profileHold=x)}return ok({id:B,user_id:U})}
   if(path==="/barbers/"+B+"/availability"){record("availability");return ok([])}
   if(path==="/notifications/user/"+U){record("notifications");return ok([])}
   if(path==="/appointments/barber/"+B){gets++;record("appointment_get");
    if(blockRead){blockRead=false;await waitOn(x=>readHold=x)}
    reads++;record("appointment_read",row.status);return ok(fixtureRows())
   }
  }
  if(method==="PUT"&&path==="/appointments/"+A&&!foreign){
   let body;try{body=JSON.parse(init.body)}catch{return deny()}
   if(!body||Object.keys(body).length!==1||!["confirmed","completed"].includes(body.status)||row.barber_id!==B||
      !(row.status==="pending"&&body.status==="confirmed"||row.status==="confirmed"&&body.status==="completed")||
      !isValidAppointmentStatusTransition(row.status,body.status))return deny();
   issues++;record("put_issue",body.status);
   if(blockAck){blockAck=false;await waitOn(x=>putHold=x)}
   row={...row,status:body.status};mutations++;acks++;record("put_ack",row.status);return ok(clone(row));
  }
  return deny();
 }
 return Object.freeze({fetchMock,arm(){if(putHold||readHold||profileHold||blockAck||blockRead||blockProfile)throw Error("HOLD_ALREADY_ARMED");blockProfile=true;blockAck=true;blockRead=true},releaseProfile(){if(!profileHold)throw Error("PROFILE_NOT_HELD");let x=profileHold;profileHold=null;x()},releaseAck(){if(!putHold)throw Error("ACK_NOT_HELD");let x=putHold;putHold=null;x()},releaseRead(){if(!readHold)throw Error("READ_NOT_HELD");let x=readHold;readHold=null;x()},snapshot(){return {reads,profileReads,gets,unexpected,issues,acks,mutations,profileHeld:!!profileHold,ackHeld:!!putHold,readHeld:!!readHold,recordStatus:row.status,payment:row.payment_status,otherFieldsUnchanged:JSON.stringify({...row,status:"pending"})===JSON.stringify(initial),trace:clone(trace)}}});
}
