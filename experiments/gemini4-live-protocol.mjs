// Experimental protocol helpers; no network requests or secrets.
export const MODEL = "models/gemini-4-live";
export function setup(voice) {
  if (typeof voice !== "string" || !/^[A-Za-z0-9_.:-]{1,180}$/.test(voice)) throw new Error("Invalid voice");
  return {setup:{model:MODEL,generationConfig:{responseModalities:["AUDIO"],speechConfig:{voiceConfig:{prebuiltVoiceConfig:{voiceName:voice}}}},systemInstruction:{parts:[{text:"Read the supplied Kazakh Cyrillic text verbatim as a steady male news anchor. Do not translate, summarize, add commentary, or omit words."}]},outputAudioTranscription:{}}};
}
export function turn(text) {
  if (typeof text !== "string" || !text.trim() || text.length > 5000) throw new Error("Invalid text length");
  return {clientContent:{turns:[{role:"user",parts:[{text}]}],turnComplete:true}};
}
export function wav(pcm) {
  if (!(pcm instanceof Uint8Array) || !pcm.length || pcm.length % 2 || pcm.length > 32*1024*1024) throw new Error("Invalid PCM");
  const out=new Uint8Array(44+pcm.length), v=new DataView(out.buffer);
  const tag=(offset,s)=>out.set(new TextEncoder().encode(s),offset);
  tag(0,"RIFF");v.setUint32(4,36+pcm.length,true);tag(8,"WAVE");tag(12,"fmt ");
  v.setUint32(16,16,true);v.setUint16(20,1,true);v.setUint16(22,1,true);
  v.setUint32(24,24000,true);v.setUint32(28,48000,true);v.setUint16(32,2,true);v.setUint16(34,16,true);
  tag(36,"data");v.setUint32(40,pcm.length,true);out.set(pcm,44);return out;
}
