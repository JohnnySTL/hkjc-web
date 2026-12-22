#!/usr/bin/env python3
"""
港彩及賽馬量化運算系統 — 官方實時數據自動更新模組
支援：
  1. 六合彩最新開獎（香港賽馬會官方 GraphQL API）
  2. 最新一場賽馬排位表（自動偵測下次賽事日期、沙田/跑馬地及全部場次）
  3. 騎師榜 & 練馬師榜（馬會官方今季實時數據）
  4. 近三季檔位統計（馬會官方按場次途程跑道統計）
"""

from __future__ import annotations

import gzip
import html as html_lib
import json
import re
import urllib.request
from datetime import datetime, timezone, timedelta
from pathlib import Path
from typing import Any

HKT = timezone(timedelta(hours=8))

DEFAULT_HEADERS = {
    "User-Agent": (
        "Mozilla/5.0 (Windows NT 10.0; Win64; x64) "
        "AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36"
    ),
    "Accept-Language": "zh-HK,zh;q=0.9,en;q=0.8",
    "Accept-Encoding": "gzip",
}

HKJC_GRAPHQL_URL = "https://info.cld.hkjc.com/graphql/base/"

MARKSIX_GQL_QUERY = """fragment lotteryDrawsFragment on LotteryDraw {
  id
  year
  no
  openDate
  closeDate
  drawDate
  status
  snowballCode
  snowballName_en
  snowballName_ch
  lotteryPool {
    sell
    status
    totalInvestment
    jackpot
    unitBet
    estimatedPrize
    derivedFirstPrizeDiv
    lotteryPrizes {
      type
      winningUnit
      dividend
    }
  }
  drawResult {
    drawnNo
    xDrawnNo
  }
}

query marksixResult($lastNDraw: Int, $startDate: String, $endDate: String, $drawType: LotteryDrawType) {
  lotteryDraws(
    lastNDraw: $lastNDraw
    startDate: $startDate
    endDate: $endDate
    drawType: $drawType
  ) {
    ...lotteryDrawsFragment
  }
}"""

RACING_ODDS_GQL_QUERY = """query racing($date: String, $venueCode: String, $oddsTypes: [OddsType], $raceNo: Int) {
  raceMeetings(date: $date, venueCode: $venueCode) {
    pmPools(oddsTypes: $oddsTypes, raceNo: $raceNo) {
      id
      status
      sellStatus
      oddsType
      lastUpdateTime
      guarantee
      minTicketCost
      name_en
      name_ch
      leg {
        number
        races
      }
      cWinSelections {
        composite
        name_ch
        name_en
        starters
      }
      oddsNodes {
        combString
        oddsValue
        hotFavourite
        oddsDropValue
        bankerOdds {
          combString
          oddsValue
        }
      }
    }
  }
}"""

# 香港賽馬標準時間（秒）參考表 (venue_code, is_awt, distance) -> seconds
STANDARD_TIMES: dict[tuple[str, bool, int], float] = {
    ("ST", False, 1000): 56.55,
    ("ST", False, 1200): 69.25,
    ("ST", False, 1400): 81.90,
    ("ST", False, 1600): 94.75,
    ("ST", False, 1800): 107.60,
    ("ST", False, 2000): 121.65,
    ("ST", False, 2400): 147.80,
    ("ST", True, 1200): 68.85,
    ("ST", True, 1650): 98.75,
    ("ST", True, 1800): 108.90,
    ("HV", False, 1000): 57.05,
    ("HV", False, 1200): 69.85,
    ("HV", False, 1650): 100.10,
    ("HV", False, 1800): 109.65,
    ("HV", False, 2200): 136.85,
}

CLASS_MAP = {
    "第一班": 1,
    "第二班": 2,
    "第三班": 3,
    "第四班": 4,
    "第五班": 5,
    "一級賽": 1,
    "二級賽": 1,
    "三級賽": 1,
    "四歲": 1,
    "新馬賽": 4,
}


def now_hkt_iso() -> str:
    return datetime.now(HKT).strftime("%Y-%m-%d %H:%M:%S HKT")


