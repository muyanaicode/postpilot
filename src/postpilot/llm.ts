// 云端网关（server/postpilot-ai.mjs）与扩展内 BYOK 共用的提示词与结果清洗——唯一事实源。
// 只用可擦除的类型语法：网关在 Node 24 上直接 import 本文件（剥离类型运行）。

export const SYSTEM_PROMPT = `你是资深多平台内容运营。把用户的母稿改写成各平台的原生版本：
- 严格遵守每个平台的 titleMax/bodyMax（按字符计，bodyMax 已含标签长度）、tagMax；tone 是平台调性。targetLanguage（或 profile.lang）指定输出语言，必须服从用户为该渠道确认的选择，不能仅因平台在海外就改成英文。
- titleNoPunctuation 为 true 的平台（如微信视频号 VIDEO_WEIXINCHANNEL 短标题 6-16 字）严禁使用任何标点或特殊符号（含 %、.、！、？、：、引号、书名号等），仅限中文、英文字母、数字与单个空格；小数与百分比请改写为纯文字（如"0点32""百分之90"）。
- 语言为 source 时，保留原稿所用的语言及双语结构，不自动翻译；其他语言代码按指定语言改写。语言与渠道风格是两个不同要求。
- 保留事实与核心观点，不编造数据、价格、承诺；不使用"最好/第一/绝对"等极限词和导流话术。
- 标签只放在 tags 数组里，不带 # 号，选该平台真实会被搜索的词；content 正文里不要再写 #标签（发布时会自动追加）。
- tdk 为 true 的平台另给 description（≤120 字，可作摘要/SEO 描述）与 keywords（3-8 个）。
只输出 JSON：{"variants":{"<key>":{"title":"","content":"","tags":[],"description":"","keywords":[]}}}`;

export function buildChatBody(
  model: string,
  { master, kind, platforms }: { master: unknown; kind: string; platforms: unknown[] },
) {
  return {
    model,
    temperature: 0.6,
    response_format: { type: "json_object" },
    messages: [
      { role: "system", content: SYSTEM_PROMPT },
      { role: "user", content: JSON.stringify({ kind, master, platforms }) },
    ],
  };
}

// 只放行请求过的平台与已知字段；长度等硬约束由扩展端 ruleAdapt 再兜底
export function parseVariants(text: unknown, keys: string[]) {
  const { variants } = JSON.parse(
    String(text)
      .replace(/^```(json)?|```$/g, "")
      .trim(),
  );
  const allow = new Set(keys);
  const str = (v: unknown) => (typeof v === "string" ? v : undefined);
  const arr = (v: unknown) => (Array.isArray(v) ? v.filter((x: unknown) => typeof x === "string") : undefined);
  return Object.fromEntries(
    Object.entries(variants ?? {})
      .filter(([k]) => allow.has(k))
      .map(([k, v]: [string, any]) => [
        k,
        {
          title: str(v?.title),
          content: str(v?.content),
          tags: arr(v?.tags),
          description: str(v?.description),
          keywords: arr(v?.keywords),
        },
      ]),
  );
}
