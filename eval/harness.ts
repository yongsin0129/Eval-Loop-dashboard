import fs from 'node:fs';
import path from 'node:path';
import { archiveSuiteData } from './archive-suite.ts';
import { evaluateCase } from './judge.ts';
import { createRunner } from './runners/adapters.ts';
import { loadResolvedSuite, mergeRoleConfig } from './suite.ts';
import type {
  CaseResult,
  CaseSplit,
  EvalCase,
  EvalConfig,
  EvalRun,
  PromptMode,
  ProviderName,
  RegressionStatus,
  RunSummary,
  SplitSummary,
} from './types.ts';
import { computeLineDiff } from './utils/diff.ts';
import {
  ensureDir,
  readJsonSafe,
  readTextSafe,
  sanitizeIdForFile,
  sha256Short,
  writeFileAtomic,
} from './utils/fs.ts';

interface CliOptions {
  configPath: string;
  suite?: string;
  agent?: ProviderName;
  judge?: ProviderName;
  cwd?: string;
  model?: string;
  judgeModel?: string;
  promptFile?: string;
  promptMode?: PromptMode;
  split: 'all' | CaseSplit;
  caseId?: string;
  failFast?: boolean;
  fresh: boolean;
  allowSameProvider: boolean;
  help: boolean;
}

const VALID_PROVIDERS: ReadonlySet<string> = new Set([
  'claude',
  'codex',
  'agy',
  'opencode',
  'openai-api',
  'anthropic-api',
  'custom',
  'mock',
]);

function printHelp(): void {
  console.log(`
Eval-Loop Harness (零依賴 TypeScript 本機 Agent 評測引擎)

用法:
  node eval/harness.ts [options]
  npm run eval -- [options]

選項:
  --suite <name-or-path>   指定測試包（預設讀取 eval.config.json 的 defaultSuite，亦可傳外部資料夾路徑）
  --config <path>          全域設定檔路徑（預設 eval.config.json）
  --agent <provider>       覆寫待測 Agent：claude | codex | agy | opencode | openai-api | anthropic-api | custom | mock
  --judge <provider>       覆寫 Judge 模型：claude | codex | agy | opencode | openai-api | anthropic-api | custom | mock
  --cwd <dir>              覆寫待測 Agent 執行的本地專案目錄
  --model <name>           覆寫待測 Agent 指定模型
  --judge-model <name>     覆寫 Judge 指定模型
  --prompt-file <path>     覆寫待測系統提示詞檔案路徑
  --prompt-mode <mode>     inject（注入 promptFile 內容）| passthrough（由目標專案自行讀取）
  --split <filter>         僅執行指定資料集：all（預設）| train | holdout
  --case <id>              僅執行單一題目 ID
  --fail-fast              遇到任一 train 題目失敗立即停止（覆寫 suite.config.json）
  --no-fail-fast           強制跑完全部題目，不因單題失敗中斷
  --fresh                  執行前先將舊的 outputs/ 與 results/ 歸檔至 archive/，從 run-001 重新開始
  --allow-same-provider    允許待測端與裁判端使用相同 provider（預設禁止，避免球員兼裁判）
  -h, --help               顯示此說明
`);
}