def http_get_text(url: str, timeout: int = 15) -> str:
    req = urllib.request.Request(url, headers=DEFAULT_HEADERS)
    with urllib.request.urlopen(req, timeout=timeout) as resp:
        raw = resp.read()
        if resp.headers.get("Content-Encoding") == "gzip" or raw[:2] == b"\x1f\x8b":
            raw = gzip.decompress(raw)
        return raw.decode("utf-8", errors="ignore")


def http_post_json(url: str, payload: dict[str, Any], timeout: int = 15) -> dict[str, Any]:
    headers = dict(DEFAULT_HEADERS)
    headers["Content-Type"] = "application/json"
    data = json.dumps(payload).encode("utf-8")
    req = urllib.request.Request(url, data=data, headers=headers)
    with urllib.request.urlopen(req, timeout=timeout) as resp:
        raw = resp.read()
        if resp.headers.get("Content-Encoding") == "gzip" or raw[:2] == b"\x1f\x8b":
            raw = gzip.decompress(raw)
        return json.loads(raw.decode("utf-8", errors="ignore"))


def strip_tags(s: str) -> str:
    txt = re.sub(r"<[^>]+>", " ", s)
    txt = html_lib.unescape(txt)
    return re.sub(r"\s+", " ", txt).strip()


def parse_int(s: str, default: int | None = 0) -> int | None:
    m = re.search(r"-?\d+", s.replace(",", ""))
    return int(m.group(0)) if m else default


def fetch_marksix_latest(last_n: int = 30) -> list[dict[str, Any]]:
    """從香港賽馬會官方 GraphQL API 抓取最新六合彩結果。"""
    resp = http_post_json(
        HKJC_GRAPHQL_URL,
        {
            "operationName": "marksixResult",
            "variables": {
                "lastNDraw": last_n,
                "startDate": None,
                "endDate": None,
                "drawType": "All",
            },
            "query": MARKSIX_GQL_QUERY,
        },
        timeout=15,
    )
    draws_raw = (resp.get("data") or {}).get("lotteryDraws") or []
    out: list[dict[str, Any]] = []
    for d in draws_raw:
        res = d.get("drawResult") or {}
        nums = [int(x) for x in (res.get("drawnNo") or [])]
        sp = res.get("xDrawnNo")
        if len(nums) != 6 or sp is None:
            continue
        yr = str(d.get("year") or "")[-2:]
        no = int(d.get("no") or 0)
        draw_id = f"{yr}/{no:03d}"
        date_raw = str(d.get("drawDate") or "")
        date_str = date_raw[:10] if len(date_raw) >= 10 else date_raw
        out.append({
            "id": draw_id,
            "date": date_str,
            "nums": sorted(nums),
            "sp": int(sp),
        })
    return out


def merge_marksix(existing: list[dict[str, Any]], fresh: list[dict[str, Any]]) -> tuple[int, list[dict[str, Any]]]:
    by_id = {d["id"]: d for d in existing}
    added = 0
    for d in fresh:
        if d["id"] not in by_id:
            by_id[d["id"]] = d
            added += 1
    merged = sorted(by_id.values(), key=lambda x: (x["date"], x["id"]), reverse=True)
    return added, merged


def fetch_ranking(url: str) -> dict[str, dict[str, Any]]:
    """解析馬會官方騎師榜或練馬師榜 HTML。"""
    page = http_get_text(url, timeout=15)
    stats: dict[str, dict[str, Any]] = {}
    for m in re.finditer(r"<tr[^>]*>(.*?)</tr>", page, re.S):
        cols = [strip_tags(c) for c in re.findall(r"<t[hd][^>]*>(.*?)</t[hd]>", m.group(1), re.S)]
        if len(cols) < 8:
            continue
        name = cols[0].strip()
        if not name or name in ("騎師", "練馬師", "總計"):
            continue
        w = parse_int(cols[1], None)
        p2 = parse_int(cols[2], None)
        p3 = parse_int(cols[3], None)
        runs = parse_int(cols[6], None)
        stakes = parse_int(cols[7], 0) or 0
        if w is None or p2 is None or p3 is None or runs is None:
            continue
        stats[name] = {"w": w, "p2": p2, "p3": p3, "runs": runs, "stakes": stakes}
    return stats


