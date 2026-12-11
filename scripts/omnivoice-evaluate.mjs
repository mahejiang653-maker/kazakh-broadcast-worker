/** Real inference only through existing shared GPU services or a configured adapter.
 * No GPU rental or paid provider. A failed/limited case remains a failed case.
 */
import {readFile,writeFile,mkdir,mkdtemp,rm,rename} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import {parseArgs} from 'node:util';
import {build} from 'rolldown';
import {createEvaluationStorage} from './omnivoice-eval-store.mjs';
const {values}=parseArgs({options:{run:{type:'boolean',default:false},model:{type:'string',default:'kazakh'},mode:{type:'string',default:'design'},strategy:{type:'string',default:'semantic'},seconds:{type:'string',default:'30'},preset:{type:'string',default:'A'},text:{type:'string',default:'tests/fixtures/omnivoice-kazakh-4900.txt'},out:{type:'string',default:'outputs/omnivoice-eval'},reference:{type:'string'},transcript:{type:'string'},'reference-kind':{type:'string'},'noncommercial-research':{type:'boolean',default:false},'max-segments':{type:'string',default:'128'},transport:{type:'string',default:'shared'},steps:{type:'string',default:'32'},seed:{type:'string'},'planner-version':{type:'string'},'independent-design':{type:'boolean',default:false}}});
if(!['legacy','base','kazakh'].includes(values.model)||!['design','clone'].includes(values.mode)||!['semantic','whole'].includes(values.strategy))throw new Error('Invalid evaluation case.');
if(values.model==='kazakh'&&!values['noncommercial-research'])throw new Error('Kazakh case requires explicit --noncommercial-research; this does not grant gated weight access.');
const settings={steps:Number(values.steps),guidance:2,denoise:true,speed:1,seed:values.seed===undefined?null:Number(values.seed)};
const maxSegments=Number(values['max-segments']),targetSeconds=Number(values.seconds);
if(!['shared','dedicated'].includes(values.transport)||![20,30,45].includes(targetSeconds)||!Number.isInteger(settings.steps)||settings.steps<8||settings.steps>40||!Number.isInteger(maxSegments)||maxSegments<1||maxSegments>256)throw new Error('Invalid transport, duration, steps or request budget.');
if(settings.seed!==null&&(values.transport==='shared'||!/^\d+$/u.test(values.seed)||!Number.isInteger(settings.seed)||settings.seed>2147483647))throw new Error('A fixed seed requires dedicated transport and an integer in 0–2147483647.');
if(values['planner-version']!==undefined&&!['1','2'].includes(values['planner-version']))throw new Error('Planner version must be 1 or 2.');
const serviceEnv={OMNIVOICE_KAZAKH_LAB_ENABLED:'true',OMNIVOICE_SERVICE_URL:process.env.OMNIVOICE_SERVICE_URL,OMNIVOICE_SERVICE_TOKEN:process.env.OMNIVOICE_SERVICE_TOKEN};
if(values.run&&values.transport==='dedicated'&&(!serviceEnv.OMNIVOICE_SERVICE_URL||!serviceEnv.OMNIVOICE_SERVICE_TOKEN))throw new Error('Set OMNIVOICE_SERVICE_URL and OMNIVOICE_SERVICE_TOKEN for your existing dedicated backend.');
const folder=resolve(values.out);await mkdir(folder,{recursive:true});
const temp=await mkdtemp(join(tmpdir(),'omnivoice-eval-'));
try{
 for(const [path,name] of [['app/lib/omnivoice-lab.ts','contract'],['app/lib/omnivoice-job.ts','jobs'],['worker/omnivoice-lab.ts','gateway']])await build({input:path,platform:'node',output:{file:join(temp,`${name}.mjs`),format:'esm',codeSplitting:false}});
 const contract=await import(pathToFileURL(join(temp,'contract.mjs'))),jobs=await import(pathToFileURL(join(temp,'jobs.mjs'))),gateway=await import(pathToFileURL(join(temp,'gateway.mjs')));
 const text=await readFile(values.text,'utf8');let reference=null;
 if(values.mode==='clone'){
  if(!values.reference||!values.transcript||!['synthetic','authorized'].includes(values['reference-kind']))throw new Error('Clone case requires explicit synthetic/authorized reference and accurate transcript.');
  const raw=await readFile(values.reference),audio=new Blob([raw],{type:'audio/wav'});
  reference={audio,hash:await contract.sha256(await audio.arrayBuffer()),text:await readFile(values.transcript,'utf8'),authorized:true,source:values['reference-kind']==='synthetic'?'synthetic':'upload'};
 }
 const preset=contract.NEWS_VOICES.find(p=>p.id===values.preset);if(!preset)throw new Error('Unknown preset.');
 let previous=null;try{previous=JSON.parse(await readFile(join(folder,'case.json'),'utf8'));}catch(e){if(e.code!=='ENOENT')throw e;}
 const plannerVersion=Number(values['planner-version']??(previous?(previous.plannerVersion??1):2));
 const spec={text,model:values.model,transport:values.transport,mode:values.mode,voice:preset.voice,strategy:values.strategy,targetSeconds,settings,reference,anchorDesign:!values['independent-design'],plannerVersion:plannerVersion===2?2:undefined};
 const plan=contract.planOmniJob(spec),fingerprint=await contract.jobFingerprint(spec);
 if(previous&&previous.fingerprint!==fingerprint)throw new Error('This output folder belongs to another condition or a pre-checkpoint evaluation; choose a new --out folder.');
 const record={version:contract.OMNI_LOCK.version,fingerprint,plannerVersion,model:contract.OMNI_LOCK.models[spec.model],textCharacters:text.length,source:values.text,mode:spec.mode,transport:spec.transport,strategy:spec.strategy,targetSeconds:spec.targetSeconds,anchorDesign:spec.anchorDesign,preset:values.preset,instruct:contract.buildInstruct(spec.voice),settings:spec.settings,referenceHash:reference?.hash??null,sourceReferenceKind:reference?.source??null,plan,segments:previous?.segments??[],gpuPeakBytes:null,ageMeasured:null,speakerEmbeddingCosine:null,wordErrorRate:null,status:values.run?'running':'plan-only',runCount:(previous?.runCount??0)+(values.run?1:0),completedSegments:previous?.completedSegments??0};
 const save=async()=>{await writeFile(join(folder,'case.tmp'),JSON.stringify(record,null,2));await rename(join(folder,'case.tmp'),join(folder,'case.json'));};
 if(!previous||values.run)await save();
 if(!values.run){console.log(JSON.stringify({status:'plan-only',characters:text.length,chunks:plan.length}));}
 else{
  const store=createEvaluationStorage(join(folder,'.job-cache'));
  let calls=0;const started=performance.now();
  const synthesize=async(body,signal)=>{
   if(calls>=maxSegments)throw new jobs.OmniServiceWaitError('Evaluation request budget reached; rerun this same output folder to resume.','evaluation-budget');
   calls++;
   const start=performance.now(),row={index:body.index,attempt:body.attempt,referenceHash:body.reference?.hash??null,text:body.text,settings:body.settings,startedAt:new Date().toISOString()};
   try{
    const payload={...body,reference:await jobs.referencePayload(body.reference)};
    const response=await gateway.handleOmniLab(new Request('https://evaluation.local/api/omnivoice-lab',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(payload),signal}),serviceEnv);
    if(!response.ok)throw jobs.omniResponseError(await response.json().catch(()=>null),response.status);
    const audio=await response.blob(),bytes=await audio.arrayBuffer();row.file=`segment-${String(body.index).padStart(3,'0')}-attempt-${body.attempt}.wav`;await writeFile(join(folder,row.file),new Uint8Array(bytes));
    row.seconds=contract.audioSummary(contract.decodeWav(bytes).samples).seconds;row.sha256=await contract.sha256(bytes);row.provenance=response.headers.get('X-Omni-Provenance');row.status='received';return audio;
   }catch(e){row.status=e instanceof jobs.OmniServiceWaitError?'not-started':'failed';row.code=e.code;row.error=e.message;throw e;}
   finally{row.elapsedSeconds=(performance.now()-start)/1000;record.segments.push(row);await save();console.log(JSON.stringify({...row,text:undefined}));}
  };
  const progress=state=>{record.completedSegments=state.segments.filter(s=>s.status==='complete').length;record.segmentState=state.segments;};
  try{const result=await jobs.runOmniJob(spec,store,synthesize,progress,new AbortController().signal);if(!result.audio)throw new Error('No complete audio');const bytes=await result.audio.arrayBuffer();await writeFile(join(folder,'complete.wav'),new Uint8Array(bytes));record.status='complete';record.audioSeconds=contract.audioSummary(contract.decodeWav(bytes).samples).seconds;record.audioSha256=await contract.sha256(bytes);}
  catch(e){record.status=e instanceof jobs.OmniServiceWaitError?'waiting':'blocked';record.code=e.code;record.error=e.message;}
  record.lastRunElapsedSeconds=(performance.now()-started)/1000;record.elapsedSeconds=(previous?.elapsedSeconds??0)+record.lastRunElapsedSeconds;await save();
  console.log(JSON.stringify({status:record.status,elapsedSeconds:record.elapsedSeconds,completedSegments:record.completedSegments,plannedSegments:plan.length,code:record.code,error:record.error}));
  if(record.status!=='complete')process.exitCode=2;
 }
}finally{await rm(temp,{recursive:true,force:true});}
