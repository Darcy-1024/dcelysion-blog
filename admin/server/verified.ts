import {readFile} from "node:fs/promises";
import {join} from "node:path";
import type {LiveIndex} from "../shared/articles.js";
import {contentIdentity, safeIdentity} from "../shared/identity.js";
import {inspect} from "../shared/editor.js";
import {command,safeFile} from "./executor.js";
import {hash} from "./drafts.js";

// Operator-owned, read-only mount, never a path or an assertion from the client.
// A checkout, push receipt, or installed release by itself cannot prove visibility.
export function verifiedCommit(report:Record<string,any>,version:Record<string,any>){
 const sha=report.expectedRevision;
 if(report.passed!==true||!Array.isArray(report.errors)||report.errors.length||!Array.isArray(report.routes)||
 !/^[0-9a-f]{40}$/.test(sha)||version.sourceRevision!==sha||version.releaseId!=="blog-"+sha||
 !/^[0-9a-f]{64}$/.test(version.publicTreeSha256)||version.deploymentEligible!==true||version.buildProvenance!=="github-actions")return null;
 for(const name of ["cloudflare","edgeone"]){
 const route=report.routes.find((r:{source:string})=>r.source===name);
 if(!route||route.checks?.length!==2)return null;
 for(const check of route.checks){
 const results=check.results;
 if(!Array.isArray(results)||!results.some(r=>r.valid===true&&r.pathname==="/__route/probe-v1.bin")||
 !results.some(r=>r.valid===true&&r.pathname==="/__route/version.json"&&r.version?.sourceRevision===sha&&r.version.publicTreeSha256===version.publicTreeSha256&&r.version.releaseId===version.releaseId))return null;
 }
 }
 return sha as string;
}
export function releaseReader(root:string,mount?:string){
 let cached:LiveIndex|undefined;
 return async ():Promise<LiveIndex|null>=>{
 if(!mount)return null;
 try{
 const dist=join(mount,"dist");
 const json=async(folder:string,name:string)=>JSON.parse(await readFile(await safeFile(folder,name),"utf8"));
 const sha=verifiedCommit(await json(mount,"verification.json"),await json(dist,"__route/version.json"));
 if(!sha)return null;
 if(cached?.commit===sha)return cached;
 const posts=new Map<string,string>();
 const names=await command("git",["ls-tree","-r","-z",sha,"--","src/content/posts/"],root);
 for(const record of names.split("\0")){
 const match=/^100644 blob ([0-9a-f]{40})\tsrc\/content\/posts\/(.+\.mdx?)$/u.exec(record);
 if(!match)continue;
 const source=await command("git",["cat-file","blob",match[1]],root);
 const {id,reliable}=contentIdentity(match[2],source);
 const meta=inspect(source,"posts");
 if(!reliable||!safeIdentity(id)||meta.errors.length||meta.values.draft===true)continue;
 try{await safeFile(dist,"posts/"+id+"/index.html")}catch{continue}
 posts.set(id,hash(source));
 }
 let photos:LiveIndex["photos"]=[];
 try{photos=await json(dist,"gallery/automatic.json");if(!Array.isArray(photos))return null;}catch{if(await readFile(join(dist,"gallery/automatic/index.html")).catch(()=>null))return null;}
 return cached={commit:sha,posts,photos};
 }catch{return null;}
 };
}
