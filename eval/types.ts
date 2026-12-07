export type ProviderName =
  | 'claude'
  | 'codex'
  | 'agy'
  | 'opencode'
  | 'openai-api'
  | 'anthropic-api'
  | 'custom'
  | 'mock';

export type PromptMode = 'inject' | 'passthrough';

export type CaseSplit = 'train' | 'holdout';

export type RegressionStatus =
  | 'new'
  | 'unchanged_pass'
  | 'unchanged_fail'
  | 'fixed'
  | 'regressed';

export type CaseStatus =
  | 'pending'
  | 'running_agent'
  | 'judging'
  | 'done'
  | 'error'
  | 'skipped';

export type RunStatus = 'running' | 'completed' | 'failed';

export interface EvalCase {
  id: string;
  title: string;
  split: CaseSplit;
  input: string;
  context?: string;
  expected?: string;
  tags?: string[];
}

export interface JudgeResult {
  pass: boolean;
  score: number;
  failed_criteria: string[];
  feedback: string;
}

export interface CaseResult {
  id: string;
  title: string;
  split: CaseSplit;
  status: CaseStatus;
  input: string;
  context?: string;
  expected?: string;
  tags?: string[];
  outputFile?: string;
  outputPreview?: string;
  judge?: JudgeResult;
  regression?: RegressionStatus;
  previousScore?: number;
  durationMs?: number;
  agentDurationMs?: number;
  judgeDurationMs?: number;
  error?: string;
}

export interface DiffLine {
  type: 'context' | 'add' | 'remove';
  text: string;
  oldLine?: number;
  newLine?: number;
}

export interface PromptDiff {
  added: number;
  removed: number;
  changed: boolean;
  lines: DiffLine[];
}

export interface SplitSummary {
  total: number;
  completed: number;
  passed: number;
  failed: number;
  errors: number;
  skipped: number;
  passRate: number;
  avgScore: number;
}

export interface RunSummary {
  all: SplitSummary;
  train: SplitSummary;
  holdout: SplitSummary;
  regressedCount: number;
  fixedCount: number;
}

export interface EvalRun {
  runId: string;
  suiteName: string;
  suiteDescription?: string;
  status: RunStatus;
  startedAt: string;
  finishedAt?: string;
  previousRunId?: string;
  failFast?: boolean;
  stoppedEarly?: boolean;
  stoppedAtCaseId?: string;
  config: {
    targetProvider: ProviderName;
    targetModel?: string;
    targetCwd: string;
    promptMode: PromptMode;
    judgeProvider: ProviderName;
    judgeModel?: string;
    promptFile: string;
  };
  promptHash: string;
  promptSnapshot: string;
  promptDiff?: PromptDiff;
  currentCaseIndex: number;
  totalCases: number;
  summary: RunSummary;
  cases: CaseResult[];
}

export interface RoleConfig {
  provider: ProviderName;
  cwd: string;
  model?: string;
  timeoutMs: number;
  promptMode?: PromptMode;
  temperature?: number;
  extraArgs?: string[];
}

export interface ProviderConfig {
  command?: string;
  args?: string[];
  extraArgs?: string[];
  stdin?: boolean;
  apiBaseUrl?: string;
  apiKeyEnv?: string;
  defaultModel?: string;
}

export interface PatternRule {
  pattern: string;
  flags?: string;
  label?: string;
}

export interface DeclarativeChecksConfig {
  forbiddenSecrets?: string[];
  forbiddenPatterns?: PatternRule[];
  requiredPatterns?: PatternRule[];
  shortCircuitOnFail?: boolean;
  failScore?: number;
}

export interface SuiteConfig {
  name: string;
  description?: string;
  promptFile: string;
  casesFile?: string;
  rubricFile?: string;
  checksFile?: string;
  outputsDir?: string;
  resultsDir?: string;
  maxIterations?: number;
  failFast?: boolean;
  target?: Partial<RoleConfig>;
  judge?: Partial<RoleConfig>;
  checks?: DeclarativeChecksConfig;
}

export interface ResolvedSuite {
  name: string;
  description?: string;
  suiteDir: string;
  promptFile: string;
  promptFileDisplay: string;
  casesFile: string;
  rubricFile: string;
  checksFile?: string;
  outputsDir: string;
  resultsDir: string;
  historyDir: string;
  latestFile: string;
  maxIterations: number;
  failFast: boolean;
  target: RoleConfig;
  judge: RoleConfig;
  checks: DeclarativeChecksConfig;
}

export interface EvalConfig {
  suitesDir: string;
  defaultSuite: string;
  maxIterations: number;
  target: RoleConfig;
  judge: RoleConfig;
  providers: Partial<Record<ProviderName, ProviderConfig>>;
  dashboard: {
    host: string;
    port: number;
  };
}
