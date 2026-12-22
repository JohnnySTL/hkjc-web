#!/usr/bin/env python3
"""
港彩及賽馬量化運算系統 — 網頁版後端伺服器 (Python 3 stdlib ThreadingHTTPServer)
提供靜態前端檔案、馬會官方實時數據更新及持久化 REST API：
  GET  /api/health
  GET  /api/version
  POST /api/config
  GET  /api/marksix
  POST /api/marksix/add
  POST /api/marksix/sync
  GET  /api/export/marksix.csv
  GET  /api/races
  POST /api/races/sync
  POST /api/odds/sync
  POST /api/races/custom
  POST /api/update/all
  POST /api/app/check-update
  POST /api/app/self-update
"""

import argparse
import csv
import io
import json
import mimetypes
import re
import threading
import urllib.request
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import urlparse

import updater

APP_VERSION = "2.1.0"

ROOT_DIR = Path(__file__).resolve().parent
DATA_DIR = ROOT_DIR / "data"
PUBLIC_DIR = ROOT_DIR / "public"
MARKSIX_FILE = DATA_DIR / "marksix.json"
MEETING_FILE = DATA_DIR / "meeting_latest.json"
FALLBACK_MEETING_FILE = DATA_DIR / "shatin_20261206.json"
CONFIG_FILE = DATA_DIR / "config.json"
FILE_LOCK = threading.Lock()


def read_json(path: Path):
    with FILE_LOCK:
        return json.loads(path.read_text(encoding="utf-8"))


def write_json(path: Path, data):
    with FILE_LOCK:
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(json.dumps(data, ensure_ascii=False, indent=2), encoding="utf-8")


def read_meeting():
    target = MEETING_FILE if MEETING_FILE.is_file() else FALLBACK_MEETING_FILE
    return read_json(target)


def read_config():
    default_cfg = {
        "autoUpdateOnStart": True,
        "updateUrl": "",
        "lastDataUpdate": "",
    }
    if not CONFIG_FILE.is_file():
        return default_cfg
    try:
        saved = read_json(CONFIG_FILE)
        default_cfg.update(saved)
    except Exception:
        pass
    return default_cfg


def normalize_download_url(url: str) -> str:
    """自動將 Google Drive 分享連結轉為直接下載 URL。"""
    u = url.strip()
    m = re.search(r"drive\.google\.com/file/d/([a-zA-Z0-9_-]+)", u)
    if m:
        return f"https://drive.google.com/uc?export=download&id={m.group(1)}"
    m2 = re.search(r"drive\.google\.com/open\?id=([a-zA-Z0-9_-]+)", u)
    if m2:
        return f"https://drive.google.com/uc?export=download&id={m2.group(1)}"
    return u


def compare_semver(a: str, b: str) -> int:
    def parts(v: str):
        nums = [int(x) for x in re.findall(r"\d+", v)]
        return (nums + [0, 0, 0])[:3]
    pa, pb = parts(a), parts(b)
    return (pa > pb) - (pa < pb)


def sync_marksix_online():
    """從香港賽馬會官方 GraphQL API 抓取最新六合彩結果並合併入本地數據庫。"""
    fresh = updater.fetch_marksix_latest(30)
    existing = read_json(MARKSIX_FILE)
    if not fresh:
        return 0, existing
    added, merged = updater.merge_marksix(existing, fresh)
    if added:
        write_json(MARKSIX_FILE, merged)
    return added, merged


def sync_races_online():
    """從香港賽馬會官網自動抓取最新一場賽事排位、騎練榜及近三季檔位統計。"""
    existing = read_meeting()
    meeting = updater.fetch_latest_meeting(existing)
    write_json(MEETING_FILE, meeting)
    return meeting


