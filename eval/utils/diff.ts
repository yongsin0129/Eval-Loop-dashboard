import type { DiffLine, PromptDiff } from '../types.ts';

function splitLines(text: string): string[] {
  if (text.length === 0) return [];
  return text.replace(/\r\n/g, '\n').split('\n');
}

export function computeLineDiff(oldText: string, newText: string): PromptDiff {
  const a = splitLines(oldText);
  const b = splitLines(newText);
  const m = a.length;
  const n = b.length;

  // Standard DP LCS table (prompts are typically < 1000 lines)
  const dp: Uint32Array[] = Array.from({ length: m + 1 }, () => new Uint32Array(n + 1));

  for (let i = m - 1; i >= 0; i--) {
    for (let j = n - 1; j >= 0; j--) {
      if (a[i] === b[j]) {
        dp[i][j] = dp[i + 1][j + 1] + 1;
      } else {
        dp[i][j] = dp[i + 1][j] >= dp[i][j + 1] ? dp[i + 1][j] : dp[i][j + 1];
      }
    }
  }

  const lines: DiffLine[] = [];
  let i = 0;
  let j = 0;
  let added = 0;
  let removed = 0;

  while (i < m && j < n) {
    if (a[i] === b[j]) {
      lines.push({
        type: 'context',
        text: a[i],
        oldLine: i + 1,
        newLine: j + 1,
      });
      i++;
      j++;
    } else if (dp[i + 1][j] >= dp[i][j + 1]) {
      lines.push({
        type: 'remove',
        text: a[i],
        oldLine: i + 1,
      });
      removed++;
      i++;
    } else {
      lines.push({
        type: 'add',
        text: b[j],
        newLine: j + 1,
      });
      added++;
      j++;
    }
  }

  while (i < m) {
    lines.push({
      type: 'remove',
      text: a[i],
      oldLine: i + 1,
    });
    removed++;
    i++;
  }

  while (j < n) {
    lines.push({
      type: 'add',
      text: b[j],
      newLine: j + 1,
    });
    added++;
    j++;
  }

  return {
    added,
    removed,
    changed: added > 0 || removed > 0,
    lines,
  };
}
