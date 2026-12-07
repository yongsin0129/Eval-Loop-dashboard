import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { loadResolvedSuite } from './suite.ts';
import type { EvalConfig } from './types.ts';
import { ensureDir, readJsonSafe } from './utils/fs.ts';

function hasAnyFiles(dirPath: string): boolean {
  if (!fs.existsSync(dirPath)) return false;
  const entries = fs.readdirSync(dirPath, { withFileTypes: true });
  for (const entry of entries) {
    const full = path.join(dirPath, entry.name);
    if (entry.isFile()) return true;
    if (entry.isDirectory() && hasAnyFiles(full)) return true;
  }
  return false;
}

function formatTimestamp(date: Date): string {
  const pad = (n: number): string => String(n).padStart(2, '0');
  return [
    date.getFullYear(),
    pad(date.getMonth() + 1),
    pad(date.getDate()),
    '-',
    pad(date.getHours()),
    pad(date.getMinutes()),
    pad(date.getSeconds()),
  ].join('');
}

function sanitizeLabel(label: string): string {
  return label.trim().replace(/[^a-zA-Z0-9._-]/g, '-');
}

function moveEntrySafe(srcPath: string, destPath: string, isDir: boolean): void {
  try {
    fs.renameSync(srcPath, destPath);
  } catch {
    fs.cpSync(srcPath, destPath, { recursive: isDir });
    fs.rmSync(srcPath, { recursive: isDir, force: true });
  }
}

function moveDirContentsSafe(
  srcDir: string,
  destDir: string,
  preserveSubdirs: ReadonlySet<string> = new Set()
): void {
  if (!fs.existsSync(srcDir)) return;
  ensureDir(destDir);
  const entries = fs.readdirSync(srcDir, { withFileTypes: true });
  for (const entry of entries) {
    const srcPath = path.join(srcDir, entry.name);
    const destPath = path.join(destDir, entry.name);
    if (entry.isDirectory() && preserveSubdirs.has(entry.name)) {
      if (hasAnyFiles(srcPath)) {
        moveDirContentsSafe(srcPath, destPath);
      }
    } else {
      moveEntrySafe(srcPath, destPath, entry.isDirectory());
    }
  }
}

export function archiveSuiteData(
  suiteDir: string,
  outputsDir: string,
  resultsDir: string,
  label?: string
): string | null {
  const hasOut = hasAnyFiles(outputsDir);
  const hasRes = hasAnyFiles(resultsDir);
  if (!hasOut && !hasRes) {
    return null;
  }

  const archiveBase = path.join(suiteDir, 'archive');
  ensureDir(archiveBase);

  const safeLabel = label ? sanitizeLabel(label) : '';
  const baseName = safeLabel
    ? `${formatTimestamp(new Date())}-${safeLabel}`
    : formatTimestamp(new Date());

  let archiveDir = path.join(archiveBase, baseName);
  let suffix = 1;
  while (fs.existsSync(archiveDir)) {
    archiveDir = path.join(archiveBase, `${baseName}-${suffix++}`);
  }
  ensureDir(archiveDir);

  if (hasOut) {
    moveDirContentsSafe(outputsDir, path.join(archiveDir, 'outputs'));
  }
  if (hasRes) {
    moveDirContentsSafe(resultsDir, path.join(archiveDir, 'results'), new Set(['history']));
  }

  ensureDir(outputsDir);
  ensureDir(path.join(resultsDir, 'history'));

  return archiveDir;
}

function printUsage(): void {
  console.log(`
將測試包的 outputs/ 與 results/ 歸檔至 archive/

用法:
  npm run suite:archive -- [suite-name] [--label <tag>]

選項:
  --suite <name-or-path>   指定測試包（或直接作為第一個位置參數；預設為 defaultSuite）
  --label <tag>            附加在歸檔資料夾名稱後的標籤（例：before-retest）
  -h, --help               顯示說明
`);
}

function main(): void {
  const argv = process.argv.slice(2);
  if (argv.includes('-h') || argv.includes('--help')) {
    printUsage();
    process.exit(0);
  }

  let suiteArg: string | undefined;
  let label: string | undefined;
  let configPath = 'eval.config.json';

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--suite' && argv[i + 1]) {
      suiteArg = argv[++i];
    } else if (arg === '--label' && argv[i + 1]) {
      label = argv[++i];
    } else if (arg === '--config' && argv[i + 1]) {
      configPath = argv[++i];
    } else if (!arg.startsWith('-') && !suiteArg) {
      suiteArg = arg;
    } else {
      throw new Error(`未知參數: ${arg}`);
    }
  }

  const rootDir = process.cwd();
  const globalConfig = readJsonSafe<EvalConfig>(path.resolve(rootDir, configPath));
  if (!globalConfig) {
    throw new Error(`無法讀取全域設定檔: ${configPath}`);
  }

  const suite = loadResolvedSuite(rootDir, globalConfig, suiteArg);
  const archivedPath = archiveSuiteData(
    suite.suiteDir,
    suite.outputsDir,
    suite.resultsDir,
    label
  );

  if (!archivedPath) {
    console.log(`[archive] 測試包 "${suite.name}" 目前沒有可歸檔的 outputs 或 results。`);
  } else {
    console.log(`[archive] 已歸檔 "${suite.name}" 至: ${archivedPath}`);
  }
}

if (
  process.argv[1] &&
  pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url
) {
  try {
    main();
  } catch (err) {
    console.error(`[archive] ${err instanceof Error ? err.message : String(err)}`);
    process.exit(1);
  }
}
