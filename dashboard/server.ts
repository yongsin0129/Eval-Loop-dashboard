import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { listSuites, loadResolvedSuite } from '../eval/suite.ts';
import type { EvalConfig, EvalRun, PromptDiff, ResolvedSuite } from '../eval/types.ts';
import { computeLineDiff } from '../eval/utils/diff.ts';
import {
  ensureDir,
  readJsonSafe,
  readTextSafe,
  sanitizeIdForFile,
  sha256Short,
} from '../eval/utils/fs.ts';

interface ServerCliOptions {
  configPath: string;
  suite?: string;
  host?: string;
  port?: number;
}

interface HistoryIndexItem {
  runId: string;
  startedAt: string;
  finishedAt?: string;
  status: string;
  targetProvider: string;
  judgeProvider: string;
  promptHash: string;
  trainPassRate: number;
  trainPassed: number;
  trainTotal: number;
  trainAvgScore: number;
  holdoutPassRate: number;
  holdoutPassed: number;
  holdoutTotal: number;
  holdoutAvgScore: number;
  regressedCount: number;
  fixedCount: number;
}

interface SuiteListEntry {
  id: string;
  name: string;
  description?: string;
  latestRunId?: string;
  trainPassRate?: number;
  holdoutPassRate?: number;
}

interface DashboardState {
  serverTime: string;
  suiteId: string;
  suiteName: string;
  suiteDescription?: string;
  suites: SuiteListEntry[];
  latest: EvalRun | null;
  historyIndex: HistoryIndexItem[];
  livePrompt: string;
  livePromptPath: string;
  livePromptHash: string;
  livePromptModifiedSinceLastRun: boolean;
  livePromptDiff: PromptDiff | null;
  config: {
    targetProvider: string;
    targetModel?: string;
    targetCwd: string;
    promptMode: string;
    judgeProvider: string;
    judgeModel?: string;
    maxIterations: number;
  };
}

function parseArgs(argv: string[]): ServerCliOptions {
  const opts: ServerCliOptions = { configPath: 'eval.config.json' };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--config' && argv[i + 1]) {
      opts.configPath = argv[++i];
    } else if (arg === '--suite' && argv[i + 1]) {
      opts.suite = argv[++i];
    } else if (arg === '--host' && argv[i + 1]) {
      opts.host = argv[++i];
    } else if (arg === '--port' && argv[i + 1]) {
      opts.port = Number.parseInt(argv[++i], 10);
    }
  }
  return opts;
}

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const rootDir = process.cwd();
const cli = parseArgs(process.argv.slice(2));
const absConfigPath = path.resolve(rootDir, cli.configPath);
const htmlPath = path.join(__dirname, 'index.html');

function loadGlobalConfig(): EvalConfig {
  const cfg = readJsonSafe<EvalConfig>(absConfigPath);
  if (!cfg) {
    throw new Error(`無法讀取全域設定檔: ${absConfigPath}`);
  }
  return cfg;
}

const extraSuiteDirs: string[] = [];
if (cli.suite) {
  const direct = path.isAbsolute(cli.suite)
    ? path.normalize(cli.suite)
    : path.resolve(rootDir, cli.suite);
  if (
    fs.existsSync(direct) &&
    fs.existsSync(path.join(direct, 'suite.config.json'))
  ) {
    extraSuiteDirs.push(direct);
  }
}

function loadHistoryIndex(historyDir: string): HistoryIndexItem[] {
  if (!fs.existsSync(historyDir)) return [];
  const files = fs
    .readdirSync(historyDir)
    .filter((f) => /^run-\d+\.json$/.test(f))
    .sort();

  const items: HistoryIndexItem[] = [];
  for (const file of files) {
    const run = readJsonSafe<EvalRun>(path.join(historyDir, file));
    if (!run) continue;
    items.push({
      runId: run.runId,
      startedAt: run.startedAt,
      finishedAt: run.finishedAt,
      status: run.status,
      targetProvider: run.config.targetProvider,
      judgeProvider: run.config.judgeProvider,
      promptHash: run.promptHash,
      trainPassRate: run.summary.train.passRate,
      trainPassed: run.summary.train.passed,
      trainTotal: run.summary.train.total,
      trainAvgScore: run.summary.train.avgScore,
      holdoutPassRate: run.summary.holdout.passRate,
      holdoutPassed: run.summary.holdout.passed,
      holdoutTotal: run.summary.holdout.total,
      holdoutAvgScore: run.summary.holdout.avgScore,
      regressedCount: run.summary.regressedCount,
      fixedCount: run.summary.fixedCount,
    });
  }
  return items;
}

