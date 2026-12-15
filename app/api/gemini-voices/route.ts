const NAMED_STUDIO_VOICES = [
  { id: "Achernar", name: "Achernar", gender: "female", description: "Soft · 柔和" },
  { id: "Iapetus", name: "Iapetus", gender: "male", description: "Clear · 清晰，建议先试" },
  { id: "Schedar", name: "Schedar", gender: "male", description: "Even · 平稳，建议先试" },
  { id: "Achird", name: "Achird", gender: "male", description: "Friendly · 亲和，建议先试" },
  { id: "Algenib", name: "Algenib", gender: "male", description: "Gravelly · 沙哑粗粝" },
  { id: "Algieba", name: "Algieba", gender: "male", description: "Smooth · 顺滑" },
  { id: "Alnilam", name: "Alnilam", gender: "male", description: "Firm · 坚定" },
  { id: "Aoede", name: "Aoede", gender: "female", description: "Breezy · 轻盈" },
  { id: "Autonoe", name: "Autonoe", gender: "female", description: "Bright · 明亮" },
  { id: "Callirrhoe", name: "Callirrhoe", gender: "female", description: "Easy-going · 轻松自然" },
  { id: "Charon", name: "Charon", gender: "male", description: "Informative · 资讯播报" },
  { id: "Despina", name: "Despina", gender: "female", description: "Smooth · 顺滑" },
  { id: "Enceladus", name: "Enceladus", gender: "male", description: "Breathy · 气声" },
  { id: "Erinome", name: "Erinome", gender: "female", description: "Clear · 清晰" },
  { id: "Fenrir", name: "Fenrir", gender: "male", description: "Excitable · 激昂" },
  { id: "Gacrux", name: "Gacrux", gender: "female", description: "Mature · 成熟稳重" },
  { id: "Kore", name: "Kore", gender: "female", description: "Firm · 坚定" },
  { id: "Laomedeia", name: "Laomedeia", gender: "female", description: "Upbeat · 明快" },
  { id: "Leda", name: "Leda", gender: "female", description: "Youthful · 青春" },
  { id: "Orus", name: "Orus", gender: "male", description: "Firm · 坚定" },
  { id: "Puck", name: "Puck", gender: "male", description: "Upbeat · 明快" },
  { id: "Pulcherrima", name: "Pulcherrima", gender: "female", description: "Forward · 有力度" },
  { id: "Rasalgethi", name: "Rasalgethi", gender: "male", description: "Informative · 资讯播报" },
  { id: "Sadachbia", name: "Sadachbia", gender: "male", description: "Lively · 活泼" },
  { id: "Sadaltager", name: "Sadaltager", gender: "male", description: "Knowledgeable · 知识型" },
  { id: "Sulafat", name: "Sulafat", gender: "female", description: "Warm · 温暖" },
  { id: "Umbriel", name: "Umbriel", gender: "male", description: "Easy-going · 轻松自然" },
  { id: "Vindemiatrix", name: "Vindemiatrix", gender: "female", description: "Gentle · 温和" },
  { id: "Zephyr", name: "Zephyr", gender: "female", description: "Bright · 明亮" },
  { id: "Zubenelgenubi", name: "Zubenelgenubi", gender: "male", description: "Casual · 日常自然" },
];

export async function POST() {
  return Response.json(
    {
      voices: NAMED_STUDIO_VOICES,
      totalVoices: NAMED_STUDIO_VOICES.length,
      // Keep the old field for clients that have not refreshed yet.
      totalMaleVoices: NAMED_STUDIO_VOICES.filter((item) => item.gender === "male").length,
      catalogAvailable: true,
      warning: "",
    },
    {
      headers: {
        "Cache-Control": "no-store",
        "X-Content-Type-Options": "nosniff",
      },
    },
  );
}
