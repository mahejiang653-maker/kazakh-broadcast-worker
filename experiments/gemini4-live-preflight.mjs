// Node 20+. Read-only model discovery; never prints the API key.
const key = process.env.GEMINI_API_KEY?.trim();
if (!key) { console.error("GEMINI_API_KEY missing"); process.exit(2); }
const models = [];
let pageToken;
try {
  do {
    const url = new URL("https://generativelanguage.googleapis.com/v1beta/models");
    url.searchParams.set("pageSize", "100");
    if (pageToken) url.searchParams.set("pageToken", pageToken);
    const res = await fetch(url, {headers: {"x-goog-api-key": key}, signal: AbortSignal.timeout(15000)});
    if (!res.ok) { console.error(JSON.stringify({status: res.status, verified: false})); process.exit(1); }
    const body = await res.json();
    models.push(...(body.models ?? []));
    pageToken = body.nextPageToken;
  } while (pageToken);
  const matches = models.filter(m => /gemini-4.*live/i.test(m.name ?? "")).map(m => ({name:m.name, supportedGenerationMethods:m.supportedGenerationMethods}));
  console.log(JSON.stringify({matches, discoveryOnly:true, audioAccessVerified:false}, null, 2));
  if (!matches.length) process.exitCode = 3;
} catch { console.error("Model discovery failed"); process.exitCode = 1; }
