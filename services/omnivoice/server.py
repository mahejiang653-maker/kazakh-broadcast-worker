"""Run one process: uvicorn services.omnivoice.server:app --workers 1.

GPU access remains server-side. No model is loaded without an authenticated,
validated request; the Kazakh checkpoint also requires operator NC confirmation.
"""
import asyncio
import hmac
import json
import logging
import os
from pathlib import Path

from fastapi import FastAPI,Request
from fastapi.responses import JSONResponse,Response
from .core import BusyError,LOCK,ModelAccessError,VoiceEngine

app=FastAPI(title='Qazaq OmniVoice inference',docs_url=None,redoc_url=None)
engine=VoiceEngine(Path(os.getenv('OMNIVOICE_STATE_DIR','/tmp/omnivoice-state')),noncommercial=os.getenv('OMNIVOICE_NONCOMMERCIAL_CONFIRMED')=='true')

@app.get('/health')
def health():
    return {'version':LOCK['version'],'activeModel':engine.active,'modelRevisions':{key:model['revision'] for key,model in LOCK['models'].items()},'runtime':engine.runtime,'noncommercialConfirmed':engine.noncommercial,'authorizationConfigured':bool(os.getenv('OMNIVOICE_SERVICE_TOKEN')),'singleGpuConcurrency':1}

@app.post('/v1/synthesize')
async def synthesize(request:Request):
    expected=os.getenv('OMNIVOICE_SERVICE_TOKEN','')
    if not expected:return JSONResponse({'error':'Inference service token is not configured.'},status_code=503)
    if not hmac.compare_digest(request.headers.get('authorization',''),f'Bearer {expected}'):
        return JSONResponse({'error':'Unauthorized.'},status_code=401)
    try:
        parts=[];size=0
        async for part in request.stream():
            size+=len(part)
            if size>3*1024*1024:return JSONResponse({'error':'Request too large.'},status_code=413)
            parts.append(part)
        body=json.loads(b''.join(parts))
        if not isinstance(body,dict):raise ValueError('Invalid JSON object.')
        result=await asyncio.to_thread(engine.synthesize,body)
        return Response(result.audio,media_type='audio/wav',headers={'Cache-Control':'no-store','X-Omni-Revision':result.metrics['modelRevision'],'X-Omni-Elapsed':str(round(result.metrics['elapsedSeconds'],3)),'X-Omni-Cache':str(result.metrics['cacheHit']).lower()})
    except BusyError:
        return JSONResponse({'error':'GPU 正在处理其他段落，请稍后继续。','code':'gpu-busy'},status_code=429,headers={'Retry-After':'5'})
    except ModelAccessError as error:
        return JSONResponse({'error':str(error),'code':'model-access-unavailable'},status_code=503)
    except PermissionError as error:return JSONResponse({'error':str(error)},status_code=403)
    except (ValueError,KeyError,TypeError) as error:return JSONResponse({'error':str(error)[:250]},status_code=400)
    except Exception as error:
        logging.error('OmniVoice inference failed: %s',type(error).__name__)
        return JSONResponse({'error':'推理未完成；请检查 CUDA、固定依赖、模型访问授权和服务端日志。'},status_code=503)
