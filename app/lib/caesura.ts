import { planOmniText, type OmniBoundary } from "./omnivoice-lab";

export const CAESURA_PATH = "/api/caesura";
export const VOICES = {
  "哈萨克语 · 男": ["nurlan", "yerlan", "daulet"],
  "哈萨克语 · 女": ["aigerim", "dana", "aruzhan", "madina", "zhanar"],
  "多语 · 男": ["timur", "arman"],
  "多语 · 女": ["alina", "sofia"],
  "俄语 · 男": ["ivan", "dmitry"],
  "俄语 · 女": ["anna"],
  "英语 · 男": ["james", "ethan", "daniel", "owen"],
  "英语 · 女": ["emma", "grace", "chloe", "hannah"],
};
export const EMOTIONS = {
  auto: "根据文字自动判断", happy: "开心", sad: "悲伤",
  angry: "生气", surprised: "惊讶", fearful: "害怕",
};
export const DEFAULTS = { voice: "nurlan", level: 0, emotion: "auto", strength: 3, seed: 42 };
export const SEGMENT_LIMIT = 600;

export function speakData(input: unknown) {
  if (!input || typeof input !== "object") return null;
  const { text, voice, emotion, level, strength, seed } = input as typeof DEFAULTS & { text: string };
  if (typeof text !== "string" || !text.trim() || Array.from(text.trim()).length > SEGMENT_LIMIT ||
      !Object.values(VOICES).flat().includes(voice) || typeof emotion !== "string" ||
      !Object.hasOwn(EMOTIONS, emotion) || ![0, 1, 2].includes(level) ||
      ![1, 1.5, 2, 2.5, 3].includes(strength) ||
      !Number.isInteger(seed) || seed < -1 || seed > 2147483647) return null;
  // manifestro/caesura /speak, caesura-tts==1.3.0. Never accept an external clip URL.
  return [text.trim(), voice, null, level, emotion === "auto" ? "auto (by the language)" : emotion, strength, seed];
}

export function planCaesura(text: string) {
  const parts: { text: string; boundary: OmniBoundary }[] = [];
  const chunks = planOmniText(text.trim(), { strategy: "semantic", plannerVersion: 2, targetSeconds: 25 });
  for (const chunk of chunks) {
    let rest = chunk.text.trim();
    while (rest.length > SEGMENT_LIMIT) {
      const window = rest.slice(0, SEGMENT_LIMIT + 1);
      const pause = Array.from(window.matchAll(/[;:,\u2014]\s/gu)).pop();
      const space = Array.from(window.matchAll(/\s/gu)).pop();
      const cut = pause && pause.index! >= 180 ? pause.index! + 1 : space?.index;
      if (!cut) throw new Error("有单个词超过 600 字符，请检查稿件中的长链接或缺失的空格。");
      parts.push({ text: rest.slice(0, cut).trim(), boundary: "sentence" });
      rest = rest.slice(cut).trim();
    }
    if (rest) parts.push({ text: rest, boundary: chunk.boundary });
  }
  return parts;
}
