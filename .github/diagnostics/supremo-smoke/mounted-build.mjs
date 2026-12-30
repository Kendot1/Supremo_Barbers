import fs from "node:fs";
import {build} from "vite";
const root="/tmp/mounted-work";
// Build-only, no dev server, no project config, no lifecycle scripts or environment files.
await build({configFile:false,root,envDir:false,mode:"production",logLevel:"silent",plugins:[],define:{"import.meta.env.VITE_USE_LOCAL_BACKEND":"\"false\""},esbuild:{jsx:"automatic"},build:{target:"esnext",outDir:"/tmp/mounted-dist",emptyOutDir:false,sourcemap:false,minify:false,rollupOptions:{input:root+"/mounted.html"},reportCompressedSize:false}});
if(!fs.statSync("/tmp/mounted-dist/mounted.html").isFile())throw Error("NO_BUILD");
