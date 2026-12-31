import { speakData } from "../app/lib/caesura";
import { bounded, fail, synthesizeCaesura } from "../app/lib/caesura-transport";

export async function handleCaesura(request: Request) {
  if (request.method !== "POST") return fail("请使用 POST。", 405);
  const origin = request.headers.get("Origin");
  if (origin && origin !== new URL(request.url).origin) return fail("请求来源不匹配。", 403);
  if (request.headers.get("Content-Type")?.split(";")[0] !== "application/json") return fail("需要 JSON。", 415);
  const decoder = new TextDecoder();
  let data;
  try {
    data = speakData(JSON.parse(decoder.decode(await bounded(request, 8192))));
  } catch { return fail("请求无效或过大。", 400); }
  if (!data) return fail("请检查音色和参数，每段限 600 字符。", 400);

  return synthesizeCaesura(data, request.signal);
}