class HKJCWebHandler(BaseHTTPRequestHandler):
    def log_message(self, format, *args):
        print(f"[HKJC-Web] {self.address_string()} - {format % args}", flush=True)

    def _send_json(self, payload, status=200):
        body = json.dumps(payload, ensure_ascii=False).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(body)

    def _read_body_json(self):
        length = int(self.headers.get("Content-Length", "0"))
        if length <= 0 or length > 2_000_000:
            return {}
        raw = self.rfile.read(length)
        return json.loads(raw.decode("utf-8"))

    def do_GET(self):
        parsed = urlparse(self.path)
        path = parsed.path

        if path == "/api/health":
            return self._send_json({"ok": True, "service": "hkjc-quant-web", "version": APP_VERSION})

        if path == "/api/version":
            cfg = read_config()
            return self._send_json({
                "version": APP_VERSION,
                "runtime": "web",
                "autoUpdateOnStart": cfg["autoUpdateOnStart"],
                "updateUrl": cfg["updateUrl"],
                "lastDataUpdate": cfg["lastDataUpdate"],
            })

        if path == "/api/marksix":
            draws = read_json(MARKSIX_FILE)
            return self._send_json({"draws": draws, "count": len(draws)})

        if path == "/api/export/marksix.csv":
            draws = read_json(MARKSIX_FILE)
            buf = io.StringIO()
            writer = csv.writer(buf)
            writer.writerow(["DrawID", "Date", "N1", "N2", "N3", "N4", "N5", "N6", "Special"])
            for d in draws:
                writer.writerow([d["id"], d["date"], *d["nums"], d["sp"]])
            body = buf.getvalue().encode("utf-8-sig")
            self.send_response(200)
            self.send_header("Content-Type", "text/csv; charset=utf-8")
            self.send_header("Content-Disposition", 'attachment; filename="marksix_history.csv"')
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)
            return

        if path == "/api/races":
            return self._send_json(read_meeting())

        # Static file serving
        rel = "index.html" if path in ("/", "") else path.lstrip("/")
        target = (PUBLIC_DIR / rel).resolve()
        if not str(target).startswith(str(PUBLIC_DIR.resolve())) or not target.is_file():
            self.send_error(404, "Not Found")
            return
        mime, _ = mimetypes.guess_type(str(target))
        content = target.read_bytes()
        self.send_response(200)
        self.send_header("Content-Type", f"{mime or 'application/octet-stream'}; charset=utf-8")
        self.send_header("Content-Length", str(len(content)))
        self.end_headers()
        self.wfile.write(content)

    def do_POST(self):
        parsed = urlparse(self.path)
        path = parsed.path

        if path == "/api/config":
            try:
                body = self._read_body_json()
                cfg = read_config()
                if "autoUpdateOnStart" in body:
                    cfg["autoUpdateOnStart"] = bool(body["autoUpdateOnStart"])
                if "updateUrl" in body:
                    cfg["updateUrl"] = str(body["updateUrl"]).strip()
                write_json(CONFIG_FILE, cfg)
                return self._send_json({"ok": True, "config": cfg})
            except Exception as exc:
                return self._send_json({"ok": False, "error": str(exc)}, 400)

        if path == "/api/marksix/add":
            try:
                body = self._read_body_json()
                draw_id = str(body.get("id", "")).strip()
                date_str = str(body.get("date", "")).strip()
                nums = [int(x) for x in body.get("nums", [])]
                sp = int(body.get("sp", 0))
                uniq = set(nums + [sp])
                if not draw_id or not date_str or len(nums) != 6 or len(uniq) != 7 or any(x < 1 or x > 49 for x in uniq):
                    return self._send_json({"ok": False, "error": "號碼格式錯誤：必須為 6 個正碼 + 1 個特別號（1–49 不重複）。"}, 400)
                draws = read_json(MARKSIX_FILE)
                if any(d["id"] == draw_id for d in draws):
                    return self._send_json({"ok": False, "error": f"期數 {draw_id} 已存在。"}, 400)
                entry = {"id": draw_id, "date": date_str, "nums": sorted(nums), "sp": sp}
                draws.insert(0, entry)
                write_json(MARKSIX_FILE, draws)
                return self._send_json({"ok": True, "entry": entry, "draws": draws})
            except Exception as exc:
                return self._send_json({"ok": False, "error": str(exc)}, 400)

        if path == "/api/marksix/sync":
            try:
                added_count, draws = sync_marksix_online()
                latest_id = draws[0]["id"] if draws else "-"
                return self._send_json({
                    "ok": True,
                    "added": added_count,
                    "message": f"六合彩同步完成，新增 {added_count} 期（最新 {latest_id}）。" if added_count else f"六合彩已經係最新狀態（截至 {latest_id}）。",
                    "draws": draws,
                })
            except Exception as exc:
                return self._send_json({
                    "ok": False,
                    "error": f"未能連線馬會六合彩 API ({exc})",
                }, 200)

        if path == "/api/races/sync":
            try:
                meeting = sync_races_online()
                cfg = read_config()
                cfg["lastDataUpdate"] = updater.now_hkt_iso()
                write_json(CONFIG_FILE, cfg)
                return self._send_json({
                    "ok": True,
                    "meeting": meeting,
                    "message": f"已更新 {meeting['meetingDate']} {meeting['venue']} 全日 {len(meeting['races'])} 場排位、騎練榜及檔位統計！",
                })
            except Exception as exc:
                return self._send_json({
                    "ok": False,
                    "error": f"未能連線馬會排位表 ({exc})",
                }, 200)

        if path == "/api/odds/sync":
            meeting = read_meeting()
            if not meeting or not meeting.get("races"):
                return self._send_json({"ok": False, "error": "未有賽事排位資料，請先更新賽事排位。"}, 200)
            vc = meeting.get("venueCode") or ("HV" if "跑馬地" in str(meeting.get("venue", "")) else "ST")
            race_nos = [int(r["raceNo"]) for r in meeting["races"]]
            try:
                odds = updater.fetch_live_odds(meeting["meetingDate"], vc, race_nos)
            except Exception as exc:
                return self._send_json({"ok": False, "meeting": meeting, "racesWithOdds": 0,
                                        "error": f"未能連線馬會賠率 ({exc})"}, 200)
            if not odds:
                return self._send_json({"ok": False, "meeting": meeting, "racesWithOdds": 0,
                                        "error": "馬會暫未開出即時賠率（通常賽前一日下午先有），稍後再試。"}, 200)
            meeting["liveOdds"] = odds
            meeting["oddsUpdatedAt"] = updater.now_hkt_iso()
            write_json(MEETING_FILE, meeting)
            return self._send_json({
                "ok": True, "meeting": meeting, "racesWithOdds": len(odds),
                "message": f"已刷新 {meeting['meetingDate']} {meeting['venue']} 共 {len(odds)} 場即時賠率（{meeting['oddsUpdatedAt']}）。",
            })

        if path == "/api/update/all":
            ms_res = {"ok": False, "added": 0, "draws": read_json(MARKSIX_FILE)}
            hr_res = {"ok": False, "meeting": read_meeting()}
            msgs = []
            try:
                added_count, draws = sync_marksix_online()
                ms_res = {"ok": True, "added": added_count, "draws": draws}
                msgs.append(f"六合彩+{added_count}期(最新 {draws[0]['id']})" if added_count else f"六合彩最新({draws[0]['id']})")
            except Exception as exc:
                ms_res["error"] = str(exc)
                msgs.append("六合彩暫未能連線")

            try:
                meeting = sync_races_online()
                hr_res = {"ok": True, "meeting": meeting}
                msgs.append(f"賽事 {meeting['meetingDate']} {meeting['venue']} {len(meeting['races'])}場")
            except Exception as exc:
                hr_res["error"] = str(exc)
                msgs.append("排位表暫未能連線")

            ts = updater.now_hkt_iso()
            cfg = read_config()
            cfg["lastDataUpdate"] = ts
            write_json(CONFIG_FILE, cfg)
            return self._send_json({
                "ok": ms_res["ok"] or hr_res["ok"],
                "updatedAt": ts,
                "marksix": ms_res,
                "racing": hr_res,
                "message": "同步完成：" + " · ".join(msgs),
            })

        if path == "/api/app/check-update":
            try:
                body = self._read_body_json()
                cfg = read_config()
                raw_url = str(body.get("updateUrl") or cfg.get("updateUrl") or "").strip()
                if not raw_url:
                    return self._send_json({"ok": False, "error": "尚未設定 version.json 更新網址。"})
                url = normalize_download_url(raw_url)
                manifest = json.loads(updater.http_get_text(url, timeout=12))
                latest = str(manifest.get("version") or "").strip()
                if not latest:
                    return self._send_json({"ok": False, "error": "更新清單缺少 version 欄位。"})
                has_update = compare_semver(latest, APP_VERSION) > 0
                return self._send_json({
                    "ok": True,
                    "currentVersion": APP_VERSION,
                    "latestVersion": latest,
                    "hasUpdate": has_update,
                    "releaseDate": manifest.get("releaseDate", ""),
                    "notes": manifest.get("notes", ""),
                    "downloadUrl": normalize_download_url(str(manifest.get("downloadUrl", ""))),
                    "sha256": manifest.get("sha256", ""),
                })
            except Exception as exc:
                return self._send_json({"ok": False, "error": f"讀取更新清單失敗 ({exc})"})

        if path == "/api/app/self-update":
            return self._send_json({
                "ok": False,
                "error": "目前為網頁伺服器模式；自動替換 .exe 功能請於 Windows 執行 HKJCQuant.exe 使用。",
            })

        if path == "/api/races/custom":
            try:
                body = self._read_body_json()
                runners = body.get("runners", [])
                if len(runners) < 3:
                    return self._send_json({"ok": False, "error": "最少需要 3 匹馬。"}, 400)
                meeting = read_meeting()
                new_no = max((r["raceNo"] for r in meeting["races"]), default=0) + 1
                race = {
                    "raceNo": new_no,
                    "name": str(body.get("name", "自訂讓賽")).strip() or "自訂讓賽",
                    "time": "自訂",
                    "surface": str(body.get("surface", "草地")),
                    "course": str(body.get("course", "C+3 賽道")),
                    "distance": int(body.get("distance", 1200)),
                    "classNum": int(body.get("classNum", 4)),
                    "className": str(body.get("className", "第四班")),
                    "ratingRange": "自訂",
                    "prize": 1170000,
                    "drawKey": str(body.get("drawKey", "TURF_C3_1200")),
                    "stdTime": float(body.get("stdTime", 69.25)),
                    "runners": runners,
                }
                meeting["races"].append(race)
                write_json(MEETING_FILE, meeting)
                return self._send_json({"ok": True, "race": race, "meeting": meeting})
            except Exception as exc:
                return self._send_json({"ok": False, "error": str(exc)}, 400)

        self.send_error(404, "Unknown API endpoint")


def main():
    parser = argparse.ArgumentParser(description="HKJC Mark Six & Horse Racing Web Server")
    parser.add_argument("--host", default="0.0.0.0")
    parser.add_argument("--port", type=int, default=3000)
    args = parser.parse_args()
    server = ThreadingHTTPServer((args.host, args.port), HKJCWebHandler)
    print(f"[HKJC-Web] v{APP_VERSION} running on http://{args.host}:{args.port}", flush=True)
    server.serve_forever()


if __name__ == "__main__":
    main()
