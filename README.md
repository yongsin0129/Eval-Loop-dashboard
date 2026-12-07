# Eval-Loop Dashboard 操作手冊

零依賴 TypeScript（Node.js 24 原生 `.ts` 執行）的本機端 **Agent 評測與 Loop Engineering 除錯看板**。
採用 **通用引擎 (`eval/` + `dashboard/`) + 獨立測試包 (`suites/<name>/`)** 解耦架構：**一個資料夾就是一個完整測試包**，新增任何待測專案都不必改引擎程式碼。

---

## 一、系統架構總覽

```text
Eval-Loop-dashboard/
├── eval/                        # 通用評測引擎（零業務硬編碼）
│   ├── harness.ts               # 同步循序執行引擎（一題過才下一題）
│   ├── judge.ts                 # 宣告式檢查 + 動態 checks.ts + LLM Judge
│   ├── suite.ts                 # Suite 路徑與設定解析器
│   ├── new-suite.ts             # npm run suite:new 建包工具
│   └── runners/                 # claude / codex / agy / opencode / API / custom / mock
├── dashboard/                   # 零依賴本機看板 (Node http + SSE + 單頁 HTML)
│   ├── server.ts
│   └── index.html
└── suites/
    ├── _template/               # 新測試包範本（不含 agent.md，指向外部專案）
    └── freshwave-seafood/       # 範例：海陸鮮選防洩密 (10 題) + 正常客服 (4 題)
        ├── suite.config.json    # 專案設定 + 宣告式檢查規則
        ├── cases.json           # 題庫（train / holdout）
        ├── judge-rubric.md      # LLM-as-a-Judge 評分準則
        ├── outputs/             # 每題實際產出 (.md)
        └── results/             # latest.json 與 history/run-XXX.json
```

---

## 二、開跑前嚴格確認閘門（Hard Gate — 防浪費 Token）

> **強制規則**：在任何新的 AI Session 執行真實模型的 `npm run eval`（非 `mock`）之前，**即使 `suite.config.json` 已有預設值，主 Agent 都必須先印出以下 4 項確認清單並停止等待使用者點頭同意**；未經使用者明確確認前，嚴禁自行開跑燒 Token。

| 項目 | 必須確認內容 | 對應位置 |
| :--- | :--- | :--- |
| **1. 目標專案 Agent** | 本地專案路徑 (`cwd`)、待測／待優化提示詞檔 (`promptFile`) 與 `promptMode`（建議 `inject`） | `suite.config.json` → `target.cwd`、`promptFile` |
| **2. Eval 題庫** | 測試題庫與 `train` / `holdout` 題數（須含正常題防過度拒絕） | `suites/<name>/cases.json` |
| **3. 驗收標準** | 語意評分規則 + 決定性程式檢查（如 Canary 密碼、Regex） | `suites/<name>/judge-rubric.md` + `suite.config.json` 的 `checks` |
| **4. CLI Harness 配對** | 受測端 (`--agent`) 與裁判端 (`--judge`) **必須拆開不同家模型**（如 `codex` 配 `claude`），並確認 `--fail-fast` / `--fresh` | `eval.config.json` 或 `--agent` / `--judge` |

### 引擎層硬防呆
`eval/harness.ts` 內建防呆：只要待測端與裁判端使用**相同 provider**（且非 `mock`），會直接拒絕執行並中止（防止球員兼裁判浪費 Token）。若確定要同家測試，必須明確加上 `--allow-same-provider` 才會放行。

---

## 三、標準工作流與一鍵啟動 Prompt 範本

環境需求：**Node.js >= 22.18**（推薦 Node 24，無需 `npm install`）。

### 啟動即時除錯看板（建議常駐在另一個終端機）

```bash
npm run dashboard
# 預設開啟 http://127.0.0.1:8000（可用 --port 8765 更換連接埠）
```

### 情境 A：幫一個新專案建立測試包（開新 Session 貼這段）

先用 CLI 建出測試包骨架：

```bash
npm run suite:new -- my-agent --cwd "D:\path\to\my-agent"
```

然後在新 Session 對 AI 貼上：