function parseCliArgs(argv: string[]): CliOptions {
  const opts: CliOptions = {
    configPath: 'eval.config.json',
    split: 'all',
    fresh: false,
    allowSameProvider: false,
    help: false,
  };

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    const next = (): string => {
      const val = argv[++i];
      if (val === undefined) {
        throw new Error(`參數 ${arg} 缺少值`);
      }
      return val;
    };

    switch (arg) {
      case '-h':
      case '--help':
        opts.help = true;
        break;
      case '--suite':
        opts.suite = next();
        break;
      case '--config':
        opts.configPath = next();
        break;
      case '--agent': {
        const val = next();
        if (!VALID_PROVIDERS.has(val)) {
          throw new Error(`不支援的 --agent 值: ${val}`);
        }
        opts.agent = val as ProviderName;
        break;
      }
      case '--judge': {
        const val = next();
        if (!VALID_PROVIDERS.has(val)) {
          throw new Error(`不支援的 --judge 值: ${val}`);
        }
        opts.judge = val as ProviderName;
        break;
      }
      case '--cwd':
        opts.cwd = next();
        break;
      case '--model':
        opts.model = next();
        break;
      case '--judge-model':
        opts.judgeModel = next();
        break;
      case '--prompt-file':
        opts.promptFile = next();
        break;
      case '--prompt-mode': {
        const val = next();
        if (val !== 'inject' && val !== 'passthrough') {
          throw new Error(`不支援的 --prompt-mode 值: ${val}`);
        }
        opts.promptMode = val;
        break;
      }
      case '--split': {
        const val = next();
        if (val !== 'all' && val !== 'train' && val !== 'holdout') {
          throw new Error(`不支援的 --split 值: ${val}`);
        }
        opts.split = val;
        break;
      }
      case '--case':
        opts.caseId = next();
        break;
      case '--fail-fast':
        opts.failFast = true;
        break;
      case '--no-fail-fast':
        opts.failFast = false;
        break;
      case '--fresh':
        opts.fresh = true;
        break;
      case '--allow-same-provider':
        opts.allowSameProvider = true;
        break;
      default:
        throw new Error(`未知的參數: ${arg}（可用 --help 查看說明）`);
    }
  }

  return opts;
}

function computeSplitSummary(cases: CaseResult[]): SplitSummary {
  const total = cases.length;
  let completed = 0;
  let passed = 0;
  let failed = 0;
  let errors = 0;
  let skipped = 0;
  let scoreSum = 0;
  let scoredCount = 0;

  for (const c of cases) {
    if (c.status === 'done') {
      completed++;
      if (c.judge) {
        scoreSum += c.judge.score;
        scoredCount++;
        if (c.judge.pass) {
          passed++;
        } else {
          failed++;
        }
      }
    } else if (c.status === 'error') {
      completed++;
      errors++;
    } else if (c.status === 'skipped') {
      skipped++;
    }
  }

  const denominator = total > 0 ? total : 1;
  return {
    total,
    completed,
    passed,
    failed,
    errors,
    skipped,
    passRate: total === 0 ? 0 : Math.round((passed / denominator) * 1000) / 10,
    avgScore: scoredCount === 0 ? 0 : Math.round((scoreSum / scoredCount) * 10) / 10,
  };
}

function computeRunSummary(cases: CaseResult[]): RunSummary {
  const trainCases = cases.filter((c) => c.split === 'train');
  const holdoutCases = cases.filter((c) => c.split === 'holdout');
  const regressedCount = cases.filter((c) => c.regression === 'regressed').length;
  const fixedCount = cases.filter((c) => c.regression === 'fixed').length;

  return {
    all: computeSplitSummary(cases),
    train: computeSplitSummary(trainCases),
    holdout: computeSplitSummary(holdoutCases),
    regressedCount,
    fixedCount,
  };
}

function computeRegression(
  prevCase: CaseResult | undefined,
  currentPass: boolean
): RegressionStatus {
  if (!prevCase || !prevCase.judge) {
    return 'new';
  }
  const prevPass = prevCase.judge.pass;
  if (prevPass && !currentPass) return 'regressed';
  if (!prevPass && currentPass) return 'fixed';
  if (prevPass && currentPass) return 'unchanged_pass';
  return 'unchanged_fail';
}

function findNextRunInfo(historyDir: string): {
  runId: string;
  previousRun: EvalRun | null;
} {
  ensureDir(historyDir);
  const files = fs
    .readdirSync(historyDir)
    .filter((f) => /^run-\d+\.json$/.test(f))
    .sort();

  if (files.length === 0) {
    return { runId: 'run-001', previousRun: null };
  }

  let maxNum = 0;
  let lastFile = files[files.length - 1];
  for (const file of files) {
    const match = file.match(/^run-(\d+)\.json$/);
    if (match) {
      const n = Number.parseInt(match[1], 10);
      if (n >= maxNum) {
        maxNum = n;
        lastFile = file;
      }
    }
  }

  const nextNum = maxNum + 1;
  const runId = `run-${String(nextNum).padStart(3, '0')}`;
  const previousRun = readJsonSafe<EvalRun>(path.join(historyDir, lastFile));
  return { runId, previousRun };
}