def fetch_draw_stats(venue_zh: str) -> dict[int, dict[str, Any]]:
    """解析馬會官方檔位統計頁面，按場次編號 (1..N) 回傳檔位勝率及上名率。"""
    page = http_get_text("https://racing.hkjc.com/zh-hk/local/information/draw", timeout=15)
    by_race: dict[int, dict[str, Any]] = {}
    for m in re.finditer(r"<table[^>]*>(.*?)</table>", page, re.S):
        tbl = m.group(1)
        if "檔位" not in tbl or "勝出率" not in tbl:
            continue
        rows = re.findall(r"<tr[^>]*>(.*?)</tr>", tbl, re.S)
        if len(rows) < 4:
            continue
        r0 = strip_tags(rows[0])
        rm = re.search(r"第\s*(\d+)\s*場", r0)
        if not rm:
            continue
        race_no = int(rm.group(1))
        label = re.sub(r"第\s*\d+\s*場", "", r0).strip()
        label = f"{venue_zh} {label} (近三季)".strip()
        draws: dict[str, dict[str, int]] = {}
        fav_win, fav_place = 28, 60
        for row_html in rows[1:]:
            cols = [strip_tags(c) for c in re.findall(r"<t[hd][^>]*>(.*?)</t[hd]>", row_html, re.S)]
            if not cols:
                continue
            if "大熱門" in cols[0]:
                joined = " ".join(cols)
                mw = re.search(r"勝出率\s*(\d+)", joined)
                mp = re.search(r"上名率\s*(\d+)", joined)
                if mw:
                    fav_win = int(mw.group(1))
                if mp:
                    fav_place = int(mp.group(1))
            elif cols[0].isdigit() and len(cols) >= 9:
                d_no = cols[0]
                win_pct = parse_int(cols[6], 8) or 0
                place_pct = parse_int(cols[8], 24) or 0
                draws[d_no] = {"win": win_pct, "place": place_pct}
        if draws:
            by_race[race_no] = {
                "label": label,
                "favWin": fav_win,
                "favPlace": fav_place,
                "draws": draws,
            }
    return by_race


