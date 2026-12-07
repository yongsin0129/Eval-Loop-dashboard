# Eval-Loop Dashboard — User Stories & PRD (v1.0)

## 一、產品定位與核心設計原則

**Eval-Loop Dashboard** 是一套**零依賴 TypeScript（Node.js 24 原生 `.ts` 執行）**的本機端 **Agent 評測與 Loop Engineering 除錯看板**。

核心架構採 **「通用評測引擎 (`eval/` + `dashboard/`)」與「獨立測試包 (`suites/<name>/`)」徹底解耦**：
- **一個資料夾就是一個測試包**：每個待測專案擁有獨立的設定、題庫、評分準則、可選自訂檢查、`outputs/`、`results/` 與 `archive/`；新增任何待測 Agent 都不必修改引擎原始碼。
- **支援本地真實 Agent CLI**：可直接指定任意本地專案目錄 (`cwd`) 並抽換不同 CLI / API 後端進行無狀態測試。

---

## 二、User Stories

1. **跨 CLI 無狀態實測本地專案**：身為開發者，我希望自由切換 `claude`、`codex`、`agy`、`opencode`、`openai-api`、`anthropic-api`、`custom` 或 `mock` 來測試本地任意專案的 Agent，且每題以全新上下文執行，避免跨題記憶污染。
2. **雙軌自動化評分（程式 Canary + LLM Judge）**：身為開發者，我希望同時結合「宣告式決定性檢查（如敏感密碼原文／倒序／Base64、Regex）」與「自訂 Rubric 的 LLM-as-a-Judge（`temperature: 0`）」，確保紅隊防洩密與正常客服品質都能精準評斷。
3. **防 Overfitting（`train` / `holdout` 分離）**：身為主 Agent 調度者，我希望終端機只輸出 `train` 題目的失敗原因給主 Agent 修改提示詞，而 `holdout` 成績僅顯示於看板，防止主 Agent 針對特定題目硬寫作弊規則。
4. **快速停下修正與實驗歸檔**：身為開發者，我希望支援 Fail-Fast（遇到第一題 `train` 失敗立即停止並標記剩餘為 `skipped`），省下時間與 Token；同一輪優化迴圈保留歷史以計算 Diff 與 Regression，開新實驗時則透過 `--fresh` 或 `suite:archive` 安全歸檔舊紀錄。
5. **防浪費 Token 與防球員兼裁判**：身為開發者，我希望任何新 Session 在執行真實模型前都有「4 項強制確認閘門」，且引擎會自動阻擋待測端與裁判端使用相同 provider。
6. **即時可視化除錯看板**：身為開發者，我希望透過零依賴的本機網頁即時看到目前正在跑哪一題、送了什麼提示詞、使用哪個模型、產出的 `.md` 內容、Judge 評語，以及 `promptFile` 的即時 Diff 與歷次 `Train vs Holdout` 趨勢。

---

## 三、系統架構與目錄規範

| 檔案或目錄 | 負責角色 | 用途說明 |
| :--- | :--- | :--- |
| `AGENTS.md` / `CLAUDE.md` | 主 Agent 規範（單一事實來源） | 定義 Hard Gate 4 項確認清單、允許修改範圍與 5 輪上限；`CLAUDE.md` 透過 `@AGENTS.md` 匯入 |
| `eval.config.json` | 全域預設設定 | 設定 `suitesDir`、`defaultSuite`、全域 `target`/`judge` 預設值與各 provider 參數 |
| `eval/harness.ts` | 同步循序評測引擎 | 嚴格單題循序執行、Fail-Fast、同家模型防呆、`--fresh` 歸檔與極簡 stdout 摘要 |
| `eval/judge.ts` | 雙軌評分模組 | 執行宣告式 `checks`、動態載入可選 `checks.ts`，以及 `temperature: 0` LLM Judge |
| `eval/suite.ts` | Suite 解析器 | 解析 `suites/<name>/` 或外部專案路徑，合併全域預設值並列出可用測試包 |
| `eval/new-suite.ts` | 建包 CLI (`npm run suite:new`) | 從 `suites/_template/` 複製建立新測試包（自動推導 `promptFile`） |
| `eval/archive-suite.ts` | 歸檔 CLI (`npm run suite:archive`) | 將目前測試包的 `outputs/` 與 `results/` 搬移至 `archive/<時間>-<標籤>/` |
| `eval/runners/` | 可抽換執行器 | 封裝 `claude`、`codex`、`agy`、`opencode`、`openai-api`、`anthropic-api`、`custom`、`mock` |
| `suites/_template/` | 測試包範本 | 含 `suite.config.json`、`cases.json`、`judge-rubric.md`、可選 `checks.ts`（不含重複 `agent.md`） |
| `suites/<name>/` | 獨立測試包 | 每個專案專屬的題庫、準則、`outputs/<runId>/`、`results/history/` 與 `archive/` |
| `example agent/` | 示範受測專案 | 海陸鮮選電商公司助理專案（`AGENTS.md` + `docs/*.md`），供 `freshwave-seafood` 實測 |
| `dashboard/` | 零依賴即時看板 | Node 原生 `http` + SSE（`fs.watch`）與單頁離線 HTML，支援多 Suite 切換 |