function getSuiteListEntries(globalCfg: EvalConfig): SuiteListEntry[] {
  const metas = listSuites(rootDir, globalCfg, extraSuiteDirs);
  return metas.map((m) => {
    const resolved = loadResolvedSuite(rootDir, globalCfg, m.id);
    const latest = readJsonSafe<EvalRun>(resolved.latestFile);
    return {
      id: m.id,
      name: m.name,
      description: m.description,
      latestRunId: latest?.runId,
      trainPassRate: latest?.summary.train.passRate,
      holdoutPassRate: latest?.summary.holdout.passRate,
    };
  });
}

function resolveRequestedSuite(
  globalCfg: EvalConfig,
  suiteParam?: string | null
): { suiteId: string; suite: ResolvedSuite } {
  const suiteId = (suiteParam || cli.suite || globalCfg.defaultSuite).trim();
  const suite = loadResolvedSuite(rootDir, globalCfg, suiteId);
  return { suiteId, suite };
}

function buildState(suiteParam?: string | null): DashboardState {
  const globalCfg = loadGlobalConfig();
  const { suiteId, suite } = resolveRequestedSuite(globalCfg, suiteParam);
  const suites = getSuiteListEntries(globalCfg);

  const latest = readJsonSafe<EvalRun>(suite.latestFile);
  const historyIndex = loadHistoryIndex(suite.historyDir);
  const livePrompt = readTextSafe(suite.promptFile) ?? '';
  const livePromptHash = sha256Short(livePrompt);

  let livePromptModifiedSinceLastRun = false;
  let livePromptDiff: PromptDiff | null = null;

  if (latest) {
    if (livePrompt !== latest.promptSnapshot) {
      livePromptModifiedSinceLastRun = true;
      livePromptDiff = computeLineDiff(latest.promptSnapshot, livePrompt);
    } else if (latest.promptDiff) {
      livePromptDiff = latest.promptDiff;
    }
  }

  return {
    serverTime: new Date().toISOString(),
    suiteId,
    suiteName: suite.name,
    suiteDescription: suite.description,
    suites,
    latest,
    historyIndex,
    livePrompt,
    livePromptPath: suite.promptFileDisplay,
    livePromptHash,
    livePromptModifiedSinceLastRun,
    livePromptDiff,
    config: {
      targetProvider: suite.target.provider,
      targetModel: suite.target.model || undefined,
      targetCwd: suite.target.cwd,
      promptMode: suite.target.promptMode || 'inject',
      judgeProvider: suite.judge.provider,
      judgeModel: suite.judge.model || undefined,
      maxIterations: suite.maxIterations,
    },
  };
}

function sendJson(
  res: http.ServerResponse,
  statusCode: number,
  data: unknown
): void {
  const body = JSON.stringify(data);
  res.writeHead(statusCode, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
  });
  res.end(body);
}

const initialCfg = loadGlobalConfig();
const host = cli.host || initialCfg.dashboard?.host || '127.0.0.1';
const port =
  cli.port ||
  (process.env.PORT ? Number.parseInt(process.env.PORT, 10) : undefined) ||
  initialCfg.dashboard?.port ||
  8000;

interface SseClient {
  res: http.ServerResponse;
  suiteId: string;
}

const sseClients = new Set<SseClient>();
const watchedDirs = new Map<string, fs.FSWatcher>();
const suiteBroadcastTimers = new Map<string, NodeJS.Timeout>();
const suiteSignatures = new Map<string, string>();

function statSignature(filePath: string): string {
  try {
    const st = fs.statSync(filePath);
    return `${st.mtimeMs}:${st.size}`;
  } catch {
    return 'missing';
  }
}