def _parse_racecard_html(page: str, fallback_race_no: int, venue_code: str) -> dict[str, Any] | None:
    # Header metadata
    hdr_m = re.search(r'<div class="f_fs13"[^>]*>(.*?)</div>', page, re.S)
    hdr_txt = strip_tags(hdr_m.group(1)) if hdr_m else ""

    race_no = fallback_race_no
    nm = re.search(r"第\s*(\d+)\s*場\s*-\s*([^\d]+?)(?=\s*20\d{2}年)", hdr_txt)
    if nm:
        race_no = int(nm.group(1))
        race_name = nm.group(2).strip()
    else:
        race_name = f"第 {race_no} 場"

    date_m = re.search(r"(\d{4})年(\d{1,2})月(\d{1,2})日", hdr_txt)
    meeting_date = (
        f"{int(date_m.group(1)):04d}-{int(date_m.group(2)):02d}-{int(date_m.group(3)):02d}"
        if date_m
        else ""
    )
    dow_m = re.search(r"(星期[一二三四五六日])", hdr_txt)
    day_of_week = dow_m.group(1) if dow_m else ""
    venue_zh = "跑馬地" if ("跑馬地" in hdr_txt or venue_code == "HV") else "沙田"
    time_m = re.search(r"\b(\d{1,2}:\d{2})\b", hdr_txt)
    race_time = time_m.group(1) if time_m else ""

    is_awt = "全天候" in hdr_txt or "泥地" in hdr_txt
    surface = "全天候跑道" if is_awt else "草地"
    course_m = re.search(r'"([^"]+)"\s*賽道', hdr_txt)
    course = f"{course_m.group(1)} 賽道" if course_m else ("泥地" if is_awt else "草地")

    dist_m = re.search(r"(\d{3,4})\s*米", hdr_txt)
    distance = int(dist_m.group(1)) if dist_m else 1200

    prize_m = re.search(r"獎金[:：]?\s*\$?([\d,]+)", hdr_txt)
    prize = int(prize_m.group(1).replace(",", "")) if prize_m else 1170000

    rtg_m = re.search(r"評分[:：]?\s*([0-9+\-]+)", hdr_txt)
    rating_range = rtg_m.group(1) if rtg_m else "-"

    cls_name = "第四班"
    cls_num = 4
    for cname, cnum in CLASS_MAP.items():
        if cname in hdr_txt:
            cls_name = cname
            cls_num = cnum
            break

    tbl_m = re.search(r'<table[^>]*id="racecardlist"[^>]*>(.*?)</table>', page, re.S)
    if not tbl_m:
        return None
    rows = re.findall(r"<tr[^>]*>(.*?)</tr>", tbl_m.group(1), re.S)

    # Map column header indices dynamically
    header_idx: dict[str, int] = {}
    start_row = 0
    for idx, r in enumerate(rows):
        cols = [strip_tags(c) for c in re.findall(r"<t[hd][^>]*>(.*?)</t[hd]>", r, re.S)]
        if "馬匹編號" in cols and "馬名" in cols:
            for ci, cname in enumerate(cols):
                header_idx[cname] = ci
            start_row = idx + 1
            break

    def col_val(cols: list[str], key: str, fallback_idx: int) -> str:
        ci = header_idx.get(key, fallback_idx)
        return cols[ci].strip() if ci < len(cols) else ""

    runners: list[dict[str, Any]] = []
    for r in rows[start_row:]:
        cols = [strip_tags(c) for c in re.findall(r"<t[hd][^>]*>(.*?)</t[hd]>", r, re.S)]
        if len(cols) < 12:
            continue
        no_str = col_val(cols, "馬匹編號", 0)
        if not no_str.isdigit():
            continue
        name = col_val(cols, "馬名", 3)
        if not name:
            continue

        jockey_raw = col_val(cols, "騎師", 6)
        claim = 0
        cm = re.search(r"\((-\d+)\)", jockey_raw)
        if cm:
            claim = abs(int(cm.group(1)))
            jockey = re.sub(r"\([^)]*\)", "", jockey_raw).strip()
        else:
            jockey = jockey_raw

        rtg_delta_s = col_val(cols, "評分+/-", 12)
        hw_delta_s = col_val(cols, "排位體重+/-", 14)
        days_s = col_val(cols, "上賽距今日數", 21)
        priority_s = col_val(cols, "優先參賽次序", 20)

        runners.append({
            "no": int(no_str),
            "name": name,
            "brand": col_val(cols, "烙號", 4),
            "form": col_val(cols, "6次近績", 1) or "-",
            "wt": parse_int(col_val(cols, "負磅", 5), 125) or 125,
            "jockey": jockey,
            "claim": claim,
            "draw": parse_int(col_val(cols, "檔位", 8), 1) or 1,
            "trainer": col_val(cols, "練馬師", 9),
            "rtg": parse_int(col_val(cols, "評分", 11), 52) or 52,
            "rtgDelta": parse_int(rtg_delta_s, None),
            "horseWt": parse_int(col_val(cols, "排位體重", 13), 1100) or 1100,
            "horseWtDelta": parse_int(hw_delta_s, None),
            "bestTime": col_val(cols, "最佳時間", 15).replace("-", "").strip(),
            "age": parse_int(col_val(cols, "馬齡", 16), 4) or 4,
            "stakes": parse_int(col_val(cols, "今季獎金", 19), 0) or 0,
            "ace": "+" in priority_s,
            "days": parse_int(days_s, None),
            "gear": col_val(cols, "配備", 22).replace("---", "").strip(),
        })

    if not runners:
        return None

    std_time = STANDARD_TIMES.get((venue_code, is_awt, distance))
    if std_time is None:
        std_time = round(distance * 0.0585, 2)

    return {
        "meetingDate": meeting_date,
        "dayOfWeek": day_of_week,
        "venue": venue_zh,
        "venueCode": venue_code,
        "race": {
            "raceNo": race_no,
            "name": race_name,
            "time": race_time,
            "surface": surface,
            "course": course,
            "distance": distance,
            "classNum": cls_num,
            "className": cls_name,
            "ratingRange": rating_range,
            "prize": prize,
            "drawKey": f"RACE_{race_no}",
            "stdTime": std_time,
            "runners": runners,
        },
    }


