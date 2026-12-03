import test from "node:test";
import assert from "node:assert/strict";
import {collectLive} from "./gemini4-live-session.mjs";
import {wav} from "./gemini4-live-protocol.mjs";
class Mock extends EventTarget {
 sent=[]; closed=false;
 send(s){this.sent.push(JSON.parse(s))}
 close(){this.closed=true}
 emit(data){this.dispatchEvent(new MessageEvent("message",{data:JSON.stringify(data)}))}
}
const tick=()=>new Promise(r=>setImmediate(r));
test("sequential turns and WAV output",async()=>{
 const s=new Mock(), p=collectLive(s,["Сәлем.","Қайырлы таң."],"Charon",2000);
 assert.equal(s.sent.length,1);
 s.emit({setupComplete:{}});await tick();
 assert.equal(s.sent.length,2);
 const audio={inlineData:{mimeType:"audio/pcm;rate=24000",data:"AAA="}};
 s.emit({serverContent:{modelTurn:{parts:[audio]},outputTranscription:{text:"Сәлем."},turnComplete:true}});await tick();
 assert.equal(s.sent.length,3);
 s.emit({serverContent:{modelTurn:{parts:[audio]},outputTranscription:{text:"Қайырлы таң."},turnComplete:true}});
 const r=await p;assert.equal(r.audio.length,48);assert.deepEqual(r.transcripts,["Сәлем.","Қайырлы таң."]);assert.ok(s.closed);
});
test("interrupted turn rejects",async()=>{
 const s=new Mock(),p=collectLive(s,["Сәлем."],"Charon",2000);
 const rejection=assert.rejects(p,/interrupted/);
 s.emit({setupComplete:{}});s.emit({serverContent:{interrupted:true}});await rejection;
 assert.ok(s.closed);
});
test("WAV header and invalid PCM",()=>{
 const a=wav(new Uint8Array([0,0]));assert.equal(new DataView(a.buffer).getUint32(24,true),24000);
 assert.throws(()=>wav(new Uint8Array(1)));
});
