"""Pinned, single-GPU OmniVoice adapter. No weights load during module import.

Shared UI demos are deliberately not treated as an attested/pinned deployment.
This adapter loads only reviewed inference files and reuses one active model.
"""
import base64
import contextlib
import gc
import hashlib
import io
import json
import os
import random
import sys
import threading
import time
import wave
from collections import OrderedDict
from pathlib import Path

import numpy as np

LOCK=json.loads((Path(__file__).resolve().parents[2]/'config/omnivoice-kazakh.json').read_text())
SLOTS=('gender','age','pitch','pace','timbre','quality')
EXTRA_TAGS={'very slow','slow','moderate','fast','very fast','dark','bright','slightly-breathy','clear','breathy'}

class BusyError(RuntimeError):pass
class ModelAccessError(RuntimeError):pass

def voice_instruct(voice,model):
    if not isinstance(voice,dict) or set(voice)!=set(SLOTS):raise ValueError('Exactly six voice slots are required.')
    for key in SLOTS:
        if voice[key] not in LOCK['slots'][key]:raise ValueError(f'Unsupported {key} tag.')
    keys=SLOTS if model=='kazakh' else SLOTS[:3]
    return ', '.join(voice[k] for k in keys)

def effective_seed(seed,index,attempt):
    if type(index) is not int or not 0<=index<128:raise ValueError('Invalid segment index.')
    if type(attempt) is not int or attempt not in (1,2):raise ValueError('A segment has at most two attempts.')
    if seed is None:return None
    if type(seed) is not int or not 0<=seed<=2147483647:raise ValueError('Invalid seed.')
    return (seed+index*1009+(attempt-1)*1000003)%2147483648

@contextlib.contextmanager
def kazakh_whitelist(module):
    valid,english=module._INSTRUCT_ALL_VALID,module._INSTRUCT_VALID_EN
    module._INSTRUCT_ALL_VALID=set(valid)|EXTRA_TAGS
    module._INSTRUCT_VALID_EN=frozenset(english)|EXTRA_TAGS
    try:yield
    finally:module._INSTRUCT_ALL_VALID=valid;module._INSTRUCT_VALID_EN=english

def _digest(data):return hashlib.sha256(data).hexdigest()

def _read_reference(reference):
    if not isinstance(reference,dict) or reference.get('authorized') is not True:raise ValueError('Authorized reference audio is required.')
    text=reference.get('text')
    if not isinstance(text,str) or not text.strip() or len(text)>3000:raise ValueError('An accurate reference transcript is required.')
    encoded=reference.get('audioBase64')
    if not isinstance(encoded,str) or len(encoded)>2*1024*1024:raise ValueError('Invalid reference size.')
    raw=base64.b64decode(encoded,validate=True)
    with wave.open(io.BytesIO(raw),'rb') as f:
        if (f.getnchannels(),f.getsampwidth(),f.getframerate())!=(1,2,24000):raise ValueError('Reference must be 24 kHz mono PCM16 WAV.')
        count=f.getnframes();data=f.readframes(count)
    if len(data)!=count*2 or not 3<=count/24000<=30:raise ValueError('Reference must be complete and 3–30 seconds.')
    samples=np.frombuffer(data,dtype='<i2').astype(np.float32)/32768
    if np.mean(samples*samples)<1e-6 or np.mean(np.abs(samples)>.999)>.0025:raise ValueError('Silent or clipped reference.')
    return raw,text,_digest(raw)

def _wav(audio,sr):
    out=io.BytesIO()
    with wave.open(out,'wb') as f:
        f.setnchannels(1);f.setsampwidth(2);f.setframerate(sr)
        f.writeframes(np.round(np.clip(audio,-1,1)*32767).astype('<i2').tobytes())
    return out.getvalue()

@contextlib.contextmanager
def _rng(seed):
    if seed is None:yield;return
    import torch
    python_state=random.getstate();numpy_state=np.random.get_state()
    devices=[torch.cuda.current_device()] if torch.cuda.is_available() else []
    try:
        with torch.random.fork_rng(devices=devices):
            random.seed(seed);np.random.seed(seed);torch.manual_seed(seed)
            if devices:torch.cuda.manual_seed_all(seed)
            yield
    finally:random.setstate(python_state);np.random.set_state(numpy_state)

class InferenceResult:
    def __init__(self,audio,metrics):self.audio=audio;self.metrics=metrics

