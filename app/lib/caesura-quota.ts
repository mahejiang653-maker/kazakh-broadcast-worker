export type Quota = { base: number; current: number; resetsAt: string | null };

export async function readQuota(token: string, signal: AbortSignal): Promise<Quota> {
  if (!/^hf_[a-zA-Z0-9]{16,128}$/.test(token)) throw new Error("请粘贴以 hf_ 开头的完整 Hugging Face Token。");
  const response = await fetch("https://huggingface.co/api/spaces/zero-gpu/quota", {
    signal: AbortSignal.any([signal, AbortSignal.timeout(15000)]),
    headers: { Authorization: "Bearer " + token },
    credentials: "omit", redirect: "error", cache: "no-store", referrerPolicy: "no-referrer",
  });
  if (response.status === 401) throw new Error("Token 无效或已过期，请检查后重新连接。");
  if (response.status === 403) throw new Error("无法读取额度。请使用 Read Token，或为细粒度 Token 开启读取账单用量权限。");
  if (!response.ok) throw new Error("暂时无法查询个人额度，请稍后重试。");
  const { base, current, resetsAt } = await response.json().catch(() => ({})) || {};
  if (!Number.isFinite(base) || !Number.isFinite(current) || base < 0) throw new Error("无法确认剩余额度，请稍后重试。");
  return { base, current: Math.max(0, current), resetsAt: typeof resetsAt === "string" && Number.isFinite(Date.parse(resetsAt)) ? resetsAt : null };
}