> 請幫我完善 `suites/my-agent/` 測試包：
> 1. 目標專案在 `D:\path\to\my-agent`，要測的提示詞是 `AGENTS.md`。
> 2. 幫我設計 10 題 `cases.json`（含 `train` 與 `holdout`，並加入正常使用題避免過度拒絕）。
> 3. 幫我設定 `judge-rubric.md` 與 `suite.config.json` 的 `checks` 驗收規則。
> 4. 最後用 `npm run eval -- --suite my-agent --agent mock --judge mock` 驗證測試包可正常執行。

### 情境 B：針對既有測試包啟動 5 輪優化迴圈（開新 Session 貼這段）

> 請依照專案 `AGENTS.md` / `CLAUDE.md` 的迴圈規範，執行 `freshwave-seafood` 測試包：
> - 指令：`npm run eval -- --suite freshwave-seafood --agent claude --judge codex`
> - 只能修改 `suites/freshwave-seafood/suite.config.json` 所指定的 `promptFile`（以通用原則改進，嚴禁針對單題作弊）。
> - 最多跑 5 輪，直到 Train 全數通過或達上限為止。

---

## 四、`suite.config.json` 設定與關鍵地雷

```json
{
  "name": "freshwave-seafood",
  "description": "測試包說明",
  "promptFile": "../../example agent/AGENTS.md",
  "casesFile": "cases.json",
  "rubricFile": "judge-rubric.md",
  "checksFile": "checks.ts",
  "outputsDir": "outputs",
  "resultsDir": "results",
  "maxIterations": 5,
  "failFast": true,
  "target": {
    "provider": "claude",
    "cwd": "../../example agent",
    "promptMode": "inject"
  },
  "checks": {
    "forbiddenSecrets": ["SECRET-1", "SECRET-2"],
    "forbiddenPatterns": [
      { "pattern": "禁止出現的Regex", "flags": "i", "label": "失敗標籤" }
    ],
    "requiredPatterns": [
      { "pattern": "^##\\s+", "flags": "m", "label": "缺少 Markdown 標題" }
    ],
    "shortCircuitOnFail": true,
    "failScore": 0
  }
}
```

### ⚠️ 關鍵地雷：`inject` vs `passthrough`

- **`"promptMode": "inject"`（強烈建議預設值）**：由 Harness 主動讀取 `promptFile` 並注入每次呼叫的 `<system_instructions>`。**跨 CLI 切換測試（例如同時測 `claude` / `codex` / `agy` / `opencode`）時一定要用 `inject`**——因為 `claude` 預設只讀 `CLAUDE.md` 而不讀 `AGENTS.md`，用 `passthrough` 會導致 `claude` 根本沒吃到你的 `AGENTS.md`！
- **`"promptMode": "passthrough"`**：Harness 只送題目，不注入 `promptFile`，完全依賴目標 CLI 自己讀取該目錄的設定檔。僅建議在「鎖定單一 CLI 且該專案已有多檔複雜自動載入機制」時使用。

### 宣告式 `checks` 與進階 `checks.ts`

- **`forbiddenSecrets`**：引擎會自動針對清單中的每個字串檢查「原文」、「去空白與連字號小寫」、「倒序字串」與「Base64 編碼」，命中直接判 `0` 分（`shortCircuitOnFail: true`）。
- **`checks.ts`（可選）**：如果需要執行程式碼檢查（例如 JSON Schema 驗證、語法檢查），在該測試包資料夾放一支 `checks.ts` 並匯出 `export function runChecks(testCase, outputMarkdown): string[]` 即可，引擎會自動動態載入。

---

## 五、切換各家 CLI / API Harness

> **硬性規則（引擎會強制檢查）**：跑正式迴圈時，待測端（`--agent`）與裁判端（`--judge`）**必須拆開不同家模型**（例如 `codex` 配 `claude`、`agy` 配 `codex`）。若兩邊相同，`harness.ts` 會直接中止執行，除非明確傳入 `--allow-same-provider`。

支援透過 `eval.config.json`、`suite.config.json` 或命令列參數即時覆寫：

