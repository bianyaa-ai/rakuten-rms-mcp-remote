import express from "express";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { CallToolRequestSchema, ListToolsRequestSchema } from "@modelcontextprotocol/sdk/types.js";
import { z } from "zod";

const PORT = Number(process.env.PORT || 8080);
const GRAPH = "https://graph.facebook.com/" + (process.env.GRAPH_API_VERSION || "v27.0");
const IG = process.env.META_IG_USER_ID || "";
const PAGE = process.env.META_PAGE_ID || "";
const TOKEN = process.env.META_PAGE_ACCESS_TOKEN || "";
const DATA_DIR = process.env.DATA_DIR || "/data";
const DB = path.join(DATA_DIR, "instagram-jobs.json");
const bearer = process.env.MCP_BEARER_TOKEN || "";
const appSecret = process.env.META_APP_SECRET || "";
const verifyToken = process.env.META_WEBHOOK_VERIFY_TOKEN || "";

type Job = {id:string; kind:"image"|"video"; mediaUrl:string; caption:string; scheduledAt:string; status:"queued"|"publishing"|"published"|"failed"|"cancelled"; mediaId?:string; error?:string; createdAt:string};
function load():Job[]{try{return JSON.parse(fs.readFileSync(DB,"utf8")) as Job[]}catch{return []}}
function save(jobs:Job[]){fs.mkdirSync(DATA_DIR,{recursive:true,mode:0o700});const tmp=DB+".tmp";fs.writeFileSync(tmp,JSON.stringify(jobs),{mode:0o600});fs.renameSync(tmp,DB)}
let jobs=load();
const sleep=(n:number)=>new Promise(r=>setTimeout(r,n));
async function graph(pathname:string, method="GET", body?:Record<string,unknown>){
  if(!TOKEN) throw new Error("META_PAGE_ACCESS_TOKEN is not configured");
  const url=new URL(GRAPH+"/"+pathname.replace(/^\//,""));
  if(method==="GET") url.searchParams.set("access_token",TOKEN);
  const init:RequestInit={method,headers:{"Content-Type":"application/json"}};
  if(method!=="GET") init.body=JSON.stringify({...body,access_token:TOKEN});
  const res=await fetch(url,init);const data=await res.json() as any;
  if(!res.ok||data.error) throw new Error(data.error?.message||("Meta API HTTP "+res.status));
  return data;
}
async function publish(kind:"image"|"video",mediaUrl:string,caption:string){
  const container=await graph(IG+"/media","POST",{[kind==="image"?"image_url":"video_url"]:mediaUrl,caption, ...(kind==="video"?{media_type:"REELS"}:{})});
  const id=String(container.id||"");if(!id)throw new Error("Meta did not return a creation container ID");
  for(let i=0;i<20;i++){const status=await graph(id+"?fields=status_code");if(status.status_code==="FINISHED")break;if(status.status_code==="ERROR")throw new Error("Media container processing failed");await sleep(3000);if(i===19)throw new Error("Media container processing timed out");}
  const result=await graph(IG+"/media_publish","POST",{creation_id:id});
  return String(result.id);
}
async function executeDue(){
  const now=Date.now();
  for(const j of jobs){
    if(j.status!=="queued"||Date.parse(j.scheduledAt)>now)continue;
    j.status="publishing";save(jobs);
    try{j.mediaId=await publish(j.kind,j.mediaUrl,j.caption);j.status="published";}catch(e){j.status="failed";j.error=String(e).slice(0,500)}
    save(jobs);
  }
}
setInterval(()=>{void executeDue()},15_000);

const mcp=new Server({name:"iwiss-instagram-mcp",version:"0.1.0"},{capabilities:{tools:{}}});
mcp.setRequestHandler(ListToolsRequestSchema,async()=>({tools:[
{name:"instagram_get_profile",description:"Instagram professional account information",inputSchema:{type:"object",properties:{},additionalProperties:false}},
{name:"instagram_list_conversations",description:"List Instagram DM conversations for linked Page; requires approved messaging permissions",inputSchema:{type:"object",properties:{limit:{type:"integer",minimum:1,maximum:100}},additionalProperties:false}},
{name:"instagram_get_messages",description:"Get recent messages for a conversation (Meta exposes up to 20 most recent)",inputSchema:{type:"object",properties:{conversation_id:{type:"string"}},required:["conversation_id"],additionalProperties:false}},
{name:"instagram_send_message",description:"Send a text reply to an Instagram user using their Instagram-scoped ID",inputSchema:{type:"object",properties:{recipient_id:{type:"string"},text:{type:"string",maxLength:1000}},required:["recipient_id","text"],additionalProperties:false}},
{name:"instagram_publish_post",description:"Publish an image or Reel/video immediately; media URL must be publicly fetchable by Meta",inputSchema:{type:"object",properties:{kind:{type:"string",enum:["image","video"]},media_url:{type:"string"},caption:{type:"string",maxLength:2200}},required:["kind","media_url","caption"],additionalProperties:false}},
{name:"instagram_schedule_post",description:"Schedule image or Reel/video for automatic publishing by Railway. ISO 8601 timestamp required.",inputSchema:{type:"object",properties:{kind:{type:"string",enum:["image","video"]},media_url:{type:"string"},caption:{type:"string",maxLength:2200},scheduled_at:{type:"string"}},required:["kind","media_url","caption","scheduled_at"],additionalProperties:false}},
{name:"instagram_list_scheduled",description:"List scheduled and completed Instagram publishing jobs",inputSchema:{type:"object",properties:{},additionalProperties:false}},
{name:"instagram_cancel_schedule",description:"Cancel a queued Instagram publishing job",inputSchema:{type:"object",properties:{job_id:{type:"string"}},required:["job_id"],additionalProperties:false}}
] }));
mcp.setRequestHandler(CallToolRequestSchema,async(req)=>{
 const a=req.params.arguments as any||{};
 try{
  let out:any;
  switch(req.params.name){
   case "instagram_get_profile": out=await graph(IG+"?fields=id,username,name,account_type,media_count");break;
   case "instagram_list_conversations": out=await graph(PAGE+"/conversations?platform=instagram&fields=id,updated_time,participants,messages.limit(1){id,message,created_time}&limit="+Math.min(100,Math.max(1,Number(a.limit||25))));break;
   case "instagram_get_messages": out=await graph(a.conversation_id+"?fields=id,updated_time,participants,messages.limit(20){id,message,from,to,created_time,attachments}");break;
   case "instagram_send_message": out=await graph("me/messages","POST",{recipient:{id:a.recipient_id},message:{text:a.text},messaging_type:"RESPONSE"});break;
   case "instagram_publish_post": out={id:await publish(a.kind,a.media_url,a.caption)};break;
   case "instagram_schedule_post":{
    if(!Number.isFinite(Date.parse(a.scheduled_at))||Date.parse(a.scheduled_at)<=Date.now())throw new Error("scheduled_at must be a future ISO timestamp");
    const j:Job={id:crypto.randomUUID(),kind:a.kind,mediaUrl:a.media_url,caption:a.caption,scheduledAt:new Date(a.scheduled_at).toISOString(),status:"queued",createdAt:new Date().toISOString()};
    jobs.push(j);save(jobs);out=j;break;
   }
   case "instagram_list_scheduled": out=jobs;break;
   case "instagram_cancel_schedule":{
    const j=jobs.find(x=>x.id===a.job_id);if(!j)throw new Error("Job not found");if(j.status!=="queued")throw new Error("Only queued jobs can be cancelled");j.status="cancelled";save(jobs);out=j;break;
   }
   default: throw new Error("Unknown tool");
  }
  return {content:[{type:"text",text:JSON.stringify(out)}]};
 }catch(e){return {isError:true,content:[{type:"text",text:String(e)}]}}
});

const app=express();
app.use(express.json({limit:"2mb"}));
app.get("/health",(_q,r)=>r.json({ok:true,service:"iwiss-instagram-mcp",jobs:jobs.length}));
app.get("/webhooks/instagram",(q,r)=>{
 const mode=q.query["hub.mode"],token=q.query["hub.verify_token"],challenge=q.query["hub.challenge"];
 if(mode==="subscribe"&&token===verifyToken)return r.status(200).send(String(challenge));
 return r.sendStatus(403);
});
app.post("/webhooks/instagram",(q,r)=>{
 const signature=String(q.header("x-hub-signature-256")||"");
 const expected="sha256="+crypto.createHmac("sha256",appSecret).update(JSON.stringify(q.body)).digest("hex");
 if(!appSecret||!crypto.timingSafeEqual(Buffer.from(signature),Buffer.from(expected)))return r.sendStatus(401);
 // Store webhook event snapshots; full payload is intentionally not logged.
 const eventPath=path.join(DATA_DIR,"instagram-webhooks.jsonl");fs.mkdirSync(DATA_DIR,{recursive:true,mode:0o700});fs.appendFileSync(eventPath,JSON.stringify({receivedAt:new Date().toISOString(),body:q.body})+"\n",{mode:0o600});
 return r.sendStatus(200);
});
app.all("/mcp",async(q,r)=>{
 if(!bearer||q.header("authorization")!=="Bearer "+bearer)return r.sendStatus(401);
 const transport=new StreamableHTTPServerTransport({sessionIdGenerator:undefined});
 await mcp.connect(transport);
 await transport.handleRequest(q,r,q.body);
});
app.listen(PORT,"0.0.0.0",()=>console.log("Instagram MCP listening on "+PORT));
