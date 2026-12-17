// Agent Core: LLM Client
// 镜像 src/postpilot/llm.ts，供 Agent 调用

export const SYSTEM_PROMPT = `你是资深多平台内容运营。把用户的母稿改写成各平台的原生版本：
- 严格遵守每个平台的 titleMax/bodyMax（按字符计，bodyMax 已含标签长度）、tagMax；tone 是平台调性，lang 是输出语言（en 平台须用英文重写）。
- titleNoPunctuation 为 true 的平台（如微信视频号 VIDEO_WEIXINCHANNEL 短标题 6-16 字）严禁使用任何标点或特殊符号（含 %、.、！、？、：、引号、书名号等），仅限中文、英文字母、数字与单个空格；小数与百分比请改写为纯文字（如"0点32""百分之90"）。
- 保留事实与核心观点，不编造数据、价格、承诺；不使用"最好/第一/绝对"等极限词和导流话术。
- 标签只放在 tags 数组里，不带 # 号，选该平台真实会被搜索的词；content 正文里不要再写 #标签（发布时会自动追加）。
- tdk 为 true 的平台另给 description（≤120 字，可作摘要/SEO 描述）与 keywords（3-8 个）。
只输出 JSON：{"variants":{"<key>":{"title":"","content":"","tags":[],"description":"","keywords":[]}}}`;

export function buildChatBody(
  model: string,
  { master, kind, platforms }: { master: any; kind: string; platforms: any[] },
) {
  return {
    model,
    temperature: 0.6,
    response_format: { type: "json_object" },
    messages: [
      { role: "system", content: SYSTEM_PROMPT },
      { role: "user", content: JSON.stringify({ master, kind, platforms }) },
    ],
  };
}

export function parseVariants(text: string, keys: string[]): Record<string, any> {
  try {
    const parsed = JSON.parse(text);
    const variants = parsed.variants || {};
    const result: Record<string, any> = {};
    for (const key of keys) {
      if (variants[key]) result[key] = variants[key];
    }
    return result;
  } catch {
    return {};
  }
}

export async function callLLM(
  baseUrl: string,
  apiKey: string,
  model: string,
  body: { master: any; kind: string; platforms: any[] },
): Promise<Record<string, any>> {
  const url = `${baseUrl.replace(/\/$/, "")}/chat/completions`;
  const res = await fetch(url, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      ...(apiKey && { authorization: `Bearer ${apiKey}` }),
    },
    body: JSON.stringify(buildChatBody(model, body)),
    signal: AbortSignal.timeout(45_000),
  });
  if (!res.ok) throw new Error(`LLM ${res.status}`);
  const text = (await res.json()).choices?.[0]?.message?.content ?? "";
  return parseVariants(
    text,
    body.platforms.map((p: any) => p.key),
  );
}