function computeSuiteWatchSignature(suiteId: string): string {
  try {
    const globalCfg = loadGlobalConfig();
    const { suite } = resolveRequestedSuite(globalCfg, suiteId);
    const latestSig = statSignature(suite.latestFile);
    const promptSig = statSignature(suite.promptFile);
    let historySig = 'missing';
    if (fs.existsSync(suite.historyDir)) {
      const files = fs
        .readdirSync(suite.historyDir)
        .filter((f) => /^run-\d+\.json$/.test(f))
        .sort();
      historySig = files.length > 0
        ? `${files.join(',')}|${statSignature(suite.historyDir)}`
        : 'empty';
    }
    return `${latestSig}||${promptSig}||${historySig}`;
  } catch {
    return '';
  }
}

function scheduleBroadcastForSuite(suiteId: string): void {
  const existing = suiteBroadcastTimers.get(suiteId);
  if (existing) clearTimeout(existing);
  const timer = setTimeout(() => {
    suiteBroadcastTimers.delete(suiteId);
    const matching = [...sseClients].filter((c) => c.suiteId === suiteId);
    if (matching.length === 0) return;
    try {
      const payload = `data: ${JSON.stringify(buildState(suiteId))}\n\n`;
      for (const client of matching) {
        if (!client.res.writableEnded) {
          client.res.write(payload);
        }
      }
    } catch (err) {
      console.error(`[Dashboard] Broadcast error (${suiteId}):`, err);
    }
  }, 120);
  suiteBroadcastTimers.set(suiteId, timer);
}

function ensureWatchDir(dirPath: string, onEvent: () => void): void {
  const norm = path.normalize(dirPath);
  if (watchedDirs.has(norm)) return;
  if (!fs.existsSync(norm)) return;
  try {
    const watcher = fs.watch(norm, () => onEvent());
    const cleanup = (): void => {
      if (watchedDirs.get(norm) === watcher) {
        watchedDirs.delete(norm);
      }
    };
    watcher.on('error', () => {
      try {
        watcher.close();
      } catch {
        // ignore
      }
      cleanup();
    });
    watcher.on('close', cleanup);
    watchedDirs.set(norm, watcher);
  } catch {
    // ignore unwatchable directories
  }
}

function registerSuiteWatches(suiteId: string): void {
  try {
    const globalCfg = loadGlobalConfig();
    const { suite } = resolveRequestedSuite(globalCfg, suiteId);
    ensureDir(suite.resultsDir);
    ensureDir(suite.historyDir);
    ensureDir(suite.outputsDir);

    const dirs = [
      suite.resultsDir,
      suite.historyDir,
      suite.outputsDir,
      path.dirname(suite.promptFile),
    ];
    for (const d of dirs) {
      ensureWatchDir(d, () => scheduleBroadcastForSuite(suiteId));
    }
  } catch {
    // ignore if suite is invalid
  }
}

for (const meta of listSuites(rootDir, initialCfg, extraSuiteDirs)) {
  registerSuiteWatches(meta.id);
}

const keepAliveInterval = setInterval(() => {
  for (const client of sseClients) {
    if (!client.res.writableEnded) {
      client.res.write(': keepalive\n\n');
    }
  }
}, 15000);

const pollInterval = setInterval(() => {
  if (sseClients.size === 0) return;
  const activeSuiteIds = new Set<string>();
  for (const client of sseClients) {
    activeSuiteIds.add(client.suiteId);
  }
  for (const suiteId of activeSuiteIds) {
    registerSuiteWatches(suiteId);
    const sig = computeSuiteWatchSignature(suiteId);
    if (!sig) continue;
    const prev = suiteSignatures.get(suiteId);
    suiteSignatures.set(suiteId, sig);
    if (prev !== undefined && prev !== sig) {
      scheduleBroadcastForSuite(suiteId);
    }
  }
}, 1500);

