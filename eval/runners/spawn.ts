import { spawn, execFile } from 'node:child_process';

export interface SpawnOptions {
  command: string;
  args: string[];
  cwd: string;
  stdin?: string;
  timeoutMs: number;
  env?: NodeJS.ProcessEnv;
}

export interface SpawnResult {
  stdout: string;
  stderr: string;
  exitCode: number | null;
  timedOut: boolean;
  durationMs: number;
}

function quoteWinArg(arg: string): string {
  if (arg === '') return '""';
  if (!/[\s"&|<>^()]/.test(arg)) return arg;
  return `"${arg.replace(/"/g, '\\"')}"`;
}

function killProcessTree(pid: number): void {
  if (process.platform === 'win32') {
    execFile('taskkill', ['/pid', String(pid), '/T', '/F'], () => {
      // ignore errors if process already exited
    });
  } else {
    try {
      process.kill(-pid, 'SIGKILL');
    } catch {
      try {
        process.kill(pid, 'SIGKILL');
      } catch {
        // ignore
      }
    }
  }
}

export function runProcess(options: SpawnOptions): Promise<SpawnResult> {
  const { command, args, cwd, stdin, timeoutMs, env } = options;
  const startedAt = Date.now();
  const isWin = process.platform === 'win32';

  return new Promise((resolve, reject) => {
    const finalArgs = isWin ? args.map(quoteWinArg) : args;
    const child = spawn(command, finalArgs, {
      cwd,
      env: env ? { ...process.env, ...env } : process.env,
      shell: isWin,
      windowsHide: true,
      stdio: ['pipe', 'pipe', 'pipe'],
    });

    let stdout = '';
    let stderr = '';
    let timedOut = false;
    let settled = false;

    const timer = setTimeout(() => {
      timedOut = true;
      if (child.pid !== undefined) {
        killProcessTree(child.pid);
      } else {
        child.kill('SIGKILL');
      }
    }, timeoutMs);

    child.stdout?.setEncoding('utf8');
    child.stderr?.setEncoding('utf8');

    child.stdout?.on('data', (chunk: string) => {
      stdout += chunk;
    });

    child.stderr?.on('data', (chunk: string) => {
      stderr += chunk;
    });

    child.on('error', (err: NodeJS.ErrnoException) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (err.code === 'ENOENT') {
        reject(
          new Error(
            `找不到執行檔 "${command}"。請確認已安裝該 CLI 並加入 PATH，或在 eval.config.json 的 providers 區塊指定完整執行檔路徑。`
          )
        );
        return;
      }
      reject(err);
    });

    child.on('close', (exitCode) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve({
        stdout,
        stderr,
        exitCode,
        timedOut,
        durationMs: Date.now() - startedAt,
      });
    });

    if (stdin !== undefined && child.stdin) {
      child.stdin.write(stdin, 'utf8');
      child.stdin.end();
    } else {
      child.stdin?.end();
    }
  });
}