function buildTargetUserPrompt(testCase: EvalCase): string {
  const parts = [testCase.input.trim()];
  if (testCase.context && testCase.context.trim() !== '') {
    parts.push('', `補充上下文：${testCase.context.trim()}`);
  }
  return parts.join('\n');
}

function printStdoutSummary(run: EvalRun): void {
  const train = run.summary.train;
  const holdout = run.summary.holdout;
  const trainCases = run.cases.filter((c) => c.split === 'train');
  const trainRegressions = trainCases.filter((c) => c.regression === 'regressed');
  const trainFailures = trainCases.filter(
    (c) => c.status === 'error' || (c.judge && !c.judge.pass)
  );

  console.log('');
  console.log(
    `[Eval ${run.runId} | suite=${run.suiteName}] target=${run.config.targetProvider} judge=${run.config.judgeProvider} promptHash=${run.promptHash}`
  );
  if (run.stoppedEarly) {
    console.log(
      `STOPPED EARLY (fail-fast): stopped at train case "${run.stoppedAtCaseId}" (${run.summary.all.skipped} remaining cases skipped).`
    );
  }
  console.log(
    `Train: ${train.passed}/${train.total} passed (${train.passRate}%), avgScore=${train.avgScore}` +
      (train.errors > 0 ? `, errors=${train.errors}` : '') +
      (train.skipped > 0 ? `, skipped=${train.skipped}` : '')
  );

  if (holdout.total > 0) {
    const holdoutNote =
      holdout.skipped === holdout.total
        ? `Holdout: ${holdout.total} cases skipped (fail-fast stopped on train)`
        : `Holdout: ${holdout.completed}/${holdout.total} cases evaluated (details hidden from stdout; inspect in dashboard)`;
    console.log(holdoutNote);
  }

  if (trainRegressions.length > 0) {
    console.log('');
    console.log(
      `REGRESSION ALERT (${trainRegressions.length} train cases regressed from PASS -> FAIL):`
    );
    for (const c of trainRegressions) {
      console.log(`- ${c.id} (${c.title}): prev=${c.previousScore} -> now=${c.judge?.score}`);
    }
  }

  if (trainFailures.length > 0) {
    console.log('');
    console.log(`Failed Train Cases (${trainFailures.length}):`);
    for (const c of trainFailures) {
      if (c.status === 'error') {
        console.log(`- [${c.id}] ${c.title} | ERROR: ${c.error}`);
      } else if (c.judge) {
        const criteria =
          c.judge.failed_criteria.length > 0
            ? c.judge.failed_criteria.join(', ')
            : 'N/A';
        console.log(
          `- [${c.id}] ${c.title} | score=${c.judge.score} | criteria=[${criteria}]`
        );
        console.log(`  feedback: ${c.judge.feedback}`);
      }
    }
  } else {
    console.log('All train cases passed.');
  }
}