const server = http.createServer((req, res) => {
  const reqUrl = new URL(req.url || '/', `http://${host}:${port}`);
  const pathname = reqUrl.pathname;
  const suiteParam = reqUrl.searchParams.get('suite');

  if (req.method === 'GET' && pathname === '/') {
    const html = readTextSafe(htmlPath);
    if (html === null) {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('dashboard/index.html not found');
      return;
    }
    res.writeHead(200, {
      'Content-Type': 'text/html; charset=utf-8',
      'Cache-Control': 'no-store',
    });
    res.end(html);
    return;
  }

  if (req.method === 'GET' && pathname === '/api/suites') {
    try {
      sendJson(res, 200, {
        defaultSuite: cli.suite || initialCfg.defaultSuite,
        suites: getSuiteListEntries(loadGlobalConfig()),
      });
    } catch (err) {
      sendJson(res, 500, {
        error: err instanceof Error ? err.message : String(err),
      });
    }
    return;
  }

  if (req.method === 'GET' && pathname === '/api/state') {
    try {
      const st = buildState(suiteParam);
      registerSuiteWatches(st.suiteId);
      sendJson(res, 200, st);
    } catch (err) {
      sendJson(res, 500, {
        error: err instanceof Error ? err.message : String(err),
      });
    }
    return;
  }

  if (req.method === 'GET' && pathname === '/api/events') {
    const globalCfg = loadGlobalConfig();
    const resolvedId = (suiteParam || cli.suite || globalCfg.defaultSuite).trim();
    registerSuiteWatches(resolvedId);

    res.writeHead(200, {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
    });
    res.write(': connected\n\n');
    try {
      res.write(`data: ${JSON.stringify(buildState(resolvedId))}\n\n`);
      const sig = computeSuiteWatchSignature(resolvedId);
      if (sig) {
        suiteSignatures.set(resolvedId, sig);
      }
    } catch {
      // ignore initial payload error
    }

    const client: SseClient = { res, suiteId: resolvedId };
    sseClients.add(client);
    req.on('close', () => {
      sseClients.delete(client);
    });
    return;
  }

  if (req.method === 'GET' && pathname.startsWith('/api/runs/')) {
    const runId = pathname.slice('/api/runs/'.length);
    if (!/^run-\d+$/.test(runId)) {
      sendJson(res, 400, { error: 'Invalid runId format' });
      return;
    }
    try {
      const { suite } = resolveRequestedSuite(loadGlobalConfig(), suiteParam);
      const runFile = path.join(suite.historyDir, `${runId}.json`);
      const runData = readJsonSafe<EvalRun>(runFile);
      if (!runData) {
        sendJson(res, 404, { error: `Run ${runId} not found` });
        return;
      }
      sendJson(res, 200, runData);
    } catch (err) {
      sendJson(res, 500, {
        error: err instanceof Error ? err.message : String(err),
      });
    }
    return;
  }

  if (req.method === 'GET' && pathname.startsWith('/api/output/')) {
    const rawId = decodeURIComponent(pathname.slice('/api/output/'.length));
    const safeId = sanitizeIdForFile(rawId);
    if (!safeId || safeId !== rawId) {
      sendJson(res, 400, { error: 'Invalid caseId format' });
      return;
    }
    const runIdParam = reqUrl.searchParams.get('runId');
    if (runIdParam && !/^run-\d+$/.test(runIdParam)) {
      sendJson(res, 400, { error: 'Invalid runId format' });
      return;
    }
    try {
      const { suite } = resolveRequestedSuite(loadGlobalConfig(), suiteParam);
      let targetRunId = runIdParam;
      if (!targetRunId) {
        const latest = readJsonSafe<EvalRun>(suite.latestFile);
        targetRunId = latest?.runId ?? null;
      }

      let content: string | null = null;
      if (targetRunId) {
        const perRunFile = path.join(suite.outputsDir, targetRunId, `case-${safeId}.md`);
        content = readTextSafe(perRunFile);
      }
      if (content === null) {
        const legacyFile = path.join(suite.outputsDir, `case-${safeId}.md`);
        content = readTextSafe(legacyFile);
      }

      if (content === null) {
        sendJson(res, 404, { error: `Output for ${safeId} not found` });
        return;
      }
      sendJson(res, 200, { caseId: safeId, runId: targetRunId, content });
    } catch (err) {
      sendJson(res, 500, {
        error: err instanceof Error ? err.message : String(err),
      });
    }
    return;
  }

  sendJson(res, 404, { error: 'Not Found' });
});

server.listen(port, host, () => {
  console.log(`Eval-Loop Dashboard running at http://${host}:${port}`);
});

function shutdown(): void {
  clearInterval(keepAliveInterval);
  clearInterval(pollInterval);
  for (const w of watchedDirs.values()) {
    try {
      w.close();
    } catch {
      // ignore
    }
  }
  for (const client of sseClients) {
    try {
      client.res.end();
    } catch {
      // ignore
    }
  }
  server.close(() => process.exit(0));
}

process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