class VoiceEngine:
    def __init__(self,root,model_factory=None,noncommercial=False):
        self.root=Path(root);self.root.mkdir(parents=True,exist_ok=True)
        self.factory=model_factory or self._load_real
        self.noncommercial=noncommercial;self.lock=threading.Lock()
        self.model=None;self.active=None;self.prompts=OrderedDict();self.runtime={}

    def _load_real(self,key):
        # Passing revision to upstream from_pretrained alone is insufficient:
        # upstream resolves snapshot_download(name) before Transformers sees it.
        # Resolve *both* snapshots ourselves, and pass a local inference bundle.
        import importlib.metadata as metadata
        import torch
        from huggingface_hub import snapshot_download
        from huggingface_hub.errors import RepositoryNotFoundError, RevisionNotFoundError
        from omnivoice import OmniVoice

        direct=json.loads(metadata.distribution('omnivoice').read_text('direct_url.json') or '{}')
        if direct.get('vcs_info',{}).get('commit_id')!=LOCK['upstream']['revision']:
            raise RuntimeError('OmniVoice source revision does not match the reviewed lock.')
        for package,expected in [('transformers','5.3.0'),('torch','2.8.0'),('torchaudio','2.8.0')]:
            if metadata.version(package).split('+')[0]!=expected:raise RuntimeError(f'{package} must use tested lock {expected}.')
        cuda=torch.cuda.is_available()
        if not cuda and os.getenv('OMNIVOICE_ALLOW_CPU_TEST')!='true':raise RuntimeError('No CUDA GPU is available; weights were not loaded.')
        precision=os.getenv('OMNIVOICE_PRECISION','fp16')
        if precision not in ('fp16','bf16','fp32'):raise RuntimeError('Unsupported precision.')
        if precision=='bf16' and (not cuda or not torch.cuda.is_bf16_supported()):raise RuntimeError('This hardware does not support BF16.')
        dtype={'fp16':torch.float16,'bf16':torch.bfloat16,'fp32':torch.float32}[precision] if cuda else torch.float32
        model_config=LOCK['models'][key]
        try:
            source=Path(snapshot_download(model_config['id'],revision=model_config['revision'],allow_patterns=['config.json','model*.safetensors','*.safetensors.index.json','tokenizer*.json','chat_template.jinja','*.model']))
        except (RepositoryNotFoundError,RevisionNotFoundError) as error:
            raise ModelAccessError('无法读取指定模型权重或修订版本。请核对模型访问权限与固定 revision。') from error
        tokenizer=Path(snapshot_download(LOCK['tokenizer']['repo'],revision=LOCK['tokenizer']['revision'],allow_patterns=['*.json','*.safetensors','*.safetensors.index.json','*.model']))
        bundle=self.root/'bundles'/model_config['revision'];bundle.mkdir(parents=True,exist_ok=True)
        for item in source.iterdir():
            target=bundle/item.name
            if item.is_file() and not target.exists():target.symlink_to(item.resolve())
        target=bundle/'audio_tokenizer'
        if not target.exists():target.symlink_to(tokenizer.resolve(),target_is_directory=True)
        self.runtime={'device':torch.cuda.get_device_name(0) if cuda else 'cpu','precision':str(dtype),'cuda':torch.version.cuda,'upstreamRevision':LOCK['upstream']['revision'],'tokenizerRevision':LOCK['tokenizer']['revision']}
        return OmniVoice.from_pretrained(str(bundle),device_map='cuda:0' if cuda else 'cpu',dtype=dtype,load_asr=False)

    def synthesize(self,body):
        model_key=body.get('model')
        if model_key not in LOCK['models']:raise ValueError('Unsupported model.')
        if model_key=='kazakh' and (not self.noncommercial or body.get('usage')!='noncommercial-research'):
            raise PermissionError('Kazakh weights require confirmed non-commercial use before loading.')
        text=body.get('text')
        if not isinstance(text,str) or not text.strip() or len(text)>15000 or '\x00' in text:raise ValueError('Invalid text length or characters.')
        instruct=voice_instruct(body.get('voice'),model_key)
        settings=body.get('settings',{})
        if type(settings.get('steps')) is not int or not 8<=settings['steps']<=40:raise ValueError('Invalid step count.')
        if not isinstance(settings.get('guidance'),(int,float)) or not 1<=settings['guidance']<=4:raise ValueError('Invalid guidance.')
        if not isinstance(settings.get('speed'),(int,float)) or not .7<=settings['speed']<=1.2:raise ValueError('Invalid speed.')
        if type(settings.get('denoise')) is not bool:raise ValueError('Invalid denoise.')
        index,attempt=body.get('index',0),body.get('attempt',1)
        seed=effective_seed(settings.get('seed'),index,attempt)
        job_id=body.get('jobId')
        if job_id is not None and (not isinstance(job_id,str) or len(job_id)!=64 or any(c not in '0123456789abcdef' for c in job_id)):
            raise ValueError('Invalid job ID.')
        if body.get('revision') not in (None,LOCK['models'][model_key]['revision']):raise ValueError('Model revision mismatch.')
        mode=body.get('mode')
        if mode not in ('design','clone'):raise ValueError('Invalid voice mode.')
        reference=_read_reference(body.get('reference')) if mode=='clone' else None
        # An explicit retry must draw fresh audio even without a fixed seed.
        # Replaying the same job/segment/attempt after a disconnect is idempotent.
        condition={'model':model_key,'revision':LOCK['models'][model_key]['revision'],'tokenizer':LOCK['tokenizer']['revision'],'upstream':LOCK['upstream']['revision'],'text':text,'instruct':instruct,'settings':settings,'seed':seed,'job':job_id,'index':index,'attempt':attempt,'mode':mode,'reference':(_digest(reference[0]),reference[1]) if reference else None,'precision':os.getenv('OMNIVOICE_PRECISION','fp16')}
        identity=_digest(json.dumps(condition,sort_keys=True,ensure_ascii=False).encode())
        audio_path=self.root/f'output-{identity}.wav';metrics_path=self.root/f'output-{identity}.json'
        if not self.lock.acquire(blocking=False):raise BusyError('GPU is busy; retry this segment later.')
        started=time.perf_counter()
        try:
            if audio_path.exists() and metrics_path.exists():
                metrics=json.loads(metrics_path.read_text());metrics['cacheHit']=True
                return InferenceResult(audio_path.read_bytes(),metrics)
            load_ms=0
            if self.active!=model_key:
                self.model=None;self.active=None;self.prompts.clear();gc.collect()
                torch=sys.modules.get('torch')
                if torch and torch.cuda.is_available():torch.cuda.empty_cache()
                loading=time.perf_counter();self.model=self.factory(model_key);self.active=model_key;load_ms=(time.perf_counter()-loading)*1000
            model=self.model
            kwargs=dict(text=text,language='Kazakh',instruct=instruct,num_step=settings['steps'],guidance_scale=settings['guidance'],denoise=settings['denoise'],speed=settings['speed'],normalize_text=False,preprocess_prompt=True,postprocess_output=True,audio_chunk_duration=15.0,audio_chunk_threshold=30.0)
            if model_key!='kazakh':kwargs['speed']=min(1.2,max(.7,settings['speed']*dict(zip(LOCK['slots']['pace'],[.75,.9,1,1.1,1.2]))[body['voice']['pace']]))
            if reference:
                raw,ref_text,ref_hash=reference
                prompt_key=_digest((LOCK['models'][model_key]['revision']+LOCK['tokenizer']['revision']+LOCK['upstream']['revision']+ref_hash+ref_text).encode())
                prompt_path=self.root/f'prompt-{prompt_key}.pt'
                if prompt_key in self.prompts:prompt=self.prompts.pop(prompt_key)
                elif prompt_path.exists():
                    from omnivoice import VoiceClonePrompt
                    prompt=VoiceClonePrompt.load(str(prompt_path))
                else:
                    ref_path=self.root/f'reference-{ref_hash}.wav'
                    if not ref_path.exists():ref_path.write_bytes(raw)
                    prompt=model.create_voice_clone_prompt(ref_audio=str(ref_path),ref_text=ref_text)
                    prompt.save(str(prompt_path))
                self.prompts[prompt_key]=prompt
                while len(self.prompts)>4:self.prompts.popitem(last=False)
                kwargs['voice_clone_prompt']=prompt
            torch=sys.modules.get('torch')
            if torch and torch.cuda.is_available():torch.cuda.reset_peak_memory_stats()
            module=sys.modules.get('omnivoice.models.omnivoice')
            scope=kazakh_whitelist(module) if model_key=='kazakh' and module else contextlib.nullcontext()
            with scope,_rng(seed):generated=model.generate(**kwargs)
            samples=np.asarray(generated[0],dtype=np.float32).reshape(-1)
            if not samples.size or not np.all(np.isfinite(samples)):raise RuntimeError('Non-finite or empty generated audio.')
            if int(model.sampling_rate)!=24000:raise RuntimeError('Unexpected tokenizer sample rate.')
            seconds=len(samples)/24000;clipped=float(np.mean(np.abs(samples)>.999))
            if seconds<.3 or clipped>.0025 or float(np.mean(samples*samples))<1e-7:raise RuntimeError('Generated segment failed silence/clipping checks.')
            audio=_wav(samples,24000)
            metrics={'model':LOCK['models'][model_key]['id'],'modelRevision':LOCK['models'][model_key]['revision'],'instruct':instruct,'seed':seed,'seconds':seconds,'elapsedSeconds':time.perf_counter()-started,'modelLoadMs':load_ms,'peak':float(np.max(np.abs(samples))),'rms':float(np.sqrt(np.mean(samples*samples))),'clippedFraction':clipped,'cacheHit':False,'completenessVerified':False,'peakVramBytes':int(torch.cuda.max_memory_allocated()) if torch and torch.cuda.is_available() else None,**self.runtime}
            audio_path.write_bytes(audio);metrics_path.write_text(json.dumps(metrics,ensure_ascii=False,indent=2))
            return InferenceResult(audio,metrics)
        finally:self.lock.release()
