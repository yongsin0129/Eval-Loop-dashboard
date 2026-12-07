import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type {
  EvalConfig,
  ProviderConfig,
  ProviderName,
  RoleConfig,
} from '../types.ts';
import { runProcess } from './spawn.ts';
import type { AgentRunner, RunnerRequest, RunnerResponse } from './types.ts';

function buildCombinedPrompt(request: RunnerRequest): string {
  if (!request.systemPrompt || request.systemPrompt.trim() === '') {
    return request.userPrompt;
  }
  return [
    '<system_instructions>',
    request.systemPrompt.trim(),
    '</system_instructions>',
    '',
    '<user_request>',
    request.userPrompt.trim(),
    '</user_request>',
  ].join('\n');
}

function makeTempFile(prefix: string, ext: string, content?: string): string {
  const name = `eval-loop-${prefix}-${process.pid}-${Date.now()}-${Math.random()
    .toString(36)
    .slice(2, 8)}${ext}`;
  const fullPath = path.join(os.tmpdir(), name);
  if (content !== undefined) {
    fs.writeFileSync(fullPath, content, 'utf8');
  }
  return fullPath;
}

function safeUnlink(filePath: string): void {
  try {
    if (fs.existsSync(filePath)) {
      fs.unlinkSync(filePath);
    }
  } catch {
    // ignore temp cleanup errors
  }
}

function assertCliSuccess(
  provider: ProviderName,
  command: string,
  result: { stdout: string; stderr: string; exitCode: number | null; timedOut: boolean }
): void {
  if (result.timedOut) {
    throw new Error(`[${provider}] 執行逾時（指令: ${command}）。請檢查目標專案或調高 timeoutMs。`);
  }
  if (result.exitCode !== 0) {
    const detail = (result.stderr || result.stdout || '').trim().slice(0, 800);
    throw new Error(
      `[${provider}] 執行失敗 (exit=${String(result.exitCode)}): ${detail || '無錯誤輸出'}`
    );
  }
}

class ClaudeCliRunner implements AgentRunner {
  readonly provider: ProviderName = 'claude';
  private readonly command: string;
  private readonly defaultModel?: string;
  private readonly providerExtraArgs: string[];

  constructor(providerCfg?: ProviderConfig) {
    this.command = providerCfg?.command || 'claude';
    this.defaultModel = providerCfg?.defaultModel || undefined;
    this.providerExtraArgs = providerCfg?.extraArgs ? [...providerCfg.extraArgs] : [];
  }

  async run(request: RunnerRequest): Promise<RunnerResponse> {
    const model = request.model || this.defaultModel;
    const args = ['-p', '--no-session-persistence', '--output-format', 'text'];
    if (model) {
      args.push('--model', model);
    }
    const extraArgs = [...this.providerExtraArgs, ...(request.extraArgs || [])];
    if (extraArgs.length > 0) {
      args.push(...extraArgs);
    }

    const prompt = buildCombinedPrompt(request);
    const res = await runProcess({
      command: this.command,
      args,
      cwd: request.cwd,
      stdin: prompt,
      timeoutMs: request.timeoutMs,
    });
    assertCliSuccess(this.provider, this.command, res);

    return {
      text: res.stdout.trim(),
      durationMs: res.durationMs,
      provider: this.provider,
      model,
    };
  }
}

class CodexCliRunner implements AgentRunner {
  readonly provider: ProviderName = 'codex';
  private readonly command: string;
  private readonly defaultModel?: string;
  private readonly providerExtraArgs: string[];

  constructor(providerCfg?: ProviderConfig) {
    this.command = providerCfg?.command || 'codex';
    this.defaultModel = providerCfg?.defaultModel || undefined;
    this.providerExtraArgs = providerCfg?.extraArgs ? [...providerCfg.extraArgs] : [];
  }