def fetch_latest_meeting(existing_meeting: dict[str, Any] | None = None) -> dict[str, Any]:
    """自動抓取馬會最新一場賽事全部排位、騎練榜及檔位統計。"""
    base_url = "https://racing.hkjc.com/zh-hk/local/information/racecard"
    page1 = http_get_text(base_url, timeout=15)

    links = re.findall(r"racedate=(\d{4}/\d{2}/\d{2})&Racecourse=([A-Z]+)&RaceNo=(\d+)", page1)
    if not links:
        raise RuntimeError("未能從馬會排位表偵測到即將舉行嘅賽事場次")

    racedate, venue_code = links[0][0], links[0][1]
    race_nos = sorted({int(rno) for d, v, rno in links if d == racedate and v == venue_code})
    if 1 not in race_nos:
        race_nos = [1] + race_nos

    parsed_races: list[dict[str, Any]] = []
    meeting_date = racedate.replace("/", "-")
    day_of_week = ""
    venue_zh = "跑馬地" if venue_code == "HV" else "沙田"

    for rno in race_nos:
        if rno == 1:
            html_page = page1
        else:
            url = f"{base_url}?racedate={racedate}&Racecourse={venue_code}&RaceNo={rno}"
            html_page = http_get_text(url, timeout=15)
        info = _parse_racecard_html(html_page, rno, venue_code)
        if info:
            if info["meetingDate"]:
                meeting_date = info["meetingDate"]
            if info["dayOfWeek"]:
                day_of_week = info["dayOfWeek"]
            venue_zh = info["venue"]
            parsed_races.append(info["race"])

    if not parsed_races:
        raise RuntimeError("排位表解析為空，請稍後再試")

    # Fetch live jockey & trainer stats (merge with existing fallback if partial)
    jockey_stats = dict((existing_meeting or {}).get("jockeyStats") or {})
    trainer_stats = dict((existing_meeting or {}).get("trainerStats") or {})
    try:
        live_j = fetch_ranking("https://racing.hkjc.com/zh-hk/local/information/jockeyranking")
        if live_j:
            for k, v in live_j.items():
                prev = jockey_stats.get(k, {})
                merged = dict(prev)
                merged.update(v)
                jockey_stats[k] = merged
    except Exception:
        pass
    try:
        live_t = fetch_ranking("https://racing.hkjc.com/zh-hk/local/information/trainerranking")
        if live_t:
            trainer_stats.update(live_t)
    except Exception:
        pass

    # Fetch official 3-season draw stats for each race
    draw_stats: dict[str, Any] = dict((existing_meeting or {}).get("drawStats") or {})
    try:
        live_draws = fetch_draw_stats(venue_zh)
        for rno, dobj in live_draws.items():
            draw_stats[f"RACE_{rno}"] = dobj
    except Exception:
        pass

    # Ensure every race has a valid drawStats entry
    default_draws = {str(i): {"win": 8, "place": 25} for i in range(1, 15)}
    for r in parsed_races:
        dk = r["drawKey"]
        if dk not in draw_stats:
            draw_stats[dk] = {
                "label": f"{venue_zh}{r['surface']} {r['course']} {r['distance']}米",
                "favWin": 28,
                "favPlace": 60,
                "draws": default_draws,
            }

    live_odds = fetch_live_odds(meeting_date, venue_code, [r["raceNo"] for r in parsed_races])

    return {
        "meetingDate": meeting_date,
        "venue": venue_zh,
        "venueCode": venue_code,
        "dayOfWeek": day_of_week,
        "seasonStatsAsOf": datetime.now(HKT).strftime("%Y-%m-%d"),
        "updatedAt": now_hkt_iso(),
        "oddsUpdatedAt": now_hkt_iso() if live_odds else "",
        "jockeyStats": jockey_stats,
        "trainerStats": trainer_stats,
        "drawStats": draw_stats,
        "liveOdds": live_odds,
        "races": parsed_races,
    }


