import React from "react";
import {createRoot} from "react-dom/client";
import {makeMock,user,token} from "./mounted-mock.mjs";
let fatal=0;
const fixed=Date.parse("2030-06-18T01:00:00Z"), NativeDate=Date;
class FixtureDate extends NativeDate {constructor(...args){super(...(args.length?args:[fixed]))}static now(){return fixed}}
Object.defineProperty(globalThis,"Date",{value:FixtureDate,writable:false,configurable:false});
const foreign=location.hash==="#foreign";
const fake=makeMock({foreign});
Object.defineProperty(globalThis,"fetch",{value:fake.fetchMock,writable:false,configurable:false});
const blocked=()=>{fatal++;throw Error("NATIVE_NETWORK_FORBIDDEN")};
for(const name of ["XMLHttpRequest","WebSocket","EventSource"]){Object.defineProperty(globalThis,name,{value:blocked,writable:false,configurable:false})}
Object.defineProperty(navigator,"sendBeacon",{value:blocked,writable:false,configurable:false});
addEventListener("error",()=>fatal++);addEventListener("unhandledrejection",()=>fatal++);
Object.defineProperty(globalThis,"fixture",{value:Object.freeze({arm:fake.arm,releaseProfile:fake.releaseProfile,releaseAck:fake.releaseAck,releaseRead:fake.releaseRead,snapshot:()=>({...fake.snapshot(),fatal})}),writable:false,configurable:false});
const {setAuthSession}=await import("./src/utils/authStorage.ts");
setAuthSession(user,token);
const {default:App}=await import("./src/App.tsx");
createRoot(document.getElementById("root")).render(React.createElement(App));