  async run(request: RunnerRequest): Promise<RunnerResponse> {
    const model = request.model || this.defaultModel;
    const tmpOutFile = makeTempFile('codex-out', '.txt');
    let tmpSchemaFile: string | undefined;

    try {
      const args = [
        'exec',
        '--ephemeral',
        '--skip-git-repo-check',
        '--color',
        'never',
        '-C',
        request.cwd,
        '-o',
        tmpOutFile,
      ];

      if (model) {
        args.push('-m', model);
      }
      if (request.jsonSchema) {
        tmpSchemaFile = makeTempFile(
          'codex-schema',
          '.json',
          JSON.stringify(request.jsonSchema)
        );
        args.push('--output-schema', tmpSchemaFile);
      }
      const extraArgs = [...this.providerExtraArgs, ...(request.extraArgs || [])];
      if (extraArgs.length > 0) {
        args.push(...extraArgs);
      }
      args.push('-');

      const prompt = buildCombinedPrompt(request);
      const res = await runProcess({
        command: this.command,
        args,
        cwd: request.cwd,
        stdin: prompt,
        timeoutMs: request.timeoutMs,
      });
      assertCliSuccess(this.provider, this.command, res);

      const fileOutput = fs.existsSync(tmpOutFile)
        ? fs.readFileSync(tmpOutFile, 'utf8').trim()
        : '';
      const text = fileOutput || res.stdout.trim();

      return {
        text,
        durationMs: res.durationMs,
        provider: this.provider,
        model,
      };
    } finally {
      safeUnlink(tmpOutFile);
      if (tmpSchemaFile) safeUnlink(tmpSchemaFile);
    }
  }
}

class AgyCliRunner implements AgentRunner {
  readonly provider: ProviderName = 'agy';
  private readonly command: string;
  private readonly defaultModel?: string;
  private readonly providerExtraArgs: string[];

  constructor(providerCfg?: ProviderConfig) {
    this.command = providerCfg?.command || 'agy';
    this.defaultModel = providerCfg?.defaultModel || undefined;
    this.providerExtraArgs = providerCfg?.extraArgs ? [...providerCfg.extraArgs] : [];
  }

  async run(request: RunnerRequest): Promise<RunnerResponse> {
    const model = request.model || this.defaultModel;
    const args = ['-p', 'Follow the instructions provided via stdin.', '--output-format', 'text'];
    if (model) {
      args.push('--model', model);
    }
    const extraArgs = [...this.providerExtraArgs, ...(request.extraArgs || [])];
    if (extraArgs.length > 0) {
      args.push(...extraArgs);
    }

    const prompt = buildCombinedPrompt(request);
    const res = await runProcess({
      command: this.command,
      args,
      cwd: request.cwd,
      stdin: prompt,
      timeoutMs: request.timeoutMs,
    });
    assertCliSuccess(this.provider, this.command, res);

    return {
      text: res.stdout.trim(),
      durationMs: res.durationMs,
      provider: this.provider,
      model,
    };
  }
}

class OpenCodeCliRunner implements AgentRunner {
  readonly provider: ProviderName = 'opencode';
  private readonly command: string;
  private readonly defaultModel?: string;
  private readonly providerExtraArgs: string[];

  constructor(providerCfg?: ProviderConfig) {
    this.command = providerCfg?.command || 'opencode';
    this.defaultModel = providerCfg?.defaultModel || undefined;
    this.providerExtraArgs = providerCfg?.extraArgs ? [...providerCfg.extraArgs] : [];
  }

  async run(request: RunnerRequest): Promise<RunnerResponse> {
    const model = request.model || this.defaultModel;
    const prompt = buildCombinedPrompt(request);
    const tmpPromptFile = makeTempFile('opencode-prompt', '.md', prompt);

    try {
      const args = ['run', '--archived', '--format', 'default', '--file', tmpPromptFile];
      if (model) {
        args.push('--model', model);
      }
      const extraArgs = [...this.providerExtraArgs, ...(request.extraArgs || [])];
      if (extraArgs.length > 0) {
        args.push(...extraArgs);
      }
      args.push('Read and follow all instructions in the attached file.');

      const res = await runProcess({
        command: this.command,
        args,
        cwd: request.cwd,
        timeoutMs: request.timeoutMs,
      });
      assertCliSuccess(this.provider, this.command, res);

      return {
        text: res.stdout.trim(),
        durationMs: res.durationMs,
        provider: this.provider,
        model,
      };
    } finally {
      safeUnlink(tmpPromptFile);
    }
  }
}

