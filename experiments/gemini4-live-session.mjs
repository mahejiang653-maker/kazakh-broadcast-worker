import {setup,turn,wav} from "./gemini4-live-protocol.mjs";
// Inject a connected WebSocket; caller owns authentication and endpoint.
export async function collectLive(socket, texts, voice, timeoutMs=180000) {
  if (!Array.isArray(texts)||!texts.length||texts.length>20||texts.reduce((n,t)=>n+t.length,0)>5000) throw new Error("Invalid script");
  const initial=setup(voice), turns=texts.map(turn);
  return new Promise((resolve,reject)=>{
    let index=-1, done=false, bytes=0, chunks=[], transcripts=[], transcript="";
    const timer=setTimeout(()=>finish(new Error("Live timeout")),timeoutMs);
    function finish(error) {
      if(done)return; done=true;clearTimeout(timer);
      for(const [name,fn] of Object.entries(listeners))socket.removeEventListener(name,fn);
      try{socket.close()}catch{}
      if(error)return reject(error);
      try{const pcm=new Uint8Array(bytes);let offset=0;for(const c of chunks){pcm.set(c,offset);offset+=c.length}resolve({audio:wav(pcm),transcripts})}catch(e){reject(e)}
    }
    function sendNext(){index++;if(index===turns.length)return finish();socket.send(JSON.stringify(turns[index]));}
    async function receive(event){
      if(done)return;
      try{
        const raw=typeof event.data==="string"?event.data:new TextDecoder().decode(event.data instanceof Blob?await event.data.arrayBuffer():event.data);
        if(done)return;
        const m=JSON.parse(raw);
        if(m.error||m.goAway)throw new Error("Live upstream error or session expiry");
        if(m.setupComplete){if(index!==-1)throw new Error("Duplicate setup");sendNext();return}
        const s=m.serverContent;if(!s)return;
        if(index<0||s.interrupted)throw new Error("Unexpected or interrupted turn");
        for(const p of s.modelTurn?.parts??[]){
          const a=p.inlineData;if(!a?.data)continue;
          if(!/^audio\/pcm(?:;|$)/i.test(a.mimeType??"")||(/rate=/.test(a.mimeType)&&!/rate=24000(?:;|$)/.test(a.mimeType)))throw new Error("Unexpected audio format");
          const c=Uint8Array.from(atob(a.data),x=>x.charCodeAt(0));bytes+=c.length;
          if(bytes>32*1024*1024)throw new Error("Audio limit");chunks.push(c);
        }
        transcript+=s.outputTranscription?.text??"";
        if(s.turnComplete){transcripts.push(transcript);transcript="";sendNext()}
      }catch(e){finish(e)}
    }
    let queue=Promise.resolve();
    const listeners={message:e=>{queue=queue.then(()=>receive(e)).catch(finish)},error:()=>finish(new Error("WebSocket error")),close:()=>finish(new Error("Premature close"))};
    for(const [name,fn] of Object.entries(listeners))socket.addEventListener(name,fn);
    try{socket.send(JSON.stringify(initial))}catch(e){finish(e)}
  });
}