def fetch_live_odds(meeting_date: str, venue_code: str, race_nos: list[int]) -> dict[str, dict[str, Any]]:
    """從香港賽馬會官方 GraphQL API 抓取各場即時獨贏 (WIN) 及位置 (PLA) 賠率（並偵測退出馬 SCR）。"""
    out: dict[str, dict[str, Any]] = {}
    if not meeting_date or not venue_code:
        return out
    for rno in race_nos:
        try:
            resp = http_post_json(
                HKJC_GRAPHQL_URL,
                {
                    "operationName": "racing",
                    "variables": {
                        "date": meeting_date,
                        "venueCode": venue_code,
                        "raceNo": rno,
                        "oddsTypes": ["WIN", "PLA"],
                    },
                    "query": RACING_ODDS_GQL_QUERY,
                },
                timeout=10,
            )
            meetings = (resp.get("data") or {}).get("raceMeetings") or []
            if not meetings:
                continue
            race_map: dict[str, dict[str, Any]] = {}
            for pool in meetings[0].get("pmPools") or []:
                ptype = pool.get("oddsType")
                for node in pool.get("oddsNodes") or []:
                    comb = str(node.get("combString") or "").strip()
                    if not comb.isdigit():
                        continue
                    hno = str(int(comb))
                    entry = race_map.setdefault(hno, {"win": None, "pla": None, "fav": False, "drop": 0, "scratched": False})
                    val_s = str(node.get("oddsValue") or "").strip().upper()
                    if val_s == "SCR":
                        entry["scratched"] = True
                        continue
                    try:
                        val_f = float(val_s)
                    except ValueError:
                        continue
                    if ptype == "WIN":
                        entry["win"] = val_f
                        entry["fav"] = bool(node.get("hotFavourite"))
                        try:
                            entry["drop"] = int(node.get("oddsDropValue") or 0)
                        except ValueError:
                            entry["drop"] = 0
                    elif ptype == "PLA":
                        entry["pla"] = val_f
            if race_map:
                out[str(rno)] = race_map
        except Exception:
            continue
    return out



if __name__ == "__main__":
    base = Path(__file__).resolve().parent / "data"
    ms_path = base / "marksix.json"
    existing_ms = json.loads(ms_path.read_text(encoding="utf-8"))
    fresh_ms = fetch_marksix_latest(30)
    added, merged_ms = merge_marksix(existing_ms, fresh_ms)
    ms_path.write_text(json.dumps(merged_ms, ensure_ascii=False, indent=2), encoding="utf-8")
    print(f"[MarkSix] added={added}, total={len(merged_ms)}, latest={merged_ms[0]}")

    old_meet_path = base / "meeting_latest.json"
    if not old_meet_path.exists():
        old_meet_path = base / "shatin_20261206.json"
    old_meet = json.loads(old_meet_path.read_text(encoding="utf-8"))
    new_meet = fetch_latest_meeting(old_meet)
    (base / "meeting_latest.json").write_text(json.dumps(new_meet, ensure_ascii=False, indent=2), encoding="utf-8")
    total_runners = sum(len(r["runners"]) for r in new_meet["races"])
    print(
        f"[Racing] {new_meet['meetingDate']} {new_meet['dayOfWeek']} {new_meet['venue']}: "
        f"{len(new_meet['races'])} races, {total_runners} runners, "
        f"jockeys={len(new_meet['jockeyStats'])}, trainers={len(new_meet['trainerStats'])}"
    )