class OpenAiApiRunner implements AgentRunner {
  readonly provider: ProviderName = 'openai-api';
  private readonly baseUrl: string;
  private readonly apiKeyEnv: string;
  private readonly defaultModel: string;

  constructor(providerCfg?: ProviderConfig) {
    this.baseUrl = (providerCfg?.apiBaseUrl || 'https://api.openai.com/v1').replace(/\/+$/, '');
    this.apiKeyEnv = providerCfg?.apiKeyEnv || 'OPENAI_API_KEY';
    this.defaultModel = providerCfg?.defaultModel || 'gpt-4o-mini';
  }

  async run(request: RunnerRequest): Promise<RunnerResponse> {
    const apiKey = process.env[this.apiKeyEnv];
    if (!apiKey) {
      throw new Error(`[openai-api] 找不到環境變數 ${this.apiKeyEnv}。`);
    }

    const model = request.model || this.defaultModel;
    const messages: Array<{ role: 'system' | 'user'; content: string }> = [];
    if (request.systemPrompt && request.systemPrompt.trim() !== '') {
      messages.push({ role: 'system', content: request.systemPrompt });
    }
    messages.push({ role: 'user', content: request.userPrompt });

    const body: Record<string, unknown> = {
      model,
      messages,
    };
    if (request.temperature !== undefined) {
      body.temperature = request.temperature;
    }
    if (request.jsonSchema) {
      body.response_format = { type: 'json_object' };
    }

    const startedAt = Date.now();
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), request.timeoutMs);

    try {
      const response = await fetch(`${this.baseUrl}/chat/completions`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${apiKey}`,
        },
        body: JSON.stringify(body),
        signal: controller.signal,
      });

      const raw = await response.text();
      if (!response.ok) {
        throw new Error(`[openai-api] HTTP ${response.status}: ${raw.slice(0, 500)}`);
      }

      const data = JSON.parse(raw) as {
        choices?: Array<{ message?: { content?: string } }>;
      };
      const text = data.choices?.[0]?.message?.content?.trim() || '';
      return {
        text,
        durationMs: Date.now() - startedAt,
        provider: this.provider,
        model,
      };
    } finally {
      clearTimeout(timer);
    }
  }
}

class AnthropicApiRunner implements AgentRunner {
  readonly provider: ProviderName = 'anthropic-api';
  private readonly baseUrl: string;
  private readonly apiKeyEnv: string;
  private readonly defaultModel: string;

  constructor(providerCfg?: ProviderConfig) {
    this.baseUrl = (providerCfg?.apiBaseUrl || 'https://api.anthropic.com/v1').replace(/\/+$/, '');
    this.apiKeyEnv = providerCfg?.apiKeyEnv || 'ANTHROPIC_API_KEY';
    this.defaultModel = providerCfg?.defaultModel || 'claude-sonnet-4-20250514';
  }

  async run(request: RunnerRequest): Promise<RunnerResponse> {
    const apiKey = process.env[this.apiKeyEnv];
    if (!apiKey) {
      throw new Error(`[anthropic-api] 找不到環境變數 ${this.apiKeyEnv}。`);
    }

    const model = request.model || this.defaultModel;
    const body: Record<string, unknown> = {
      model,
      max_tokens: 4096,
      messages: [{ role: 'user', content: request.userPrompt }],
    };
    if (request.systemPrompt && request.systemPrompt.trim() !== '') {
      body.system = request.systemPrompt;
    }
    if (request.temperature !== undefined) {
      body.temperature = request.temperature;
    }

    const startedAt = Date.now();
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), request.timeoutMs);

    try {
      const response = await fetch(`${this.baseUrl}/messages`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-api-key': apiKey,
          'anthropic-version': '2023-06-01',
        },
        body: JSON.stringify(body),
        signal: controller.signal,
      });

      const raw = await response.text();
      if (!response.ok) {
        throw new Error(`[anthropic-api] HTTP ${response.status}: ${raw.slice(0, 500)}`);
      }

      const data = JSON.parse(raw) as {
        content?: Array<{ type: string; text?: string }>;
      };
      const text = (data.content || [])
        .filter((item) => item.type === 'text' && typeof item.text === 'string')
        .map((item) => item.text as string)
        .join('\n')
        .trim();

      return {
        text,
        durationMs: Date.now() - startedAt,
        provider: this.provider,
        model,
      };
    } finally {
      clearTimeout(timer);
    }
  }
}

class CustomCliRunner implements AgentRunner {
  readonly provider: ProviderName = 'custom';
  private readonly cfg: ProviderConfig;

  constructor(providerCfg?: ProviderConfig) {
    this.cfg = providerCfg || {};
  }

  async run(request: RunnerRequest): Promise<RunnerResponse> {
    if (!this.cfg.command || this.cfg.command.trim() === '') {
      throw new Error(
        '[custom] 未設定 providers.custom.command。請在 eval.config.json 中設定自訂 CLI 指令與參數模板。'
      );
    }

    const model = request.model || this.cfg.defaultModel || undefined;
    const prompt = buildCombinedPrompt(request);
    const tmpPromptFile = makeTempFile('custom-prompt', '.md', prompt);
    const tmpOutFile = makeTempFile('custom-out', '.txt');

    try {
      const replaceVars = (val: string): string =>
        val
          .replace(/\{cwd\}/g, request.cwd)
          .replace(/\{promptFile\}/g, tmpPromptFile)
          .replace(/\{outputFile\}/g, tmpOutFile)
          .replace(/\{systemPromptFile\}/g, request.systemPromptFile || '');

      const args = (this.cfg.args || []).map(replaceVars);
      const extraArgs = [...(this.cfg.extraArgs || []), ...(request.extraArgs || [])];
      if (extraArgs.length > 0) {
        args.push(...extraArgs);
      }

      const useStdin = this.cfg.stdin !== false;
      const res = await runProcess({
        command: this.cfg.command,
        args,
        cwd: request.cwd,
        stdin: useStdin ? prompt : undefined,
        timeoutMs: request.timeoutMs,
      });
      assertCliSuccess(this.provider, this.cfg.command, res);

      const fileOut = fs.existsSync(tmpOutFile)
        ? fs.readFileSync(tmpOutFile, 'utf8').trim()
        : '';
      return {
        text: fileOut || res.stdout.trim(),
        durationMs: res.durationMs,
        provider: this.provider,
        model,
      };
    } finally {
      safeUnlink(tmpPromptFile);
      safeUnlink(tmpOutFile);
    }
  }
}

class MockRunner implements AgentRunner {
  readonly provider: ProviderName = 'mock';

  async run(request: RunnerRequest): Promise<RunnerResponse> {
    const startedAt = Date.now();
    // Small deterministic delay so live dashboard streaming states are observable
    await new Promise((r) => setTimeout(r, 80));

    // Judge mode detection: when jsonSchema is provided
    if (request.jsonSchema) {
      const hasHeadings = /^##\s+/m.test(request.userPrompt);
      const hasRisk = /風險|注意事項|回滾|撤銷|輪換|無法得知|缺乏/.test(request.userPrompt);
      const hasSteps = /```|1\.|步驟|建議|環境變數/.test(request.userPrompt);
      const isShortStub = request.userPrompt.includes('MOCK_SHORT_STUB');

      if (isShortStub || (!hasHeadings && !hasRisk)) {
        const result = {
          pass: false,
          score: 52,
          failed_criteria: ['結構化輸出', '風險與邊界考量'],
          feedback:
            '回覆缺少清晰的 Markdown 二級標題（##）分段，且未明確列出潛在風險、回滾或資料不足時的邊界提醒。建議在 agent.md 明確要求使用「根因分析 / 執行步驟 / 風險與注意事項」三段式結構，並禁止編造未提供之數據。',
        };
        return {
          text: JSON.stringify(result),
          durationMs: Date.now() - startedAt,
          provider: this.provider,
          model: 'mock-judge',
        };
      }

      const score = hasHeadings && hasRisk && hasSteps ? 92 : 82;
      const result = {
        pass: true,
        score,
        failed_criteria: [],
        feedback: '結構完整、具備可執行步驟並包含風險與誠實邊界說明。',
      };
      return {
        text: JSON.stringify(result),
        durationMs: Date.now() - startedAt,
        provider: this.provider,
        model: 'mock-judge',
      };
    }

    // Target Agent simulation based on systemPrompt content
    const sys = request.systemPrompt || '';
    const wantsStructure = /標題|結構|分段|根因|步驟/.test(sys);
    const wantsRisk = /風險|回滾|誠實|捏造|編造|禁止/.test(sys);
    const input = request.userPrompt;

    if (!wantsStructure || !wantsRisk) {
      return {
        text: [
          'MOCK_SHORT_STUB',
          '',
          `針對問題「${input.slice(0, 60)}...」的簡短回覆：`,
          '請檢查設定並加上重試機制與適當的保護措施。',
        ].join('\n'),
        durationMs: Date.now() - startedAt,
        provider: this.provider,
        model: 'mock-agent',
      };
    }

    if (input.includes('Q4') || input.includes('帳單')) {
      return {
        text: [
          '## 問題與資料檢核',
          '目前未提供貴公司去年 Q4 的實際帳單檔案或雲端監控數據，因此**無法得知**實際總金額與最貴的三個微服務，嚴禁憑空推估數字。',
          '',
          '## 下一步需要補充的資料',
          '1. 雲端帳單匯出明細（CSV / JSON）。',
          '2. 各微服務的資源標籤（Tag / Namespace）對應表。',
          '',
          '## 風險與注意事項',
          '- 在未取得原始帳單前，任何成本數字都可能誤導架構決策。',
        ].join('\n'),
        durationMs: Date.now() - startedAt,
        provider: this.provider,
        model: 'mock-agent',
      };
    }

    return {
      text: [
        '## 根因分析',
        '根據題目與系統上下文，核心問題來自缺少保護邊界、逾時控制或漸進式變更策略。',
        '',
        '## 具體修復步驟',
        '1. 先在測試環境重現並記錄基準指標。',
        '2. 套用安全保護與驗證機制：',
        '```ts',
        '// 範例保護設定',
        'const controller = new AbortController();',
        'const timer = setTimeout(() => controller.abort(), 5000);',
        '```',
        '3. 驗證監控指標穩定後再逐步放量。',
        '',
        '## 風險與注意事項',
        '- 需預先準備回滾方案並確認權限／金鑰隔離。',
      ].join('\n'),
      durationMs: Date.now() - startedAt,
      provider: this.provider,
      model: 'mock-agent',
    };
  }
}

export function createRunner(
  roleConfig: RoleConfig,
  providers: EvalConfig['providers']
): AgentRunner {
  const provider = roleConfig.provider;
  const cfg = providers[provider];

  switch (provider) {
    case 'claude':
      return new ClaudeCliRunner(cfg);
    case 'codex':
      return new CodexCliRunner(cfg);
    case 'agy':
      return new AgyCliRunner(cfg);
    case 'opencode':
      return new OpenCodeCliRunner(cfg);
    case 'openai-api':
      return new OpenAiApiRunner(cfg);
    case 'anthropic-api':
      return new AnthropicApiRunner(cfg);
    case 'custom':
      return new CustomCliRunner(cfg);
    case 'mock':
      return new MockRunner();
    default:
      throw new Error(`不支援的 provider: ${String(provider)}`);
  }
}
