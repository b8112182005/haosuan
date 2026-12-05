# AGENTS.md

給在這個 repo 工作的 coding agent（Codex 等）。

- 專案規則全部在 `CLAUDE.md`，先讀完再動手，那份的規則一律適用。
- 目前的待辦在 `docs/CODEX_TASKS.md`；每一條問題的根因與建議修法在 `docs/qa/2026-11-sim-test/verified.json`。
- 驗證指令：`npm run lint && npm run typecheck && npm test && npm run build:app`。改到提醒、返回鍵、通知之後再跑 `npm run qa:native`（要 playwright）。
- 不要動 `android/*.jks`、`android/keystore.properties`；不要手改 `src/data/*.json`。
