// 识别模型拒答/安全过滤/异常兜底文本：这类内容不应写入日记或记忆
const REFUSAL_PATTERNS: RegExp[] = [
  /against my (?:\[?guidelines?\]?|policy|policies|rules)/i,
  /\bI can help with many kinds? of requests\b/i,
  /\bI (?:can't|cannot|am unable to|won't) (?:help|assist|comply|fulfill|create|write|generate|provide)\b/i,
  /\bI'm sorry,? but I (?:can't|cannot|am unable)/i,
  /\b(?:violates?|violating|goes? against) (?:my |the |our )?(?:\[?guidelines?\]?|policy|policies|safety|rules)\b/i,
  /\b(?:content policy|safety guidelines|usage polic(?:y|ies))\b/i,
  /\b(?:I|we) (?:must|have to) (?:decline|refuse)\b/i,
  /policy-guidelines/i,
  /作为(?:一个)?\s*(?:AI|人工智能)/i,
  /(?:抱歉|对不起)[，,。\s]*(?:我)?(?:无法|不能)(?:协助|帮助|提供|满足|生成|完成|回答|处理)/,
  /(?:你|您)的(?:请求|内容).{0,12}(?:违反|不符合|违背)/,
  /(?:违反|不符合|违背)(?:了)?(?:我的|平台的|相关的)?(?:安全|内容)?(?:准则|政策|规定|规范|指引)/,
];

export function looksLikeLLMRefusal(text: string): boolean {
  const value = text.trim();
  if (!value) return true;
  return REFUSAL_PATTERNS.some(pattern => pattern.test(value));
}
