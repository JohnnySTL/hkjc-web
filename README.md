# 港彩及賽馬量化運算系統 (HKJC Quant) v2.1.0

兩個分頁：
1. **六合彩**：讀取馬會官方歷史攪珠結果做統計分析（注意：六合彩係完全隨機，任何預測都只係娛樂）。
2. **賽馬**：自動抓取馬會排位表、騎師/練馬師榜、檔位統計及**即時獨贏/位置賠率**，用 Benter 模型 + 市場賠率融合計算每匹馬勝出/上名機會，並提供「跟買提示」。

## 網頁版 (Python)
```bash
python3 server.py --port 3000
```
打開 http://localhost:3000

## Windows 桌面版 (Go，零依賴)
```bash
CGO_ENABLED=0 GOOS=windows GOARCH=amd64 go build -ldflags="-s -w" -o dist/HKJCQuant.exe .
```
- 數據存放喺 exe 旁邊嘅 `HKJCQuant_data/`
- 自我更新：喺程式「版本 → 更新設定」貼上 `version.json` 的網址（支援 Google Drive / GitHub Release 連結）

## 主要 API
| Method | Path | 用途 |
|---|---|---|
| GET | /api/marksix | 六合彩歷史 |
| GET | /api/races | 最新賽事 |
| POST | /api/update/all | 一鍵更新六合彩 + 賽事 + 賠率 |
| POST | /api/odds/sync | 刷新即時賠率 |

> ⚠️ 本程式只作研究及娛樂用途，不保證任何投注結果。請量力而為。
