import fs from 'node:fs';
import path from 'node:path';
import type { EvalConfig, SuiteConfig } from './types.ts';
import { ensureDir, readJsonSafe, writeFileAtomic } from './utils/fs.ts';

function printUsage(): void {
  console.log(`
建立新的 Eval Suite 測試包

用法:
  npm run suite:new -- <suite-name> [options]

選項:
  --cwd <dir>            目標專案工作目錄（若未指定 --prompt-file，會自動推導為 <dir>/AGENTS.md）
  --prompt-file <path>   目標待測提示詞檔案（預設自動推導為 <cwd>/AGENTS.md）
  --prompt-mode <mode>   inject（預設，主動注入 promptFile）| passthrough（由目標專案自行讀取）
  --desc <text>          測試包描述
  -h, --help             顯示說明
`);
}

function toForwardSlash(p: string): string {
  return p.replace(/\\/g, '/').replace(/\/+$/, '');
}

function main(): void {
  const argv = process.argv.slice(2);
  if (argv.length === 0 || argv.includes('-h') || argv.includes('--help')) {
    printUsage();
    process.exit(0);
  }

  let suiteName = '';
  let cwdOverride: string | undefined;
  let promptFileOverride: string | undefined;
  let promptModeOverride: 'inject' | 'passthrough' | undefined;
  let descOverride: string | undefined;

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--cwd' && argv[i + 1]) {
      cwdOverride = argv[++i];
    } else if (arg === '--prompt-file' && argv[i + 1]) {
      promptFileOverride = argv[++i];
    } else if (arg === '--prompt-mode' && argv[i + 1]) {
      const m = argv[++i];
      if (m !== 'inject' && m !== 'passthrough') {
        throw new Error(`不支援的 --prompt-mode: ${m}`);
      }
      promptModeOverride = m;
    } else if (arg === '--desc' && argv[i + 1]) {
      descOverride = argv[++i];
    } else if (!arg.startsWith('-') && !suiteName) {
      suiteName = arg;
    } else {
      throw new Error(`未知參數: ${arg}`);
    }
  }

  if (!suiteName || !/^[a-zA-Z0-9._-]+$/.test(suiteName)) {
    throw new Error('請提供合法的 suite 名稱（僅限英數、點、底線、連字號）。');
  }

  const rootDir = process.cwd();
  const globalCfg = readJsonSafe<EvalConfig>(path.join(rootDir, 'eval.config.json'));
  const suitesBase = path.resolve(rootDir, globalCfg?.suitesDir || 'suites');
  const templateDir = path.join(suitesBase, '_template');
  const targetDir = path.join(suitesBase, suiteName);

  if (!fs.existsSync(templateDir)) {
    throw new Error(`找不到範本目錄: ${templateDir}`);
  }
  if (fs.existsSync(targetDir)) {
    throw new Error(`測試包目錄已存在: ${targetDir}`);
  }

  ensureDir(targetDir);
  fs.cpSync(templateDir, targetDir, {
    recursive: true,
    filter: (src) => {
      const rel = path.relative(templateDir, src);
      if (!rel) return true;
      const top = rel.split(path.sep)[0];
      return top !== 'outputs' && top !== 'results';
    },
  });

  const cfgPath = path.join(targetDir, 'suite.config.json');
  const cfg = readJsonSafe<SuiteConfig>(cfgPath);
  if (!cfg) {
    throw new Error(`無法讀取範本設定: ${cfgPath}`);
  }

  cfg.name = suiteName;
  cfg.description = descOverride || `${suiteName} 評測測試包`;

  const normalizedCwd = cwdOverride ? toForwardSlash(cwdOverride) : undefined;
  if (promptFileOverride) {
    cfg.promptFile = toForwardSlash(promptFileOverride);
  } else if (normalizedCwd) {
    cfg.promptFile = `${normalizedCwd}/AGENTS.md`;
  }

  cfg.target = {
    ...(cfg.target || {}),
    ...(normalizedCwd ? { cwd: normalizedCwd } : {}),
    promptMode: promptModeOverride ?? cfg.target?.promptMode ?? 'inject',
  };

  writeFileAtomic(cfgPath, JSON.stringify(cfg, null, 2));

  console.log(`已建立新測試包: ${targetDir}`);
  console.log(`Prompt 檔案: ${cfg.promptFile}`);
  console.log(`執行測試: npm run eval -- --suite ${suiteName}`);
}

try {
  main();
} catch (err) {
  console.error(`[suite:new] ${err instanceof Error ? err.message : String(err)}`);
  process.exit(1);
}