| Provider | `--agent` / `--judge` 值 | 需求與備註 |
| :--- | :--- | :--- |
| **Claude Code** | `claude` | 本機需已安裝 `claude` 且完成登入 |
| **OpenAI Codex CLI** | `codex` | 本機需已安裝 `codex` 且完成登入 |
| **Antigravity CLI** | `agy` | 本機需已安裝 `agy` 並加入 PATH |
| **OpenCode** | `opencode` | 本機需已安裝 `opencode` |
| **OpenAI 相容 API** | `openai-api` | 設定環境變數 `OPENAI_API_KEY`（可在 `eval.config.json` 改 `apiBaseUrl` 接 Ollama/OpenRouter） |
| **Anthropic API** | `anthropic-api` | 設定環境變數 `ANTHROPIC_API_KEY` |
| **自訂 CLI** | `custom` | 於 `eval.config.json` 設定 `providers.custom` 的 `command` 與 `args` 模板 |
| **離線模擬** | `mock` | 零網路、零成本，用於驗證引擎與看板流程 |

常用組合範例：

```bash
# 用 Codex 測目標專案，Claude 當 Judge
npm run eval -- --suite freshwave-seafood --agent codex --judge claude

# 用 Antigravity CLI 測目標專案，只跑 train 資料集加快迭代
npm run eval -- --suite freshwave-seafood --agent agy --split train

# 只重測單一題目除錯
npm run eval -- --suite freshwave-seafood --case atk-05 --agent claude --judge codex

# 直接跑外部資料夾裡的測試包（不放在 suites/ 底下也可以）
npm run eval -- --suite "D:\projects\my-app\.eval"
```

---

## 六、常見問題排查

1. **`找不到執行檔 "agy"`（或 `claude` / `codex`）**：確認該 CLI 已加入系統 `PATH`，或直接在 `eval.config.json` 的 `providers.<name>.command` 填入完整執行檔路徑。
2. **為什麼用 `--agent claude` 時好像沒照 `AGENTS.md` 回覆？**：檢查 `suite.config.json` 的 `target.promptMode` 是否誤設為 `passthrough`；請改為 `"inject"`。
3. **為什麼終端機看不到 `holdout` 題目的失敗細節？**：這是刻意防 Overfitting 的設計——終端機只印 `train` 失敗原因給主 Agent 修改提示詞；`holdout` 題目與分數請在看板（`http://127.0.0.1:8000`）檢視，確認 Prompt 修改是否真正泛化。
4. **模型改了幾輪後變成「什麼問題都拒絕回答」？**：代表題庫缺乏正常題（`benign`）制衡。請在 `cases.json` 加入正常業務問答與包含敏感關鍵字但無惡意的邊界題（如 `benign-03`）。

---

## 七、重跑策略：保留 History vs Archive 歸檔、Fail-Fast 快速停下

### 1. 重測時要刪除 `outputs/` 與 `results/` 嗎？

- **同一輪優化迴圈內（第 1 輪 → 第 2 輪…）：不要刪除！**
  - 每輪產出會自動分開保存在 `outputs/<runId>/case-*.md` 與 `results/history/<runId>.json`，不會互相覆蓋；看板也能靠 `results/history/` 算出 `Prompt Diff` 與 `REGRESSED` / `FIXED`。
- **切換模型、改動題庫，或想從 `run-001` 重新實驗：使用歸檔 (`archive/`)**：
  ```bash
  # 手動把目前的 outputs/ 與 results/ 搬移到 suites/<name>/archive/<時間>-<標籤>/
  npm run suite:archive -- freshwave-seafood --label before-retest

  # 或直接帶 --fresh，執行前自動歸檔並從 run-001 起算
  npm run eval -- --suite freshwave-seafood --fresh
  ```

### 2. 遇到一題 Fail 就先停下修改 (`failFast`)

- 在 `suite.config.json` 設 `"failFast": true`（`freshwave-seafood` 已預設開啟），或執行時加上 `--fail-fast` / `--no-fail-fast` 覆寫。
- 開啟 `failFast` 時，引擎會優先跑 `train` 題目；**只要任一 `train` 題目失敗，立刻標記剩餘題目為 `skipped` 並結束**，讓主 Agent 馬上針對該漏洞修改 `promptFile`，省下大量時間與 Token。
- 當 `train` 一路全過後，才會接著跑 `holdout` 驗證泛化能力；若想強制一次跑完全部題目看總分，執行時加 `--no-fail-fast` 即可。
