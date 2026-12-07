import type { EvalCase } from '../../eval/types.ts';

/**
 * 可選的自訂程式規則檢查（每個 Suite 獨立，不會影響引擎或其他測試包）。
 * 回傳失敗原因字串陣列；回傳空陣列代表通過。
 */
export function runChecks(
  _testCase: EvalCase,
  _outputMarkdown: string
): string[] {
  return [];
}
