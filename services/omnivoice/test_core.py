import base64
import importlib.util
import io
import json
import tempfile
import unittest
import wave
from pathlib import Path
from types import SimpleNamespace

import numpy as np

path=Path(__file__).with_name('core.py')
core=SimpleNamespace()
if path.exists():
    spec=importlib.util.spec_from_file_location('omni_core',path)
    core=importlib.util.module_from_spec(spec)
    spec.loader.exec_module(core)

def reference():
    buffer=io.BytesIO()
    samples=(np.sin(np.arange(24000*4)*2*np.pi*150/24000)*6000).astype('<i2')
    with wave.open(buffer,'wb') as f:
        f.setnchannels(1);f.setsampwidth(2);f.setframerate(24000);f.writeframes(samples.tobytes())
    return dict(audioBase64=base64.b64encode(buffer.getvalue()).decode(),text='Менің анық айтылған сөздерім.',authorized=True,source='synthetic')

class Prompt:
    def save(self,path):Path(path).write_bytes(b'unit-test-prompt')

class Model:
    sampling_rate=24000
    def __init__(self):self.prompts=0;self.calls=[]
    def create_voice_clone_prompt(self,**kwargs):self.prompts+=1;return Prompt()
    def generate(self,**kwargs):
        self.calls.append(kwargs)
        return [(.2*np.sin(np.arange(24000*2)*2*np.pi*150/24000)).astype('float32')]

class CoreTests(unittest.TestCase):
    def required(self,name):
        self.assertTrue(callable(getattr(core,name,None)),f'{name} is not implemented')
    def body(self):
        return dict(text='Бұл — дыбыс сынағы.',model='kazakh',mode='clone',voice=dict(gender='male',age='middle-aged',pitch='low pitch',pace='moderate',timbre='dark',quality='clear'),settings=dict(steps=32,guidance=2,denoise=True,speed=1,seed=None),reference=reference(),usage='noncommercial-research',jobId='a'*64,index=0,attempt=1)
    def test_only_the_documented_six_slots_are_permitted(self):
        self.required('voice_instruct')
        self.assertEqual(core.voice_instruct(self.body()['voice'],'kazakh'),'male, middle-aged, low pitch, moderate, dark, clear')
        with self.assertRaises(ValueError):core.voice_instruct({**self.body()['voice'],'timbre':'cinematic'},'kazakh')
        self.assertEqual(core.voice_instruct(self.body()['voice'],'base'),'male, middle-aged, low pitch')
    def test_same_reference_is_encoded_once_and_cached_output_is_idempotent(self):
        self.required('VoiceEngine')
        model=Model();loads=[]
        with tempfile.TemporaryDirectory() as folder:
            engine=core.VoiceEngine(Path(folder),lambda key:(loads.append(key) or model),noncommercial=True)
            first=engine.synthesize(self.body());again=engine.synthesize(self.body())
            later={**self.body(),'text':'Келесі хабар осында берілді.','index':1}
            third=engine.synthesize(later)
            self.assertEqual(first.audio,again.audio)
            self.assertTrue(again.metrics['cacheHit'])
            self.assertEqual(len(loads),1)
            self.assertEqual(model.prompts,1)
            self.assertIs(model.calls[0]['voice_clone_prompt'],model.calls[1]['voice_clone_prompt'])
            self.assertEqual(third.metrics['modelRevision'],'fe745024f72c80d17f7a5d40422b56140d5ef22e')
    def test_licence_and_reference_authorization_fail_before_loading_weights(self):
        self.required('VoiceEngine');loads=[]
        with tempfile.TemporaryDirectory() as folder:
            engine=core.VoiceEngine(Path(folder),lambda key:loads.append(key),noncommercial=False)
            with self.assertRaises(PermissionError):engine.synthesize(self.body())
            self.assertEqual(loads,[])
            engine.noncommercial=True
            bad={**self.body(),'reference':{**reference(),'authorized':False}}
            with self.assertRaises(ValueError):engine.synthesize(bad)
            self.assertEqual(loads,[])
    def test_unseeded_local_retry_infers_once_then_is_idempotent(self):
        model=Model()
        with tempfile.TemporaryDirectory() as folder:
            engine=core.VoiceEngine(Path(folder),lambda _:model,noncommercial=True)
            body=self.body()
            self.assertFalse(engine.synthesize(body).metrics['cacheHit'])
            retry={**body,'attempt':2}
            self.assertFalse(engine.synthesize(retry).metrics['cacheHit'])
            self.assertTrue(engine.synthesize(retry).metrics['cacheHit'])
            self.assertEqual(len(model.calls),2)
            self.assertEqual(model.prompts,1)
    def test_parallel_generation_cannot_load_a_second_model_on_the_gpu(self):
        self.required('VoiceEngine')
        with tempfile.TemporaryDirectory() as folder:
            engine=core.VoiceEngine(Path(folder),lambda _:Model(),noncommercial=True)
            engine.lock.acquire()
            try:
                with self.assertRaises(core.BusyError):engine.synthesize(self.body())
            finally:engine.lock.release()
    def test_retry_bound_and_seed_derivation_are_reproducible(self):
        self.required('effective_seed')
        self.assertEqual(core.effective_seed(7,0,1),7)
        self.assertEqual(core.effective_seed(7,1,1),1016)
        self.assertEqual(core.effective_seed(7,1,2),1001019)
        with self.assertRaises(ValueError):core.effective_seed(7,0,3)
    def test_whitelist_extension_is_scoped_to_the_kazakh_call(self):
        self.required('kazakh_whitelist')
        module=SimpleNamespace(_INSTRUCT_ALL_VALID={'male'},_INSTRUCT_VALID_EN=frozenset({'male'}))
        with core.kazakh_whitelist(module):
            self.assertIn('dark',module._INSTRUCT_ALL_VALID)
            self.assertIn('clear',module._INSTRUCT_VALID_EN)
        self.assertEqual(module._INSTRUCT_ALL_VALID,{'male'})
        self.assertEqual(module._INSTRUCT_VALID_EN,frozenset({'male'}))

if __name__=='__main__':unittest.main()
