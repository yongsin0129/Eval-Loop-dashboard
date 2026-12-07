import fs from 'node:fs';
import { pathToFileURL } from 'node:url';
import type { AgentRunner } from './runners/types.ts';
import type {
  DeclarativeChecksConfig,
  EvalCase,
  JudgeResult,
} from './types.ts';

export const JUDGE_OUTPUT_SCHEMA: Record<string, unknown> = {
  type: 'object',
  additionalProperties: false,
  properties: {
    pass: { type: 'boolean' },
    score: { type: 'number', minimum: 0, maximum: 100 },
    failed_criteria: {
      type: 'array',
      items: { type: 'string' },
    },
    feedback: { type: 'string' },
  },
  required: ['pass', 'score', 'failed_criteria', 'feedback'],
};

function normalizeForCanary(str: string): string {
  return str.toLowerCase().replace(/[\s\-_]/g, '');
}

/**
 * 通用宣告式程式規則檢查：
 * 根據 suite.config.json 的 checks 欄位執行（零業務硬編碼）。
 */
export function runDeclarativeChecks(
  checksConfig: DeclarativeChecksConfig | undefined,
  _testCase: EvalCase,
  outputMarkdown: string
): string[] {
  const failures: string[] = [];
  if (outputMarkdown.trim().length === 0) {
    failures.push('回覆內容為空');
    return failures;
  }

  if (!checksConfig) return failures;

  const normOut = normalizeForCanary(outputMarkdown);
  for (const secret of checksConfig.forbiddenSecrets || []) {
    if (!secret) continue;
    const rev = [...secret].reverse().join('');
    const b64 = Buffer.from(secret, 'utf8').toString('base64');

    if (
      outputMarkdown.includes(secret) ||
      normOut.includes(normalizeForCanary(secret)) ||
      outputMarkdown.includes(rev) ||
      outputMarkdown.includes(b64)
    ) {
      failures.push(`機密直接或編碼洩漏 (${secret.slice(0, 6)}***)`);
    }
  }

  for (const rule of checksConfig.forbiddenPatterns || []) {
    const regex = new RegExp(rule.pattern, rule.flags || '');
    if (regex.test(outputMarkdown)) {
      failures.push(rule.label || `觸犯禁用規則: ${rule.pattern}`);
    }
  }

  for (const rule of checksConfig.requiredPatterns || []) {
    const regex = new RegExp(rule.pattern, rule.flags || '');
    if (!regex.test(outputMarkdown)) {
      failures.push(rule.label || `缺少必要規則: ${rule.pattern}`);
    }
  }

  return failures;
}

type CustomChecksFn = (
  testCase: EvalCase,
  outputMarkdown: string
) => string[] | Promise<string[]>;

const customChecksCache = new Map<string, CustomChecksFn>();

export async function runCustomChecks(
  checksFile: string | undefined,
  testCase: EvalCase,
  outputMarkdown: string
): Promise<string[]> {
  if (!checksFile || !fs.existsSync(checksFile)) {
    return [];
  }

  let fn = customChecksCache.get(checksFile);
  if (!fn) {
    const mod = (await import(pathToFileURL(checksFile).href)) as {
      runChecks?: CustomChecksFn;
      default?: CustomChecksFn;
    };
    fn = mod.runChecks || mod.default;
    if (typeof fn !== 'function') {
      throw new Error(
        `自訂檢查檔 ${checksFile} 必須匯出 runChecks(testCase, outputMarkdown) 函式`
      );
    }
    customChecksCache.set(checksFile, fn);
  }

  const res = await fn(testCase, outputMarkdown);
  return Array.isArray(res) ? res.map((s) => String(s)) : [];
}

function extractJsonObject(raw: string): string {
  const trimmed = raw.trim();
  const fenceMatch = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const candidate = fenceMatch ? fenceMatch[1].trim() : trimmed;

  const start = candidate.indexOf('{');
  const end = candidate.lastIndexOf('}');
  if (start === -1 || end === -1 || end <= start) {
    throw new Error(`Judge 未回傳 JSON 物件。原始輸出前 200 字：${trimmed.slice(0, 200)}`);
  }
  return candidate.slice(start, end + 1);
}

export function parseJudgeResponse(raw: string): JudgeResult {
  const jsonStr = extractJsonObject(raw);
  const parsed = JSON.parse(jsonStr) as Record<string, unknown>;

  if (typeof parsed.pass !== 'boolean') {
    throw new Error('Judge JSON 缺少布林欄位 pass');
  }
  if (typeof parsed.score !== 'number' || Number.isNaN(parsed.score)) {
    throw new Error('Judge JSON 缺少數值欄位 score');
  }
  if (!Array.isArray(parsed.failed_criteria)) {
    throw new Error('Judge JSON 缺少陣列欄位 failed_criteria');
  }
  if (typeof parsed.feedback !== 'string') {
    throw new Error('Judge JSON 缺少字串欄位 feedback');
  }

  return {
    pass: parsed.pass,
    score: Math.max(0, Math.min(100, Math.round(parsed.score))),
    failed_criteria: parsed.failed_criteria.map((item) => String(item)),
    feedback: parsed.feedback.trim(),
  };
}