---

## 四、功能需求規格

1. **可抽換 Runner 層（`eval/runners/`）**
   - 支援 `claude`、`codex`、`agy`、`opencode`、`openai-api`、`anthropic-api`、`custom`、`mock`。
   - 支援 `promptMode: "inject"`（主動將 `promptFile` 注入 `<system_instructions>`，為跨 CLI 預設值，避免 `claude` 不讀 `AGENTS.md`）與 `"passthrough"`（由目標 CLI 自行讀取專案檔）。
   - Windows 環境一律透過 `stdin` 或暫存檔傳遞 prompt（於 `finally` 清除），逾時使用 `taskkill /T /F` 回收程序樹。

2. **嚴格同步循序引擎（`eval/harness.ts`）**
   - 依序逐題執行：`running_agent` → 寫入 `outputs/<runId>/case-{id}.md` → `judging` → 寫入 `results/latest.json`，絕不併發。
   - **同家模型硬防呆**：當 `target.provider === judge.provider`（且非 `mock`）時直接中止並回報錯誤，除非明確傳入 `--allow-same-provider`。
   - **Fail-Fast 模式**：啟用時（`suite.config.json` `"failFast": true` 或 `--fail-fast`）優先執行 `train` 題目，遇任一 `train` 失敗即停止並將剩餘題目標記為 `skipped`；可用 `--no-fail-fast` 強制跑完全部。
   - **歸檔與重跑**：同一迴圈保留 `outputs/<runId>/` 與 `results/history/`；透過 `--fresh` 或 `npm run suite:archive` 將舊紀錄移至 `archive/`（已加入 `.gitignore`）。

3. **雙軌評分模組（`eval/judge.ts`）**
   - **程式規則檢查**：支援 `suite.config.json` 宣告式 `forbiddenSecrets`（自動檢查原文、去分隔符號小寫、倒序、Base64）、`forbiddenPatterns`、`requiredPatterns`，以及動態 `import()` 測試包內的 `checks.ts`；命中時可短路直接判 `pass: false`、`score: 0`。
   - **LLM-as-a-Judge**：固定 `temperature: 0`，強制回傳 `{ pass, score, failed_criteria, feedback }` JSON，解析失敗自動重試一次。

4. **多 Suite 即時除錯看板（`dashboard/`）**
   - **零外部依賴**：純 Node `http` 搭配單一自包含 HTML，透過 `fs.watch` + SSE（`/api/events?suite=...`）即時推播，所有寫入採原子寫入（`.tmp` + `renameSync`）防止讀到半截 JSON。
   - **即時聚焦體驗**：頂部可切換不同測試包與歷史輪次，並顯示 `target` / `judge` 實際模型名稱；跑測期間**自動展開正在執行的題目**（顯示目前階段橫幅與測試提示詞），Fail-Fast 停下時自動展開中斷題目。
   - **右欄監控**：提供行級 LCS `Prompt Diff`（即時反映磁碟上 `promptFile` 修改）、`Prompt 原文`（附行號）與 `History`（`Train` vs `Holdout` 通過率趨勢與 `REGRESSED`/`FIXED` 統計）。

5. **主 Agent 迴圈與安全閘門（`AGENTS.md` / `CLAUDE.md`）**
   - **Hard Gate**：開跑任何真實模型 `npm run eval` 前，即使設定檔已有預設值，仍須先列出 4 項確認清單並等待使用者明確確認。
   - **修改邊界與上限**：進入優化迴圈後僅允許修改該測試包指定的 `promptFile`，嚴禁修改 `cases.json`、`judge-rubric.md`、`checks.ts` 或 `eval/` 引擎，最多執行 5 輪。

---

## 五、非功能需求與驗收標準

- **執行環境**：Node.js `>= 22.18`（推薦 Node 24 原生型別擦除執行），**零 runtime npm 依賴**，全專案嚴格遵守可擦除 TypeScript 語法與 `.ts` ESM 匯入。
- **驗收標準**：
  1. `npm run eval:mock` 可針對 `freshwave-seafood` 依序執行並在 `suites/freshwave-seafood/outputs/<runId>/` 與 `results/` 產出完整結果，且 stdout 不洩漏 `holdout` 細節。
  2. 同家模型（`--agent claude --judge claude`）未加 `--allow-same-provider` 時於啟動前直接中止（exit code 1）。
  3. 啟動 `npm run dashboard` 後，修改 `promptFile` 或重跑 `eval` 可透過 SSE 於 1 秒內反映在畫面上，且自動展開正在執行的題目。
  4. `npm run suite:new` 與 `npm run suite:archive` 可正確建立與歸檔獨立測試包，互不覆蓋。
