export const MIN_AGENT_CONCURRENCY = 1;
export const MAX_AGENT_CONCURRENCY = 15;

const CN_NUM_MAP: Record<string, number> = {
  "单": 1,
  "一": 1,
  "双": 2,
  "两": 2,
  "二": 2,
  "三": 3,
  "四": 4,
  "五": 5,
  "六": 6,
  "七": 7,
  "八": 8,
  "九": 9,
  "十": 10,
  "十一": 11,
  "十二": 12,
  "十三": 13,
  "十四": 14,
  "十五": 15,
};

// Order longest Chinese tokens first so "十一".."十五" match before "十" / "五".
const CN_BEFORE_RE =
  /(十五|十四|十三|十二|十一|十|九|八|七|六|五|四|三|二|两|双|一|单)\s*(?:个|条|路)?\s*(?:线程|并发|并行)(?:模式|执行|跑)?/gi;

const ARABIC_BEFORE_RE =
  /(?<![0-9.])(\d{1,3})\s*(?:个|条|路)?\s*(?:线程|并发|并行)(?:模式|执行|跑)?/gi;

const THREADS_EN_BEFORE_RE =
  /(?<![0-9.])(\d{1,3})\s*[-]?\s*threads?\b/gi;

const KEYWORD_BEFORE_RE =
  /(?:线程数?|并发数?|并行数?|concurrency|threads?)\s*(?:设为|设置为|改为|改成|调整为|调成|调到|切换到|切到|为|是|=|:|：|\s)\s*(\d{1,3})(?![0-9])/gi;

const NEGATION_PREFIX_RE =
  /(?:不要|不用|别|勿|非|不是|取消|关闭|disable|avoid|without|don'?t|do\s+not|not|no)\s*(?:用|使用|开启|开|走|跑|设|设为|设置|切换|切到|use|with)?\s*$/i;

function clampConcurrency(value: number): number | null {
  if (!Number.isFinite(value) || value <= 0) return null;
  return Math.min(MAX_AGENT_CONCURRENCY, Math.max(MIN_AGENT_CONCURRENCY, Math.round(value)));
}

function isNegated(text: string, matchStart: number): boolean {
  const lookback = text.slice(Math.max(0, matchStart - 20), matchStart);
  return NEGATION_PREFIX_RE.test(lookback);
}

/**
 * Extracts an explicit thread/concurrency count requested in an AI Assistant chat prompt.
 * Returns null if no non-negated explicit count is found; clamps valid positive values to 1..15.
 * When multiple non-negated mentions exist, returns the last one by character offset.
 */
export function parseRequestedConcurrencyFromPrompt(prompt: string): number | null {
  const text = String(prompt ?? "").trim();
  if (!text) return null;

  const hits: Array<{ index: number; value: number }> = [];

  const collect = (re: RegExp, toNum: (raw: string) => number | undefined) => {
    re.lastIndex = 0;
    let m: RegExpExecArray | null;
    while ((m = re.exec(text)) !== null) {
      if (isNegated(text, m.index)) continue;
      const num = toNum(m[1] ?? "");
      if (num === undefined) continue;
      const clamped = clampConcurrency(num);
      if (clamped === null) continue;
      hits.push({ index: m.index, value: clamped });
    }
  };

  collect(ARABIC_BEFORE_RE, (raw) => parseInt(raw, 10));
  collect(THREADS_EN_BEFORE_RE, (raw) => parseInt(raw, 10));
  collect(KEYWORD_BEFORE_RE, (raw) => parseInt(raw, 10));
  collect(CN_BEFORE_RE, (raw) => CN_NUM_MAP[raw]);

  if (hits.length === 0) return null;
  hits.sort((a, b) => a.index - b.index);
  return hits[hits.length - 1]!.value;
}
