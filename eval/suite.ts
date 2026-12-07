import fs from 'node:fs';
import path from 'node:path';
import type { EvalConfig, ResolvedSuite, RoleConfig, SuiteConfig } from './types.ts';
import { readJsonSafe } from './utils/fs.ts';

export function mergeRoleConfig(
  base: RoleConfig,
  override?: Partial<RoleConfig>
): RoleConfig {
  const baseCopy: RoleConfig = {
    ...base,
    extraArgs: base.extraArgs ? [...base.extraArgs] : undefined,
  };
  if (!override) {
    return baseCopy;
  }

  const cleanedOverride: Partial<RoleConfig> = {};
  for (const [key, value] of Object.entries(override) as Array<
    [keyof RoleConfig, RoleConfig[keyof RoleConfig]]
  >) {
    if (value !== undefined) {
      (cleanedOverride as Record<string, unknown>)[key] = value;
    }
  }

  const providerChanged =
    cleanedOverride.provider !== undefined &&
    cleanedOverride.provider !== base.provider;

  const merged: RoleConfig = {
    ...baseCopy,
    ...cleanedOverride,
  };

  if (cleanedOverride.extraArgs !== undefined) {
    merged.extraArgs = [...cleanedOverride.extraArgs];
  } else if (providerChanged) {
    merged.extraArgs = [];
  }

  if (providerChanged && cleanedOverride.model === undefined) {
    merged.model = '';
  }

  return merged;
}

function resolveFromSuite(suiteDir: string, targetPath: string): string {
  if (path.isAbsolute(targetPath)) {
    return path.normalize(targetPath);
  }
  return path.resolve(suiteDir, targetPath);
}

export function resolveSuiteDir(
  rootDir: string,
  globalConfig: EvalConfig,
  suiteArg?: string
): string {
  const target = (suiteArg || globalConfig.defaultSuite || '').trim();
  if (!target) {
    throw new Error('未指定測試包 (--suite)，且 eval.config.json 未設定 defaultSuite。');
  }

  // 1. If suiteArg is an existing directory path (absolute or relative to rootDir)
  const asDirectPath = path.isAbsolute(target)
    ? path.normalize(target)
    : path.resolve(rootDir, target);
  if (
    fs.existsSync(asDirectPath) &&
    fs.statSync(asDirectPath).isDirectory() &&
    fs.existsSync(path.join(asDirectPath, 'suite.config.json'))
  ) {
    return asDirectPath;
  }

  // 2. Otherwise look inside globalConfig.suitesDir/<target>
  const suitesBase = path.resolve(rootDir, globalConfig.suitesDir || 'suites');
  const inSuitesDir = path.resolve(suitesBase, target);
  if (
    fs.existsSync(inSuitesDir) &&
    fs.statSync(inSuitesDir).isDirectory()
  ) {
    return inSuitesDir;
  }

  throw new Error(
    `找不到測試包 "${target}"（已檢查 ${asDirectPath} 與 ${inSuitesDir}）。可用 npm run suite:new -- <name> 建立新測試包。`
  );
}

export function loadResolvedSuite(
  rootDir: string,
  globalConfig: EvalConfig,
  suiteArg?: string
): ResolvedSuite {
  const suiteDir = resolveSuiteDir(rootDir, globalConfig, suiteArg);
  const suiteConfigPath = path.join(suiteDir, 'suite.config.json');
  const suiteCfg = readJsonSafe<SuiteConfig>(suiteConfigPath);
  if (!suiteCfg) {
    throw new Error(`無法讀取測試包設定檔: ${suiteConfigPath}`);
  }

  const promptFile = resolveFromSuite(suiteDir, suiteCfg.promptFile || 'agent.md');
  const casesFile = resolveFromSuite(suiteDir, suiteCfg.casesFile || 'cases.json');
  const rubricFile = resolveFromSuite(suiteDir, suiteCfg.rubricFile || 'judge-rubric.md');
  const outputsDir = resolveFromSuite(suiteDir, suiteCfg.outputsDir || 'outputs');
  const resultsDir = resolveFromSuite(suiteDir, suiteCfg.resultsDir || 'results');

  let checksFile: string | undefined;
  if (suiteCfg.checksFile) {
    checksFile = resolveFromSuite(suiteDir, suiteCfg.checksFile);
  } else {
    const defaultChecks = path.join(suiteDir, 'checks.ts');
    if (fs.existsSync(defaultChecks)) {
      checksFile = defaultChecks;
    }
  }

  const mergedTarget = mergeRoleConfig(globalConfig.target, suiteCfg.target);
  const mergedJudge = mergeRoleConfig(globalConfig.judge, suiteCfg.judge);

  const targetCwdRaw = mergedTarget.cwd || '.';
  const judgeCwdRaw = mergedJudge.cwd || '.';

  const relPrompt = path.relative(rootDir, promptFile);
  const promptFileDisplay =
    !relPrompt.startsWith('..') && !path.isAbsolute(relPrompt)
      ? relPrompt.replace(/\\/g, '/')
      : promptFile;

  return {
    name: suiteCfg.name || path.basename(suiteDir),
    description: suiteCfg.description,
    suiteDir,
    promptFile,
    promptFileDisplay,
    casesFile,
    rubricFile,
    checksFile,
    outputsDir,
    resultsDir,
    historyDir: path.join(resultsDir, 'history'),
    latestFile: path.join(resultsDir, 'latest.json'),
    maxIterations: suiteCfg.maxIterations ?? globalConfig.maxIterations ?? 5,
    failFast: Boolean(suiteCfg.failFast),
    target: {
      ...mergedTarget,
      cwd: resolveFromSuite(suiteDir, targetCwdRaw),
      promptMode: mergedTarget.promptMode ?? 'inject',
    },
    judge: {
      ...mergedJudge,
      cwd: resolveFromSuite(rootDir, judgeCwdRaw),
    },
    checks: suiteCfg.checks || {},
  };
}

export interface SuiteSummaryMeta {
  id: string;
  name: string;
  description?: string;
  suiteDir: string;
}

export function listSuites(
  rootDir: string,
  globalConfig: EvalConfig,
  extraSuiteDirs: string[] = []
): SuiteSummaryMeta[] {
  const result: SuiteSummaryMeta[] = [];
  const seenDirs = new Set<string>();

  const addIfValid = (id: string, dirPath: string): void => {
    const norm = path.normalize(dirPath);
    if (seenDirs.has(norm)) return;
    const cfgPath = path.join(norm, 'suite.config.json');
    const cfg = readJsonSafe<SuiteConfig>(cfgPath);
    if (!cfg) return;
    seenDirs.add(norm);
    result.push({
      id,
      name: cfg.name || id,
      description: cfg.description,
      suiteDir: norm,
    });
  };

  const suitesBase = path.resolve(rootDir, globalConfig.suitesDir || 'suites');
  if (fs.existsSync(suitesBase)) {
    const entries = fs.readdirSync(suitesBase, { withFileTypes: true });
    for (const entry of entries) {
      if (!entry.isDirectory()) continue;
      if (entry.name.startsWith('_')) continue;
      addIfValid(entry.name, path.join(suitesBase, entry.name));
    }
  }

  for (const extraDir of extraSuiteDirs) {
    addIfValid(extraDir, extraDir);
  }

  return result;
}
