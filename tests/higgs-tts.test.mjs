import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { build } from "rolldown";
const dir = await mkdtemp(join(tmpdir(),"higgs-test-"));
await build({input:"worker/higgs-tts.ts",platform:"node",output:{file:join(dir,"handler.mjs"),format:"esm",codeSplitting:false}});
const {handleHiggs,higgsStatus,speechPayload}=await import(pathToFileURL(join(dir,"handler.mjs")));
test.after(()=>rm(dir,{recursive:true,force:true}));
const env={BOSON_API_KEY:"fake-boson-key"};
const text="Бүгінгі жаңалықтар. ".repeat(250).trim();
const request=(body,path="/api/higgs-tts",origin="https://example.test")=>new Request("https://example.test"+path,{method:"POST",headers:{"Content-Type":"application/json",Origin:origin},body:JSON.stringify(body)});
test("missing API key and cross-origin browser requests never call provider",async()=>{let calls=0;const fake=async()=>{calls++;throw Error("unexpected")};assert.equal((await handleHiggs(request({text,voice:"adam"}),{},fake)).status,503);assert.equal((await handleHiggs(request({text,voice:"adam"},"/api/higgs-tts","https://other.test"),env,fake)).status,403);assert.equal(calls,0);});
test("fixed model and language, whole long script preserved without browser access password using BOSON_API_KEY",async()=>{let calls=0;const response=await handleHiggs(request({text,voice:"adam"}),env,async(url,init)=>{calls++;assert.equal(url,"https://api.boson.ai/v1/audio/speech");assert.equal(init.headers.Authorization,"Bearer "+env.BOSON_API_KEY);const payload=JSON.parse(init.body);assert.equal(payload.input,text);assert.equal(payload.model,"higgs-tts-3.1");assert.equal(payload.language,"kaz");assert.equal(payload.stream,true);assert.equal(payload.response_format,"pcm");assert.equal(payload.normalize,false);return new Response(new Uint8Array([1,2,3,4]),{headers:{"Content-Type":"application/octet-stream"}});});assert.equal(response.status,200);assert.equal(calls,1);assert.deepEqual(new Uint8Array(await response.arrayBuffer()),new Uint8Array([1,2,3,4]));});
test("oversized and invalid inputs rejected",()=>{assert.throws(()=>speechPayload({text:"а".repeat(6001),voice:"adam"}));assert.throws(()=>speechPayload({text:"Сәлем",voice:"invalid"}));});
test("voice registration needs explicit permission and valid reference",async()=>{let calls=0;const body={refAudio:"data:audio/wav;base64,AAAA",refText:"Сәлем",title:"Test",consent:true};const fake=async(url,init)=>{calls++;assert.equal(url,"https://api.boson.ai/v1/audio/voices");assert.equal(JSON.parse(init.body).ref_text,"Сәлем");return Response.json({voice_id:"voice_"+"a".repeat(64)});};assert.equal((await handleHiggs(request({...body,consent:false},"/api/higgs-voice"),env,fake)).status,400);const res=await handleHiggs(request(body,"/api/higgs-voice"),env,fake);assert.equal((await res.json()).voiceId,"voice_"+"a".repeat(64));assert.equal(calls,1);});
test("no credentials leaked and no automatic retry",async()=>{let calls=0;const res=await handleHiggs(request({text,voice:"adam"}),env,async()=>{calls++;return new Response(env.BOSON_API_KEY,{status:402})});assert.equal(res.status,502);assert.equal((await res.text()).includes(env.BOSON_API_KEY),false);assert.equal(calls,1);const status=await higgsStatus(env).text();assert.equal(status.includes(env.BOSON_API_KEY),false);assert.equal(JSON.parse(status).accessRequired,false);});

test("Cloudflare-compatible manual redirect never forwards credentials to redirect destinations",async()=>{let calls=0;const res=await handleHiggs(request({text,voice:"adam"}),env,async(url,init)=>{calls++;assert.equal(init.redirect,"manual");return new Response(null,{status:307,headers:{Location:"https://other.test/speech"}});});assert.equal(res.status,502);assert.equal((await res.json()).code,"BOSON_REDIRECT");assert.equal(calls,1);});
test("transport diagnostics do not expose exception contents or secrets",async()=>{const res=await handleHiggs(request({text,voice:"adam"}),env,async()=>{throw new TypeError("Illegal invocation "+env.BOSON_API_KEY)});const data=await res.json();assert.equal(data.code,"BOSON_FETCH_BINDING");assert.equal(JSON.stringify(data).includes(env.BOSON_API_KEY),false);});

test("M4 is an actual native engine selected in the main studio, not an experimental anchor",async()=>{
  const page=await readFile("app/page.tsx","utf8"), studio=await readFile("app/components/HiggsStudio.tsx","utf8");
  assert.match(page,/type Engine = [^;]+\x22higgs\x22/);
  assert.match(page,/value="higgs" checked=\{engine === "higgs"\} onChange=\{\(\) => selectEngine\("higgs"\)\}/);
  assert.match(page,/engine === "higgs" \? \(\s*<HiggsStudio sourceText=\{text\} \/>/);
  assert.equal((page.match(/<HiggsStudio sourceText=\{text\} \/>/g)||[]).length,1);
  assert.doesNotMatch(page,/href="#higgs-tts"/);
  assert.match(page,/engine !== "higgs" && engine !== "omnivoice" && engine !== "piper"/);
  assert.match(page,/characterLimit = engine === "higgs" \? 6000/);
  assert.match(studio,/const text = sourceText;/);
  assert.match(studio,/className="generate-button"/);
  assert.match(studio,/download="qazaq-radio-m4.wav"/);
  assert.doesNotMatch(studio,/载入主文稿|实验\)|（实验）|setText\(/);
});
