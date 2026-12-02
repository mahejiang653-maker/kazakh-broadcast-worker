/** Real inference only through existing shared GPU services or a configured adapter.
 * No GPU rental or paid provider. A failed/limited case remains a failed case.
 */
import {readFile,writeFile,mkdir,mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import {parseArgs} from 'node:util';
import {build} from 'rolldown';
import {createEvaluationStorage} from './omnivoice-eval-store.mjs';
const {values}=parseArgs({options:{run:{type:'boolean',default:false},model:{type:'string',default:'kazakh'},mode:{type:'string',default:'design'},strategy:{type:'string',default:'semantic'},seconds:{type:'string',default:'30'},preset:{type:'string',default:'A'},text:{type:'string',default:'tests/fixtures/omnivoice-kazakh-4900.txt'},out:{type:'string',default:'outputs/omnivoice-eval'},reference:{type:'string'},transcript:{type:'string'},'reference-kind':{type:'string'},'noncommercial-research':{type:'boolean',default:false},'max-segments':{type:'string',default:'40'}}});
if(!['legacy','base','kazakh'].includes(values.model)||!['design','clone'].includes(values.mode)||!['semantic','whole'].includes(values.strategy))throw new Error('Invalid evaluation case.');
if(values.model==='kazakh'&&!values['noncommercial-research'])throw new Error('Kazakh case requires explicit --noncommercial-research; this does not grant gated weight access.');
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
 const spec={text,model:values.model,transport:'shared',mode:values.mode,voice:preset.voice,strategy:values.strategy,targetSeconds:Number(values.seconds),settings:{steps:32,guidance:2,denoise:true,speed:1,seed:null},reference,anchorDesign:true};
 const plan=contract.planOmniText(text,{strategy:spec.strategy,targetSeconds:spec.targetSeconds});
 const fingerprint=await contract.jobFingerprint(spec);
 let previous=null;try{previous=JSON.parse(await readFile(join(folder,'case.json'),'utf8'));}catch(e){if(e.code!=='ENOENT')throw e;}
 if(previous&&previous.fingerprint!==fingerprint)throw new Error('This output folder belongs to another condition or a pre-checkpoint evaluation; choose a new --out folder.');
 const record={version:contract.OMNI_LOCK.version,fingerprint,model:contract.OMNI_LOCK.models[spec.model],textCharacters:text.length,source:values.text,mode:spec.mode,strategy:spec.strategy,targetSeconds:spec.targetSeconds,preset:values.preset,instruct:contract.buildInstruct(spec.voice),settings:spec.settings,referenceHash:reference?.hash??null,sourceReferenceKind:reference?.source??null,plan,segments:previous?.segments??[],gpuPeakBytes:null,ageMeasured:null,speakerEmbeddingCosine:null,wordErrorRate:null,status:values.run?'running':'plan-only',runCount:(previous?.runCount??0)+(values.run?1:0)};
 await writeFile(join(folder,'case.json'),JSON.stringify(record,null,2));
 if(!values.run){console.log(JSON.stringify({status:'plan-only',characters:text.length,chunks:plan.length}));}
 else{
  const store=createEvaluationStorage(join(folder,'.job-cache'));
  let calls=0;const started=performance.now();
  const synthesize=async(body,signal)=>{
   if(++calls>Number(values['max-segments']))throw new Error('Evaluation request budget reached.');
   const start=performance.now(),row={index:body.index,attempt:body.attempt,referenceHash:body.reference?.hash??null,text:body.text,settings:body.settings,startedAt:new Date().toISOString()};
   try{
    const payload={...body,reference:await jobs.referencePayload(body.reference)};
    const response=await gateway.handleOmniLab(new Request('https://evaluation.local/api/omnivoice-lab',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(payload),signal}),{OMNIVOICE_KAZAKH_LAB_ENABLED:'true'});
    if(!response.ok){const data=await response.json();throw new Error(data.error??`HTTP ${response.status}`);}
    const audio=await response.blob();row.file=`segment-${String(body.index).padStart(3,'0')}.wav`;await writeFile(join(folder,row.file),new Uint8Array(await audio.arrayBuffer()));
    row.seconds=contract.audioSummary(contract.decodeWav(await audio.arrayBuffer()).samples).seconds;row.provenance=response.headers.get('X-Omni-Provenance');row.status='success';return audio;
   }catch(e){row.status='failed';row.error=e.message;throw e;}
   finally{row.elapsedSeconds=(performance.now()-start)/1000;record.segments.push(row);await writeFile(join(folder,'case.json'),JSON.stringify(record,null,2));console.log(JSON.stringify(row));}
  };
  try{const result=await jobs.runOmniJob(spec,store,synthesize,undefined,new AbortController().signal);await writeFile(join(folder,'complete.wav'),new Uint8Array(await result.audio.arrayBuffer()));record.status='complete';record.completedSegments=result.state.segments.filter(s=>s.status==='complete').length;}
  catch(e){record.status='blocked';record.error=e.message;}
  record.lastRunElapsedSeconds=(performance.now()-started)/1000;record.elapsedSeconds=(previous?.elapsedSeconds??0)+record.lastRunElapsedSeconds;await writeFile(join(folder,'case.json'),JSON.stringify(record,null,2));
  console.log(JSON.stringify({status:record.status,elapsedSeconds:record.elapsedSeconds,segments:record.segments.length,error:record.error}));
  if(record.status!=='complete')process.exitCode=2;
 }
}finally{await rm(temp,{recursive:true,force:true});}