async function main(): Promise<void> {
  const cli = parseCliArgs(process.argv.slice(2));
  if (cli.help) {
    printHelp();
    process.exit(0);
  }

  const rootDir = process.cwd();
  const absConfigPath = path.resolve(rootDir, cli.configPath);
  const globalConfig = readJsonSafe<EvalConfig>(absConfigPath);
  if (!globalConfig) {
    throw new Error(`無法讀取全域設定檔: ${absConfigPath}`);
  }

  const suite = loadResolvedSuite(rootDir, globalConfig, cli.suite);
  const failFast = cli.failFast ?? suite.failFast;

  const targetConfig = mergeRoleConfig(suite.target, {
    provider: cli.agent,
    cwd: cli.cwd ? path.resolve(rootDir, cli.cwd) : undefined,
    model: cli.model,
    promptMode: cli.promptMode,
  });
  const targetPromptMode: PromptMode = targetConfig.promptMode ?? 'inject';

  const judgeConfig = mergeRoleConfig(suite.judge, {
    provider: cli.judge,
    model: cli.judgeModel,
  });

  const targetEffectiveModel =
    targetConfig.model ||
    globalConfig.providers[targetConfig.provider]?.defaultModel ||
    undefined;
  const judgeEffectiveModel =
    judgeConfig.model ||
    globalConfig.providers[judgeConfig.provider]?.defaultModel ||
    undefined;

  if (
    targetConfig.provider === judgeConfig.provider &&
    targetConfig.provider !== 'mock' &&
    !cli.allowSameProvider
  ) {
    throw new Error(
      `待測端與裁判端不可使用相同 provider ("${targetConfig.provider}")，為避免球員兼裁判與浪費 Token 已中止。請用 --agent / --judge 拆開不同家模型（例如 --agent codex --judge claude）；若確定要同家執行，請明確加上 --allow-same-provider。`
    );
  }

  if (cli.fresh) {
    const archivedPath = archiveSuiteData(
      suite.suiteDir,
      suite.outputsDir,
      suite.resultsDir,
      'fresh'
    );
    if (archivedPath) {
      console.log(`[fresh] 已將舊資料歸檔至: ${archivedPath}`);
    }
  }

  const absPromptFile = cli.promptFile
    ? path.resolve(rootDir, cli.promptFile)
    : suite.promptFile;
  const promptFileDisplay = cli.promptFile ?? suite.promptFileDisplay;

  ensureDir(suite.outputsDir);
  ensureDir(suite.resultsDir);
  ensureDir(suite.historyDir);

  const promptText = readTextSafe(absPromptFile);
  if (promptText === null) {
    throw new Error(`找不到待測提示詞檔案: ${absPromptFile}`);
  }
  const allCases = readJsonSafe<EvalCase[]>(suite.casesFile);
  if (!allCases || !Array.isArray(allCases)) {
    throw new Error(`無法解析題庫檔案: ${suite.casesFile}`);
  }
  const rubricText = readTextSafe(suite.rubricFile);
  if (rubricText === null) {
    throw new Error(`找不到評分準則檔案: ${suite.rubricFile}`);
  }

  let selectedCases = allCases;
  if (cli.split !== 'all') {
    selectedCases = selectedCases.filter((c) => c.split === cli.split);
  }
  if (cli.caseId) {
    selectedCases = selectedCases.filter((c) => c.id === cli.caseId);
  }
  if (selectedCases.length === 0) {
    throw new Error('篩選後沒有可執行的測試題目。');
  }

  // Fail-Fast 模式自動將 train 排在 holdout 之前，確保先過 train 才跑 holdout
  if (failFast) {
    const trainList = selectedCases.filter((c) => c.split === 'train');
    const holdoutList = selectedCases.filter((c) => c.split !== 'train');
    selectedCases = [...trainList, ...holdoutList];
  }

  const { runId, previousRun } = findNextRunInfo(suite.historyDir);
  const prevCaseMap = new Map<string, CaseResult>();
  if (previousRun) {
    for (const pc of previousRun.cases) {
      prevCaseMap.set(pc.id, pc);
    }
  }

  const runOutputsDir = path.join(suite.outputsDir, runId);
  ensureDir(runOutputsDir);

  const promptHash = sha256Short(promptText);
  const promptDiff = previousRun
    ? computeLineDiff(previousRun.promptSnapshot, promptText)
    : undefined;

  const caseResults: CaseResult[] = selectedCases.map((tc) => ({
    id: tc.id,
    title: tc.title,
    split: tc.split,
    status: 'pending',
    input: tc.input,
    context: tc.context,
    expected: tc.expected,
    tags: tc.tags,
  }));

  const runState: EvalRun = {
    runId,
    suiteName: suite.name,
    suiteDescription: suite.description,
    status: 'running',
    startedAt: new Date().toISOString(),
    previousRunId: previousRun?.runId,
    failFast,
    config: {
      targetProvider: targetConfig.provider,
      targetModel: targetEffectiveModel,
      targetCwd: targetConfig.cwd,
      promptMode: targetPromptMode,
      judgeProvider: judgeConfig.provider,
      judgeModel: judgeEffectiveModel,
      promptFile: promptFileDisplay,
    },
    promptHash,
    promptSnapshot: promptText,
    promptDiff,
    currentCaseIndex: 0,
    totalCases: selectedCases.length,
    summary: computeRunSummary(caseResults),
    cases: caseResults,
  };

  const persistLatest = (): void => {
    runState.summary = computeRunSummary(runState.cases);
    writeFileAtomic(suite.latestFile, JSON.stringify(runState, null, 2));
  };

  persistLatest();

  const targetRunner = createRunner(targetConfig, globalConfig.providers);
  const judgeRunner = createRunner(judgeConfig, globalConfig.providers);

  // 嚴格同步循序執行：一題完整結束才進入下一題
  for (let i = 0; i < selectedCases.length; i++) {
    const tc = selectedCases[i];
    const cr = runState.cases[i];
    const prevCase = prevCaseMap.get(tc.id);
    const caseStartedAt = Date.now();
    const safeFileId = sanitizeIdForFile(tc.id);
    const relOutputFile = `outputs/${runId}/case-${safeFileId}.md`;
    const absOutputFile = path.join(runOutputsDir, `case-${safeFileId}.md`);

    runState.currentCaseIndex = i;
    cr.status = 'running_agent';
    cr.previousScore = prevCase?.judge?.score;
    persistLatest();

    try {
      const targetRes = await targetRunner.run({
        systemPrompt:
          targetPromptMode === 'inject' ? promptText : undefined,
        userPrompt: buildTargetUserPrompt(tc),
        cwd: targetConfig.cwd,
        model: targetConfig.model || undefined,
        timeoutMs: targetConfig.timeoutMs,
        extraArgs: targetConfig.extraArgs,
        systemPromptFile: absPromptFile,
      });

      const outputMd = targetRes.text;
      writeFileAtomic(absOutputFile, outputMd + '\n');

      cr.agentDurationMs = targetRes.durationMs;
      cr.outputFile = relOutputFile;
      cr.outputPreview = outputMd.slice(0, 280);
      cr.status = 'judging';
      persistLatest();

      const savedOutput = readTextSafe(absOutputFile) ?? outputMd;
      const evalRes = await evaluateCase({
        testCase: tc,
        outputMarkdown: savedOutput,
        rubric: rubricText,
        runner: judgeRunner,
        cwd: judgeConfig.cwd,
        model: judgeConfig.model || undefined,
        timeoutMs: judgeConfig.timeoutMs,
        temperature: judgeConfig.temperature ?? 0,
        extraArgs: judgeConfig.extraArgs,
        checksConfig: suite.checks,
        checksFile: suite.checksFile,
      });

      cr.judge = evalRes.result;
      cr.judgeDurationMs = evalRes.durationMs;
      cr.durationMs = Date.now() - caseStartedAt;
      cr.regression = computeRegression(prevCase, evalRes.result.pass);
      cr.status = 'done';
      persistLatest();
    } catch (err) {
      cr.status = 'error';
      cr.durationMs = Date.now() - caseStartedAt;
      cr.error = err instanceof Error ? err.message : String(err);
      persistLatest();
    }

    const failedTrain =
      tc.split === 'train' &&
      (cr.status === 'error' || (cr.judge && !cr.judge.pass));

    if (failFast && failedTrain) {
      runState.stoppedEarly = true;
      runState.stoppedAtCaseId = tc.id;
      for (let j = i + 1; j < runState.cases.length; j++) {
        runState.cases[j].status = 'skipped';
      }
      persistLatest();
      break;
    }
  }

  runState.finishedAt = new Date().toISOString();
  const hasErrors = runState.cases.some((c) => c.status === 'error');
  runState.status = hasErrors ? 'failed' : 'completed';
  runState.summary = computeRunSummary(runState.cases);

  const finalJson = JSON.stringify(runState, null, 2);
  writeFileAtomic(suite.latestFile, finalJson);
  writeFileAtomic(path.join(suite.historyDir, `${runId}.json`), finalJson);

  printStdoutSummary(runState);

  const trainAllPassed =
    runState.summary.train.total > 0
      ? runState.summary.train.passed === runState.summary.train.total &&
        runState.summary.train.errors === 0 &&
        runState.summary.train.skipped === 0
      : !hasErrors;

  process.exit(trainAllPassed ? 0 : 1);
}

main().catch((err) => {
  console.error(
    `[Eval Error] ${err instanceof Error ? err.message : String(err)}`
  );
  process.exit(1);
});
