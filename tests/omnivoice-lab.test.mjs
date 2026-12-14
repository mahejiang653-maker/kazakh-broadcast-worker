import assert from 'node:assert/strict';
import test from 'node:test';
import {existsSync} from 'node:fs';
import {mkdtemp,readFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {pathToFileURL} from 'node:url';
import {build} from 'rolldown';
import {createEvaluationStorage} from '../scripts/omnivoice-eval-store.mjs';
import {verifyOmniCutover} from '../scripts/verify-omnivoice-cutover.mjs';
const dir=await mkdtemp(join(tmpdir(),'omni-lab-'));
let api={};
let jobs={},gateway={};
if(existsSync('app/lib/omnivoice-lab.ts')){
  await build({input:'app/lib/omnivoice-lab.ts',platform:'node',output:{file:join(dir,'lab.mjs'),format:'esm',codeSplitting:false}});
  api=await import(pathToFileURL(join(dir,'lab.mjs')));
}
for(const [path,name] of [['app/lib/omnivoice-job.ts','jobs'],['worker/omnivoice-lab.ts','gateway']])if(existsSync(path)){
  await build({input:path,platform:'node',output:{file:join(dir,`${name}.mjs`),format:'esm',codeSplitting:false}});
  const loaded=await import(pathToFileURL(join(dir,`${name}.mjs`)));if(name==='jobs')jobs=loaded;else gateway=loaded;
}
test.after(()=>rm(dir,{recursive:true,force:true}));
const productionUrl='https://worker.test/api/omnivoice-kazakh';
const dedicatedEnv={OMNIVOICE_SERVICE_URL:'https://omni-backend.test',OMNIVOICE_SERVICE_TOKEN:'fixture-token\n'};
const studioEnv={...dedicatedEnv,OMNIVOICE_KAZAKH_STUDIO_ENABLED:'true'};
function agreedProbe(overrides={}){
  return {model:'kazakh',transport:'dedicated',mode:'design',text:'Қайырлы таң, тораптастар.',
    voice:api.NEWS_VOICES[0].voice,settings:{steps:16,guidance:2,speed:1,denoise:true,seed:83},usage:'noncommercial-research',...overrides};
}
function fakeWav(){
  return api.encodeWav(Float32Array.from({length:28800},(_,i)=>0.12*Math.sin(i*Math.PI/60)));
}
test('the native OmniVoice switch remains off without its own flag or dedicated configuration',async t=>{
  const upstream=t.mock.method(globalThis,'fetch',()=>{throw new Error('no upstream calls allowed');});
  const probe=()=>new Request(productionUrl);
  const disabled=await gateway.handleOmniLab(probe(),{...dedicatedEnv,OMNIVOICE_KAZAKH_LAB_ENABLED:'true'},true);
  assert.equal(disabled.status,404);
  assert.equal(api.isOmniStudioEnabled(await disabled.json()),false);
  const unconfigured=await gateway.handleOmniLab(probe(),{OMNIVOICE_KAZAKH_STUDIO_ENABLED:'true'},true);
  assert.equal(unconfigured.status,503);
  assert.equal(api.isOmniStudioEnabled(await unconfigured.json()),false);
  const enabled=await gateway.handleOmniLab(probe(),studioEnv,true);
  assert.equal(api.isOmniStudioEnabled(await enabled.json()),true);
  assert.equal(upstream.mock.callCount(),0);
});
test('native studio never sends public or substitute model requests and only returns the pinned WAV',async t=>{
  const target=api.OMNI_LOCK.models.kazakh;
  let revision=api.OMNI_LOCK.models.base.revision;
  const upstream=t.mock.method(globalThis,'fetch',async (url,request)=>{
    assert.equal(url,'https://omni-backend.test/v1/synthesize');
    assert.equal(request.headers.Authorization,'Bearer fixture-token');
    const data=JSON.parse(request.body);
    assert.equal(data.model,'kazakh');
    assert.equal(data.revision,target.revision);
    assert.equal(data.instruct,api.NEWS_VOICES[0].instruct);
    return new Response(fakeWav(),{headers:{'Content-Type':'audio/wav','X-Omni-Revision':revision}});
  });
  const post=(body)=>gateway.handleOmniLab(new Request(productionUrl,{method:'POST',body:JSON.stringify(body)}),studioEnv,true);
  assert.equal((await post(agreedProbe({model:'legacy'}))).status,400);
  assert.equal((await post(agreedProbe({transport:'shared'}))).status,400);
  assert.equal((await post(agreedProbe({usage:null}))).status,403);
  assert.equal(upstream.mock.callCount(),0);
  assert.equal((await post(agreedProbe())).status,502);
  revision=target.revision;
  const generated=await post(agreedProbe());
  assert.equal(generated.status,200);
  assert.equal(generated.headers.get('X-Omni-Model'),target.id);
  assert.equal(generated.headers.get('X-Omni-Revision'),target.revision);
  assert.equal(generated.headers.get('X-Omni-Provenance'),'dedicated-pinned');
  assert.ok(api.decodeWav(await generated.arrayBuffer()).samples.length>24000);
});
test('production release requires approved hosting and fresh non-silent audio from the exact weights',async()=>{
  const target=api.OMNI_LOCK.models.kazakh;
  let meta={version:api.OMNI_LOCK.version,modelRevisions:{kazakh:target.revision},noncommercialConfirmed:false,authorizationConfigured:true};
  let cache='false';
  let synthesisCalls=0;
  let audio=fakeWav();
  const probe=async (url,init)=>{
    assert.equal(init.redirect,'error');
    assert.equal(init.headers.Authorization,'Bearer fixture-token');
    if(url.endsWith('/health'))return Response.json(meta);
    assert.equal(url,'https://omni-backend.test/v1/synthesize');
    synthesisCalls++;
    assert.equal(JSON.parse(init.body).revision,target.revision);
    return new Response(audio,{headers:{'X-Omni-Revision':target.revision,'X-Omni-Cache':cache}});
  };
  await assert.rejects(verifyOmniCutover({},probe),/not configured/);
  await assert.rejects(verifyOmniCutover(dedicatedEnv,probe),/confirm noncommercial/);
  assert.equal(synthesisCalls,0);
  meta={...meta,noncommercialConfirmed:true};
  assert.deepEqual(await verifyOmniCutover(dedicatedEnv,probe),{model:target.id,revision:target.revision,seconds:1.2});
  cache='true';
  await assert.rejects(verifyOmniCutover(dedicatedEnv,probe),/fresh WAV/);
  cache='false';
  audio=api.encodeWav(new Float32Array(28800));
  await assert.rejects(verifyOmniCutover(dedicatedEnv,probe),/mostly silent/);
});
const expected=[
 'male, middle-aged, low pitch, moderate, dark, clear',
 'male, young adult, moderate pitch, moderate, moderate, clear',
 'male, middle-aged, very low pitch, slow, dark, clear',
 'male, young adult, moderate pitch, fast, bright, clear',
 'male, middle-aged, low pitch, slow, dark, clear',
];
test('all five news presets retain the exact six-slot model vocabulary',()=>{
  assert.deepEqual(api.NEWS_VOICES?.map(v=>api.buildInstruct(v.voice)),expected);
});
test('ambiguous moderate slots are position validated and invented tags rejected',()=>{
  assert.equal(typeof api.parseVoice,'function');
  assert.throws(()=>api.parseVoice('male, middle-aged, low pitch, dark, moderate, clear'),/speed|语速/i);
  assert.throws(()=>api.parseVoice('male, middle-aged, low pitch, moderate, cinematic, clear'),/timbre|音色/i);
  assert.throws(()=>api.parseVoice('male, middle-aged, low pitch, moderate, dark, clear, whisper'),/six|六/i);
  assert.equal(api.buildInstruct(api.parseVoice(expected[1])),expected[1]);
});
test('semantic plans retain Kazakh words, dates, initials and all original text',()=>{
  assert.equal(typeof api.planOmniText,'function');
  const text=('Бірінші. А. Байтұрсынұлы шин-жиаң, жүңгө, шонжы ауданы, көктоғай ауданы және хормоз бұғазы туралы айтты. 29.11.2026 күні 3,5 пайыз көрсеткіш талқыланды.\n\n' +
    'Екінші. Құлжа мен ұрумшы туралы мәлімет бей жиың қаласында берілді. Ә ө ү ұ қ ғ ң і һ әріптері сақталады.\n\n').repeat(15);
  for(const seconds of [20,30,45]){
    const chunks=api.planOmniText(text,{strategy:'semantic',targetSeconds:seconds});
    assert.equal(chunks.map(c=>c.text).join(''),text);
    for(const c of chunks){assert.equal(c.text,text.slice(c.start,c.end));assert.doesNotMatch(c.text.trim(),/^(Бірінші|Екінші)\.$/u);}
    assert.ok(chunks.every(c=>!c.text.endsWith('А. ')));
    assert.ok(chunks.every(c=>!c.text.includes('29.11.')||c.text.includes('29.11.2026')));
  }
  assert.equal(api.planOmniText(text,{strategy:'whole',targetSeconds:30}).length,1);
});
test('overlong semantic units reject rather than truncate a name or long word',()=>{
  assert.equal(typeof api.planOmniText,'function');
  assert.throws(()=>api.planOmniText('Ә'.repeat(1700),{strategy:'semantic',targetSeconds:20}),/ұз|长|单元/u);
});
test('20, 30 and 45 second policies create different intact plans for the actual long benchmark',async()=>{
  const text=await readFile('tests/fixtures/omnivoice-kazakh-4900.txt','utf8');
  const plans=[20,30,45].map(targetSeconds=>api.planOmniText(text,{strategy:'semantic',targetSeconds,plannerVersion:2}));
  assert.equal(new Set(plans.map(plan=>plan.map(c=>c.end).join(','))).size,3);
  assert.ok(plans[0].length>plans[1].length&&plans[1].length>plans[2].length);
  for(const plan of plans){
    assert.equal(plan.map(c=>c.text).join(''),text);
    assert.ok(plan.every(c=>c.text.trim()&&c.text===text.slice(c.start,c.end)));
    assert.ok(plan.every(c=>!/(?:ш[оo]нжы|көктоғай)$/iu.test(c.text.trim())));
  }
  const withCue='\n\nБірінші.\n\nШин-жиаң өңіріндегі хабарды бірге тыңдайық.\n\nКелесі хабар.';
  const plan=api.planOmniText(withCue,{strategy:'semantic',targetSeconds:20,plannerVersion:2});
  assert.equal(plan.map(c=>c.text).join(''),withCue);
  assert.match(plan[0].text,/Бірінші\.\n\nШин-жиаң/u);
});
test('job identity includes every voice, reference, model revision and seed condition',async()=>{
  assert.equal(typeof api.jobFingerprint,'function');
  const spec={text:'Сәлем.',model:'kazakh',transport:'dedicated',mode:'design',voice:api.NEWS_VOICES[0].voice,settings:{steps:32,guidance:2,denoise:true,speed:1,seed:7},strategy:'semantic',targetSeconds:30,reference:null};
  const first=await api.jobFingerprint(spec);
  assert.equal(first,await api.jobFingerprint(structuredClone(spec)));
  for(const delta of [{model:'base'},{reference:{hash:'other',text:'Reference'}},{settings:{...spec.settings,seed:8}},{voice:api.NEWS_VOICES[4].voice},{targetSeconds:45},{plannerVersion:2}]){
    assert.notEqual(first,await api.jobFingerprint({...spec,...delta}));
  }
});
test('WAV stitching keeps all speech, finite samples and bounded peaks',async()=>{
  assert.equal(typeof api.encodeWav,'function');
  const tone=new Float32Array(24000);for(let i=0;i<tone.length;i++)tone[i]=.25*Math.sin(2*Math.PI*150*i/24000);
  const a=api.encodeWav(tone,24000),b=api.encodeWav(tone,24000);
  const out=await api.joinOmniWavs([{audio:a,boundary:'paragraph'},{audio:b,boundary:'end'}]);
  const decoded=api.decodeWav(await out.arrayBuffer());
  assert.ok(decoded.samples.length>=48000);assert.ok(decoded.samples.every(Number.isFinite));
  assert.ok(Math.max(...decoded.samples.subarray(0,20000))<=.961);
  assert.equal(decoded.sampleRate,24000);
  assert.throws(()=>api.decodeWav(new ArrayBuffer(44)),/WAV/u);
});

function fakeAudio(){const s=new Float32Array(24000*4);for(let i=0;i<s.length;i++)s[i]=.2*Math.sin(2*Math.PI*150*i/24000);return api.encodeWav(s);}
test('a cancelled or failed long job resumes completed chunks with the same immutable condition',async()=>{
  assert.equal(typeof jobs.runOmniJob,'function');
  const spec={text:'Алғашқы хабар осында берілді.\n\nКелесі хабар туралы мәлімет келді.',model:'kazakh',transport:'dedicated',mode:'design',voice:api.NEWS_VOICES[0].voice,settings:{steps:32,guidance:2,denoise:true,speed:1,seed:7},strategy:'semantic',targetSeconds:30,reference:null,anchorDesign:true};
  const values=new Map(),store={get:async k=>values.get(k),put:async(k,v)=>{values.set(k,v);}};
  let fail=true;const calls=[];
  const synth=async body=>{calls.push(body);if(body.index===1&&fail)throw new Error('upstream unavailable');return fakeAudio();};
  await assert.rejects(jobs.runOmniJob(spec,store,synth,undefined,new AbortController().signal),/upstream/u);
  assert.deepEqual(values.get('last-spec'),spec,'reload must be able to restore the entire task, not only cached WAV parts');
  fail=false;const result=await jobs.runOmniJob(spec,store,synth,undefined,new AbortController().signal);
  assert.deepEqual(calls.map(x=>x.index),[0,1,1]);
  assert.equal(calls[1].reference.hash,calls[2].reference.hash);
  assert.equal(calls[1].instruct,'male, middle-aged, low pitch, moderate, dark, clear');
  assert.ok(result.audio.size>1000);
});
test('failed segments have a finite retry budget across repeated resumes',async()=>{
  assert.equal(typeof jobs.runOmniJob,'function');
  const spec={text:'Қысқа хабар.',model:'kazakh',transport:'dedicated',mode:'design',voice:api.NEWS_VOICES[0].voice,settings:{steps:32,guidance:2,denoise:true,speed:1,seed:7},strategy:'semantic',targetSeconds:30,reference:null,anchorDesign:false};
  const values=new Map(),store={get:async k=>values.get(k),put:async(k,v)=>{values.set(k,v);}};let calls=0;
  const synth=async()=>{calls++;throw new Error('fail');};
  for(let i=0;i<4;i++)await assert.rejects(jobs.runOmniJob(spec,store,synth,undefined,new AbortController().signal));
  assert.equal(calls,2);
});
test('a confirmed pre-inference outage keeps cached segments and does not consume the next attempt',async()=>{
  const spec={text:'Алғашқы хабар осында берілді.\n\nКелесі хабар туралы мәлімет келді.',model:'kazakh',transport:'shared',mode:'design',voice:api.NEWS_VOICES[0].voice,settings:{steps:32,guidance:2,denoise:true,speed:1,seed:null},strategy:'semantic',targetSeconds:30,reference:null,anchorDesign:false};
  const values=new Map(),store={get:async k=>values.get(k),put:async(k,v)=>{values.set(k,structuredClone(v));}};
  const calls=[];let ready=false;
  const synth=async body=>{calls.push([body.index,body.attempt]);if(body.index===1&&!ready)throw jobs.omniResponseError({error:'推理尚未开始',code:'space-runtime-error'},503);return fakeAudio();};
  const signal=new AbortController().signal;
  for(let i=0;i<3;i++)await assert.rejects(jobs.runOmniJob(spec,store,synth,undefined,signal),/推理尚未开始/u);
  const id=await api.jobFingerprint(spec),state=await store.get(`job:${id}`);
  assert.equal(state.status,'waiting');assert.equal(state.segments[0].status,'complete');assert.equal(state.segments[1].attempts,0);
  ready=true;const result=await jobs.runOmniJob(spec,store,synth,undefined,signal);
  assert.equal(result.state.status,'complete');assert.deepEqual(calls,[[0,1],[1,1],[1,1],[1,1],[1,1]]);
});
test('single-segment retry does not submit untouched segments and failed replacement preserves a good WAV',async()=>{
  const spec={text:'Алғашқы хабар.\n\nКелесі толық хабар.\n\nСоңғы толық хабар.',model:'base',transport:'dedicated',mode:'design',voice:api.NEWS_VOICES[0].voice,settings:{steps:32,guidance:2,denoise:true,speed:1,seed:null},strategy:'semantic',targetSeconds:30,reference:null,anchorDesign:false};
  const cache=new Map(),store={get:async k=>cache.get(k),put:async(k,v)=>{cache.set(k,structuredClone(v));}};
  const calls=[],signal=new AbortController().signal;
  await assert.rejects(jobs.runOmniJob(spec,store,async b=>{calls.push(b.index);if(b.index===1)throw new Error('segment one failed');return fakeAudio();},undefined,signal),/segment one failed/u);
  const result=await jobs.runOmniJob(spec,store,async b=>{calls.push(b.index);return fakeAudio();},undefined,signal,1);
  assert.deepEqual(calls,[0,1,1]);assert.equal(result.audio,null);assert.equal(result.state.segments[2].attempts,0);
  const first=await store.get(`part:${result.state.id}:0`);
  await assert.rejects(jobs.runOmniJob(spec,store,async b=>{assert.equal(b.index,0);throw new Error('replacement unavailable');},undefined,signal,0),/replacement unavailable/u);
  const restored=await jobs.readOmniJobState(spec,store);
  assert.equal(restored.segments[0].status,'complete');assert.equal(restored.segments[0].attempts,2);
  const preserved=await store.get(`part:${restored.id}:0`);assert.equal(await api.sha256(await preserved.arrayBuffer()),await api.sha256(await first.arrayBuffer()));
});
test('pausing an in-flight segment reuses its attempt identity on resume',async()=>{
  const spec={text:'Бұл қысқа хабар.',model:'kazakh',transport:'dedicated',mode:'design',voice:api.NEWS_VOICES[0].voice,settings:{steps:32,guidance:2,denoise:true,speed:1,seed:7},strategy:'semantic',targetSeconds:30,reference:null,anchorDesign:false};
  const values=new Map(),store={get:async k=>values.get(k),put:async(k,v)=>{values.set(k,v);}};
  const controller=new AbortController(),attempts=[];
  await assert.rejects(jobs.runOmniJob(spec,store,async body=>{attempts.push(body.attempt);controller.abort();return fakeAudio();},undefined,controller.signal),/暂停/u);
  await jobs.runOmniJob(spec,store,async body=>{attempts.push(body.attempt);return fakeAudio();},undefined,new AbortController().signal);
  assert.deepEqual(attempts,[1,1]);
});
test('disk evaluation resumes cached WAV parts and the retry budget after reopening storage',async()=>{
  const folder=join(dir,'persistent-job'),storage=createEvaluationStorage(folder);
  const spec={text:'Алғашқы хабар.\n\nКелесі хабар.',model:'kazakh',transport:'dedicated',mode:'design',voice:api.NEWS_VOICES[0].voice,settings:{steps:32,guidance:2,denoise:true,speed:1,seed:7},strategy:'semantic',targetSeconds:30,reference:null,anchorDesign:true};
  const calls=[];
  await assert.rejects(jobs.runOmniJob(spec,storage,async body=>{calls.push(body.index);if(body.index===1)throw new Error('interrupted');return fakeAudio();},undefined,new AbortController().signal),/interrupted/u);
  const reopened=createEvaluationStorage(folder),saved=await reopened.get('last-spec');
  assert.equal(saved.text,spec.text);
  const id=await api.jobFingerprint(spec),part=await reopened.get(`part:${id}:0`);
  assert.ok(part instanceof Blob);assert.equal(await api.sha256(await part.arrayBuffer()),await api.sha256(await fakeAudio().arrayBuffer()));
  const result=await jobs.runOmniJob(saved,reopened,async body=>{calls.push(body.index);assert.equal(body.attempt,2);assert.ok(body.reference.audio instanceof Blob);return fakeAudio();},undefined,new AbortController().signal);
  assert.deepEqual(calls,[0,1,1]);assert.equal(result.state.status,'complete');
});
test('production has no experimental inference until explicitly enabled',async()=>{
  assert.equal(typeof gateway.handleOmniLab,'function');
  const r=await gateway.handleOmniLab(new Request('https://example.test/api/omnivoice-lab',{method:'POST',body:'{}'}),{});
  assert.equal(r.status,404);
});
test('new model calls require a noncommercial research declaration and shared seed is never silently ignored',async()=>{
  assert.equal(typeof gateway.handleOmniLab,'function');
  const base={text:'Сәлем.',model:'kazakh',transport:'shared',mode:'design',voice:api.NEWS_VOICES[0].voice,settings:{steps:32,guidance:2,denoise:true,speed:1,seed:null},index:0};
  const call=b=>gateway.handleOmniLab(new Request('https://example.test/api/omnivoice-lab',{method:'POST',body:JSON.stringify(b)}),{OMNIVOICE_KAZAKH_LAB_ENABLED:'true'});
  assert.equal((await call(base)).status,403);
  assert.equal((await call({...base,usage:'noncommercial-research',settings:{...base.settings,seed:7}})).status,400);
  assert.equal((await call({...base,usage:'noncommercial-research',reference:{audioBase64:'x',text:'x',authorized:false},mode:'clone'})).status,400);
});
test('original shared model receives its actual bilingual dropdown values',async t=>{
  const host='https://k2-fsa-omnivoice.hf.space';
  t.mock.method(globalThis,'fetch',async(url,init)=>{
    if(String(url).startsWith('https://huggingface.co/api/spaces/'))return Response.json({sha:'64deef91cf1f7bfdfc97ff07502b4cd47a0e361e',runtime:{sha:'64deef91cf1f7bfdfc97ff07502b4cd47a0e361e',stage:'RUNNING'}});
    if(String(url)===host+'/gradio_api/call/_design_fn'){
      const data=JSON.parse(init.body).data;
      if(JSON.stringify(data.slice(9))!==JSON.stringify(['Male / 男','Middle-aged / 中年','Low Pitch / 低音调','Auto','Auto','Auto']))return new Response('invalid dropdown', {status:422});
      return Response.json({event_id:'1234567890abcdef'});
    }
    if(String(url)===host+'/gradio_api/call/_design_fn/1234567890abcdef')return new Response('event: complete\ndata: '+JSON.stringify([{path:'/tmp/gradio/example/output.wav',url:host+'/gradio_api/file=/tmp/gradio/example/output.wav',orig_name:'output.wav',mime_type:'audio/wav',is_stream:false,meta:{_type:'gradio.FileData'}},'Done.'])+'\n\n');
    if(String(url)===host+'/gradio_api/file=/tmp/gradio/example/output.wav')return new Response(fakeAudio());
    throw new Error('Unexpected URL '+url);
  });
  const body={text:'Сәлем.',model:'base',transport:'shared',mode:'design',voice:api.NEWS_VOICES[0].voice,settings:{steps:32,guidance:2,denoise:true,speed:1,seed:null},usage:'noncommercial-research'};
  const response=await gateway.handleOmniLab(new Request('https://example.test/api/omnivoice-lab',{method:'POST',body:JSON.stringify(body)}),{OMNIVOICE_KAZAKH_LAB_ENABLED:'true'});
  assert.equal(response.status,200);
  assert.equal(response.headers.get('Content-Type'),'audio/wav');
  assert.ok((await response.arrayBuffer()).byteLength>1000);
});
test('an opaque Gradio error does not invent a quota diagnosis',async t=>{
  t.mock.method(globalThis,'fetch',async url=>String(url).endsWith('/_design_fn')
    ?Response.json({event_id:'1234567890abcdef'})
    :new Response('event: error\ndata: null\n\n'));
  await assert.rejects(gateway.callGradio('https://demo.test','_design_fn',[],new AbortController().signal),error=>
    /没有.*详情/u.test(error.message)&&!/配额/u.test(error.message));
});
test('a completed Gradio event without audio preserves the actual model error',async t=>{
  t.mock.method(globalThis,'fetch',async url=>String(url).endsWith('/_design_fn')
    ?Response.json({event_id:'1234567890abcdef'})
    :new Response('event: complete\ndata: [null,"Error: ValueError: unsupported condition"]\n\n'));
  await assert.rejects(gateway.callGradio('https://demo.test','_design_fn',[],new AbortController().signal),/ValueError: unsupported condition/u);
});
test('the Worker rejects redirects without requiring the fetch_redirect_error compatibility flag',async t=>{
  let calls=0;
  t.mock.method(globalThis,'fetch',async(url,init)=>{
    calls++;assert.equal(init.redirect,'manual');
    return new Response(null,{status:302,headers:{Location:'https://other.test/result'}});
  });
  await assert.rejects(gateway.callGradio('https://demo.test','_design_fn',[],new AbortController().signal),/重定向/u);
  assert.equal(calls,1);
});
test('a Space startup failure is reported before any reference upload or synthesis call',async t=>{
  const calls=[];t.mock.method(globalThis,'fetch',async url=>{
    calls.push(String(url));
    if(!String(url).startsWith('https://huggingface.co/api/spaces/'))throw new Error('unexpected synthesis request');
    return Response.json({sha:api.OMNI_LOCK.models.kazakh.spaceRevision,runtime:{stage:'RUNTIME_ERROR',errorMessage:'internal diagnostics'}});
  });
  const env={OMNIVOICE_KAZAKH_LAB_ENABLED:'true'},url='https://example.test/api/omnivoice-lab';
  const status=await gateway.handleOmniLab(new Request(url+'?model=kazakh'),env);
  assert.equal(status.status,200);
  const info=await status.json();assert.equal(info.sharedStatus.code,'space-runtime-error');
  assert.doesNotMatch(JSON.stringify(info),/internal diagnostics/u);
  const body={model:'kazakh',text:'Сәлем.',transport:'shared',mode:'design',voice:api.NEWS_VOICES[0].voice,settings:{steps:32,guidance:2,denoise:true,speed:1,seed:null},usage:'noncommercial-research'};
  const response=await gateway.handleOmniLab(new Request(url,{method:'POST',body:JSON.stringify(body)}),env);
  assert.equal(response.status,503);assert.equal((await response.json()).code,'space-runtime-error');
  assert.equal(calls.length,1,'GET and preflight reuse the same short-lived status');
});

const sharedEnv={OMNIVOICE_KAZAKH_STUDIO_ENABLED:'shared'};
const tri=api.OMNI_LOCK.models.kazakh;
function sharedProbe(extra={}){
  return agreedProbe({transport:'shared',sharedConsent:true,spaceRevision:tri.spaceRevision,
    settings:{steps:32,guidance:2,speed:1,denoise:true,seed:null},...extra});
}
function sharedPost(body){
  return new Request(productionUrl,{method:'POST',body:JSON.stringify(body)});
}
test('shared rollout never sends manuscripts without consent, or to a changed model, Space or transport',async t=>{
  const studio=await import(pathToFileURL(join(dir,'gateway.mjs'))+'?changed');
  const mock=t.mock.method(globalThis,'fetch',async()=>Response.json({
    models:['k2-fsa/OmniVoice'],sha:tri.spaceRevision,runtime:{stage:'RUNNING',sha:tri.spaceRevision}}));
  const get=await studio.handleOmniLab(new Request(productionUrl),sharedEnv,true);
  const status=await get.json();
  assert.equal(api.studioTransport(status),'shared');
  assert.equal(api.studioTransport({...status,spaceRevision:'other'}),null);
  assert.equal(status.revision,undefined);
  assert.equal(status.modelRevisionAttested,false);
  for(const [delta,code] of [[{sharedConsent:false},403],[{usage:null},403],[{spaceRevision:'other'},409],[{model:'legacy'},400],[{transport:'dedicated'},400]]){
    assert.equal((await studio.handleOmniLab(sharedPost(sharedProbe(delta)),sharedEnv,true)).status,code);
  }
  assert.equal(mock.mock.callCount(),0);
  assert.equal((await studio.handleOmniLab(sharedPost(sharedProbe()),sharedEnv,true)).status,409);
  assert.equal(mock.mock.callCount(),1);
});
test('ZeroGPU refusal preserves the retry budget; a resumed shared job only uploads its original anchor',async t=>{
  const studio=await import(pathToFileURL(join(dir,'gateway.mjs'))+'?runs');
  const cache=new Map(),store={get:async k=>cache.get(k),put:async(k,v)=>cache.set(k,structuredClone(v))};
  const results=[],uploads=[],event='1234567890abc';
  const url=tri.baseUrl+'/gradio_api/file=/tmp/gradio/mock/audio.wav';
  const ref='/tmp/gradio/'+'3'.repeat(64)+'/reference.wav';
  t.mock.method(globalThis,'fetch',async (path,init)=>{
    if(path===productionUrl)return studio.handleOmniLab(new Request(path,init),sharedEnv,true);
    if(path==='https://huggingface.co/api/spaces/'+tri.space)return Response.json({
      models:[tri.id],sha:tri.spaceRevision,runtime:{stage:'RUNNING',sha:tri.spaceRevision}});
    if(path===tri.baseUrl+'/gradio_api/upload'){
      uploads.push(await api.sha256(await init.body.get('files').arrayBuffer()));return Response.json([ref]);
    }
    if(path===tri.baseUrl+'/gradio_api/queue/join'){
      results.push(JSON.parse(init.body));return Response.json({event_id:event});
    }
    if(path.startsWith(tri.baseUrl+'/gradio_api/queue/data?')){
      const success=results.length!==2;
      const output=success?{data:[{url},'Done.']}:{title:'ZeroGPU quota exceeded',error:'You have exceeded your ZeroGPU runs limit.'};
      const data=JSON.stringify({event_id:event,msg:'process_completed',success,output});
      return new Response('data: {"msg":"process_starts"}\n\ndata: '+data+'\n\n');
    }
    if(path===url)return new Response(fakeAudio());
    throw new Error('Unexpected request: '+path);
  });
  const spec={...sharedProbe(),text:'Бірінші. Бүгін Құлжа қаласында күн ашық.\n\nЕкінші. Келесі хабар осында берілді.',
    strategy:'semantic',targetSeconds:30,reference:null,anchorDesign:true};
  const run=()=>jobs.runOmniJob(spec,store,(body,signal)=>jobs.synthesizeOmniSegment(body,signal,productionUrl,true),undefined,new AbortController().signal);
  await assert.rejects(run(),error=>error instanceof jobs.OmniServiceWaitError&&error.code==='space-quota');
  const state=await jobs.readOmniJobState(spec,store);
  assert.equal(state.status,'waiting');
  assert.deepEqual(state.segments.map(s=>s.attempts),[1,0]);
  assert.ok((await run()).audio.size>1000);
  assert.deepEqual(results.map(r=>r.fn_index),[4,1,1]);
  assert.deepEqual(results[0].data,[state.chunks[0].text,...expected[0].split(', '),'Kazakh']);
  assert.deepEqual(uploads,[state.anchor.hash,state.anchor.hash]);
  assert.equal(results[2].data[3],state.chunks[0].text);
  assert.equal(results[2].data[4],expected[0]);
});