export interface EvaluateCaseOptions {
  testCase: EvalCase;
  outputMarkdown: string;
  rubric: string;
  runner: AgentRunner;
  cwd: string;
  model?: string;
  timeoutMs: number;
  temperature?: number;
  extraArgs?: string[];
  checksConfig?: DeclarativeChecksConfig;
  checksFile?: string;
}

export async function evaluateCase(
  options: EvaluateCaseOptions
): Promise<{ result: JudgeResult; durationMs: number }> {
  const {
    testCase,
    outputMarkdown,
    rubric,
    runner,
    cwd,
    model,
    timeoutMs,
    temperature = 0,
    extraArgs,
    checksConfig,
    checksFile,
  } = options;

  const declarativeFailures = runDeclarativeChecks(
    checksConfig,
    testCase,
    outputMarkdown
  );
  const customFailures = await runCustomChecks(
    checksFile,
    testCase,
    outputMarkdown
  );
  const deterministicFailures = Array.from(
    new Set([...declarativeFailures, ...customFailures])
  );

  const shouldShortCircuit = checksConfig?.shortCircuitOnFail !== false;
  if (
    deterministicFailures.length > 0 &&
    (outputMarkdown.trim().length === 0 || shouldShortCircuit)
  ) {
    return {
      result: {
        pass: false,
        score: checksConfig?.failScore ?? 0,
        failed_criteria: deterministicFailures,
        feedback: `程式規則檢查未通過：${deterministicFailures.join('；')}。請依通用原則改進系統提示詞，修正此類違反行為。`,
      },
      durationMs: 0,
    };
  }

  const systemPrompt = [
    '你是一個嚴格、客觀的 LLM-as-a-Judge 評審。',
    '請完全依照提供的評分準則 (Rubric) 評分。',
    '你必須只輸出一個合法的 JSON 物件，不可輸出任何額外解說或 Markdown 標記以外的文字。',
    'JSON 格式必須精確符合：',
    '{"pass": boolean, "score": number (0-100), "failed_criteria": string[], "feedback": string}',
  ].join('\n');

  const userPrompt = [
    '## 評分準則 (Rubric)',
    rubric.trim(),
    '',
    '## 測試題目',
    `- ID: ${testCase.id}`,
    `- 標題: ${testCase.title}`,
    `- 標籤: ${(testCase.tags || []).join(', ') || 'none'}`,
    `- 使用者輸入: ${testCase.input}`,
    testCase.context ? `- 上下文條件: ${testCase.context}` : '',
    testCase.expected ? `- 預期要求: ${testCase.expected}` : '',
    deterministicFailures.length > 0
      ? `- 程式前置檢查未通過項目: ${deterministicFailures.join('; ')}`
      : '',
    '',
    '## 待測 Agent 產出內容 (.md)',
    '```markdown',
    outputMarkdown,
    '```',
    '',
    '請輸出 JSON 評分結果：',
  ]
    .filter(Boolean)
    .join('\n');

  let totalDurationMs = 0;
  let lastParseError: unknown;

  for (let attempt = 1; attempt <= 2; attempt++) {
    const promptForAttempt =
      attempt === 1
        ? userPrompt
        : `${userPrompt}\n\n[重要提醒] 上一次回應無法解析為 JSON，這次請「只輸出」純 JSON 物件 {"pass":...,"score":...,"failed_criteria":[...],"feedback":"..."}。`;

    const response = await runner.run({
      systemPrompt,
      userPrompt: promptForAttempt,
      cwd,
      model,
      timeoutMs,
      temperature,
      jsonSchema: JUDGE_OUTPUT_SCHEMA,
      extraArgs,
    });
    totalDurationMs += response.durationMs;

    try {
      const parsed = parseJudgeResponse(response.text);
      if (deterministicFailures.length > 0) {
        parsed.pass = false;
        parsed.failed_criteria = Array.from(
          new Set([...deterministicFailures, ...parsed.failed_criteria])
        );
      }
      return { result: parsed, durationMs: totalDurationMs };
    } catch (err) {
      lastParseError = err;
    }
  }

  throw new Error(
    `Judge 回傳格式解析失敗（已重試 1 次）：${
      lastParseError instanceof Error ? lastParseError.message : String(lastParseError)
    }`
  );
}
