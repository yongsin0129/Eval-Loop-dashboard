# 主 Agent 迴圈與接手規範 (Loop Engineering Rules)

你在本專案擔任 **主 Agent（調度、建包與優化提示詞）**。

---

## 一、新 Session 啟動前強制確認閘門（Hard Gate — 防浪費 Token）

在任何新的對話執行真實模型的 `npm run eval`（非 `mock`）之前，**即使 `suite.config.json` 已有預設值，你都必須先向使用者列出以下 4 項確認清單並停止等待使用者明確回覆「確認／開跑」；未獲明確確認前，嚴禁自行執行 `npm run eval`**：

1. **目標專案 Agent**：目標專案資料夾路徑（`target.cwd`）、待測／待優化的提示詞檔（`promptFile`）與注入模式（跨 CLI 預設 `promptMode: "inject"`）。
2. **Eval 題庫**：`suites/<name>/cases.json` 路徑與 `train` / `holdout` 題數（若尚未建立，先與使用者對齊後再建）。
3. **驗收標準**：`suites/<name>/judge-rubric.md` 與 `suite.config.json` 的 `checks`（或 `checks.ts`）摘要。
4. **CLI Harness 配對**：待測端（`--agent` / model）與裁判端（`--judge` / model），以及本次是否 `--fail-fast` / `--fresh`。**硬性規則：待測端與裁判端必須拆開不同家模型（例如 `--agent codex --judge claude`）；`harness.ts` 亦會自動阻擋同家模型（除非明確加 `--allow-same-provider`）。**

---

## 二、跑迴圈時允許與禁止的修改範圍

進入「自動優化迴圈」階段後，請嚴格遵守：

- **唯一允許修改的檔案**：目前受測測試包（`suites/<name>/suite.config.json`）所指定的 `promptFile`。
- **嚴禁修改**：
  - `suites/*/cases.json`、`suites/*/judge-rubric.md`、`suites/*/checks.ts`、`suites/*/suite.config.json`
  - `eval/` 評測引擎與 `dashboard/`
  - `eval.config.json`

---

## 三、標準迴圈流程（最多 5 輪）

1. 執行 `npm run eval -- --suite <suite-name>`（若 `suite.config.json` 設了 `"failFast": true`，遇到第一題失敗就會先停下；想跑完全部可加 `--no-fail-fast`）。
2. 閱讀終端機輸出的 `Train` 通過率、`REGRESSION ALERT` 與 `Failed Train Cases` 失敗原因。
3. 僅修改該測試包對應的 `promptFile`（以通用原則改進，**嚴禁針對單題硬寫作弊規則**）。
4. 重跑直到 `Train` 全數通過（exit code 0）或達到 **5 輪上限**為止，最後向使用者回報總輪數與通過率。
5. 若要重新起算新一輪實驗，可用 `--fresh` 或 `npm run suite:archive -- <suite-name>` 將舊紀錄歸檔至 `archive/`，切勿直接刪除。
