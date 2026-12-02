import assert from 'node:assert/strict';
import test from 'node:test';
import {existsSync} from 'node:fs';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {pathToFileURL} from 'node:url';
import {build} from 'rolldown';
import {createEvaluationStorage} from '../scripts/omnivoice-eval-store.mjs';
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
test('job identity includes every voice, reference, model revision and seed condition',async()=>{
  assert.equal(typeof api.jobFingerprint,'function');
  const spec={text:'Сәлем.',model:'kazakh',transport:'dedicated',mode:'design',voice:api.NEWS_VOICES[0].voice,settings:{steps:32,guidance:2,denoise:true,speed:1,seed:7},strategy:'semantic',targetSeconds:30,reference:null};
  const first=await api.jobFingerprint(spec);
  assert.equal(first,await api.jobFingerprint(structuredClone(spec)));
  for(const delta of [{model:'base'},{reference:{hash:'other',text:'Reference'}},{settings:{...spec.settings,seed:8}},{voice:api.NEWS_VOICES[4].voice},{targetSeconds:45}]){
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
