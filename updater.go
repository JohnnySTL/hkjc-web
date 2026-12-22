package main

import (
	"bytes"
	"compress/gzip"
	"encoding/json"
	"fmt"
	"html"
	"io"
	"math"
	"net/http"
	"regexp"
	"sort"
	"strconv"
	"strings"
	"time"
)

const (
	hkjcGraphQLURL = "https://info.cld.hkjc.com/graphql/base/"
	browserUA      = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36"
)

const markSixGQLQuery = `fragment lotteryDrawsFragment on LotteryDraw {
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
}`

type MarkSixDraw struct {
	ID   string `json:"id"`
	Date string `json:"date"`
	Nums []int  `json:"nums"`
	Sp   int    `json:"sp"`
}

type EntityStat struct {
	En              string  `json:"en,omitempty"`
	W               int     `json:"w"`
	P2              int     `json:"p2"`
	P3              int     `json:"p3"`
	Runs            int     `json:"runs"`
	Stakes          int     `json:"stakes"`
	GuestPriorWin   float64 `json:"guestPriorWin,omitempty"`
	GuestPriorPlace float64 `json:"guestPriorPlace,omitempty"`
}

type DrawCell struct {
	Win   int `json:"win"`
	Place int `json:"place"`
}

type DrawGroup struct {
	Label    string              `json:"label"`
	FavWin   int                 `json:"favWin"`
	FavPlace int                 `json:"favPlace"`
	Draws    map[string]DrawCell `json:"draws"`
}

type Runner struct {
	No           int    `json:"no"`
	Name         string `json:"name"`
	Brand        string `json:"brand"`
	Form         string `json:"form"`
	Wt           int    `json:"wt"`
	Jockey       string `json:"jockey"`
	Claim        int    `json:"claim"`
	Draw         int    `json:"draw"`
	Trainer      string `json:"trainer"`
	Rtg          int    `json:"rtg"`
	RtgDelta     *int   `json:"rtgDelta"`
	HorseWt      int    `json:"horseWt"`
	HorseWtDelta *int   `json:"horseWtDelta"`
	BestTime     string `json:"bestTime"`
	Age          int    `json:"age"`
	Stakes       int    `json:"stakes"`
	Ace          bool   `json:"ace"`
	Days         *int   `json:"days"`
	Gear         string `json:"gear"`
}

type Race struct {
	RaceNo      int      `json:"raceNo"`
	Name        string   `json:"name"`
	Time        string   `json:"time"`
	Surface     string   `json:"surface"`
	Course      string   `json:"course"`
	Distance    int      `json:"distance"`
	ClassNum    int      `json:"classNum"`
	ClassName   string   `json:"className"`
	RatingRange string   `json:"ratingRange"`
	Prize       int      `json:"prize"`
	DrawKey     string   `json:"drawKey"`
	StdTime     float64  `json:"stdTime"`
	Runners     []Runner `json:"runners"`
}

type MeetingData struct {
	MeetingDate     string                         `json:"meetingDate"`
	Venue           string                         `json:"venue"`
	VenueCode       string                         `json:"venueCode,omitempty"`
	DayOfWeek       string                         `json:"dayOfWeek"`
	SeasonStatsAsOf string                         `json:"seasonStatsAsOf"`
	UpdatedAt       string                         `json:"updatedAt,omitempty"`
	OddsUpdatedAt   string                         `json:"oddsUpdatedAt,omitempty"`
	JockeyStats     map[string]EntityStat          `json:"jockeyStats"`
	TrainerStats    map[string]EntityStat          `json:"trainerStats"`
	DrawStats       map[string]DrawGroup           `json:"drawStats"`
	LiveOdds        map[string]map[string]*LiveOdd `json:"liveOdds,omitempty"`
	Races           []Race                         `json:"races"`
}

type LiveOdd struct {
	Win       *float64 `json:"win"`
	Pla       *float64 `json:"pla"`
	Fav       bool     `json:"fav"`
	Drop      int      `json:"drop"`
	Scratched bool     `json:"scratched"`
}

const racingOddsGQLQuery = `query racing($date: String, $venueCode: String, $oddsTypes: [OddsType], $raceNo: Int) {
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
}`

// FetchLiveOdds pulls HKJC live WIN/PLA odds (and SCR scratchings) per race.
func FetchLiveOdds(meetingDate, venueCode string, raceNos []int) map[string]map[string]*LiveOdd {
	out := make(map[string]map[string]*LiveOdd)
	if meetingDate == "" || venueCode == "" {
		return out
	}
	for _, rno := range raceNos {
		raw, err := httpPostJSON(hkjcGraphQLURL, map[string]any{
			"operationName": "racing",
			"variables": map[string]any{
				"date": meetingDate, "venueCode": venueCode, "raceNo": rno,
				"oddsTypes": []string{"WIN", "PLA"},
			},
			"query": racingOddsGQLQuery,
		})
		if err != nil {
			continue
		}
		var parsed struct {
			Data struct {
				RaceMeetings []struct {
					PmPools []struct {
						OddsType  string `json:"oddsType"`
						OddsNodes []struct {
							CombString    string `json:"combString"`
							OddsValue     string `json:"oddsValue"`
							HotFavourite  bool   `json:"hotFavourite"`
							OddsDropValue any    `json:"oddsDropValue"`
						} `json:"oddsNodes"`
					} `json:"pmPools"`
				} `json:"raceMeetings"`
			} `json:"data"`
		}
		if json.Unmarshal(raw, &parsed) != nil || len(parsed.Data.RaceMeetings) == 0 {
			continue
		}
		raceMap := make(map[string]*LiveOdd)
		for _, pool := range parsed.Data.RaceMeetings[0].PmPools {
			for _, n := range pool.OddsNodes {
				hno, err := strconv.Atoi(strings.TrimSpace(n.CombString))
				if err != nil {
					continue
				}
				key := strconv.Itoa(hno)
				e, ok := raceMap[key]
				if !ok {
					e = &LiveOdd{}
					raceMap[key] = e
				}
				v := strings.ToUpper(strings.TrimSpace(n.OddsValue))
				if v == "SCR" {
					e.Scratched = true
					continue
				}
				f, err := strconv.ParseFloat(v, 64)
				if err != nil {
					continue
				}
				switch pool.OddsType {
				case "WIN":
					e.Win = &f
					e.Fav = n.HotFavourite
					switch d := n.OddsDropValue.(type) {
					case float64:
						e.Drop = int(d)
					case string:
						e.Drop, _ = strconv.Atoi(d)
					}
				case "PLA":
					e.Pla = &f
				}
			}
		}
		if len(raceMap) > 0 {
			out[strconv.Itoa(rno)] = raceMap
		}
	}
	return out
}

var (
	hktLoc       = time.FixedZone("HKT", 8*3600)
	httpClient   = &http.Client{Timeout: 18 * time.Second}
	reHTMLTag    = regexp.MustCompile(`<[^>]+>`)
	reMultiSpace = regexp.MustCompile(`\s+`)
	reInt        = regexp.MustCompile(`-?\d+`)
	reTR         = regexp.MustCompile(`(?is)<tr[^>]*>(.*?)</tr>`)
	reTD         = regexp.MustCompile(`(?is)<t[hd][^>]*>(.*?)</t[hd]>`)
	reTable      = regexp.MustCompile(`(?is)<table[^>]*>(.*?)</table>`)
	reRCList     = regexp.MustCompile(`(?is)<table[^>]*id="racecardlist"[^>]*>(.*?)</table>`)
	reHdrDiv     = regexp.MustCompile(`(?is)<div class="f_fs13"[^>]*>(.*?)</div>`)
	reRCLink     = regexp.MustCompile(`racedate=(\d{4}/\d{2}/\d{2})&Racecourse=([A-Z]+)&RaceNo=(\d+)`)
	reRaceTitle  = regexp.MustCompile(`第\s*(\d+)\s*場\s*-\s*([^\d]+?)\s*20\d{2}年`)
	reDateZh     = regexp.MustCompile(`(\d{4})年(\d{1,2})月(\d{1,2})日`)
	reDowZh      = regexp.MustCompile(`星期[一二三四五六日]`)
	reTimeHM     = regexp.MustCompile(`\b(\d{1,2}:\d{2})\b`)
	reCourse     = regexp.MustCompile(`"([^"]+)"\s*賽道`)
	reDist       = regexp.MustCompile(`(\d{3,4})\s*米`)
	rePrize      = regexp.MustCompile(`獎金[:：]?\s*\$?([\d,]+)`)
	reRtgRange   = regexp.MustCompile(`評分[:：]?\s*([0-9+\-]+)`)
	reClaim      = regexp.MustCompile(`\((-\d+)\)`)
	reParens     = regexp.MustCompile(`\([^)]*\)`)
	reRaceNoZh   = regexp.MustCompile(`第\s*(\d+)\s*場`)
	reFavWin     = regexp.MustCompile(`勝出率\s*(\d+)`)
	reFavPlace   = regexp.MustCompile(`上名率\s*(\d+)`)
)

func nowHKTString() string {
	return time.Now().In(hktLoc).Format("2006-01-02 15:04:05 HKT")
}

func readResponseBytes(resp *http.Response) ([]byte, error) {
	defer resp.Body.Close()
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		return nil, fmt.Errorf("HTTP %d", resp.StatusCode)
	}
	raw, err := io.ReadAll(resp.Body)
	if err != nil {
		return nil, err
	}
	if strings.EqualFold(resp.Header.Get("Content-Encoding"), "gzip") || (len(raw) >= 2 && raw[0] == 0x1f && raw[1] == 0x8b) {
		gr, err := gzip.NewReader(bytes.NewReader(raw))
		if err != nil {
			return raw, nil
		}
		defer gr.Close()
		dec, err := io.ReadAll(gr)
		if err == nil {
			return dec, nil
		}
	}
	return raw, nil
}

func httpGetText(u string) (string, error) {
	req, err := http.NewRequest("GET", u, nil)
	if err != nil {
		return "", err
	}
	req.Header.Set("User-Agent", browserUA)
	req.Header.Set("Accept-Language", "zh-HK,zh;q=0.9,en;q=0.8")
	req.Header.Set("Accept-Encoding", "gzip")
	resp, err := httpClient.Do(req)
	if err != nil {
		return "", err
	}
	b, err := readResponseBytes(resp)
	if err != nil {
		return "", err
	}
	return string(b), nil
}

func httpPostJSON(u string, payload any) ([]byte, error) {
	bodyBytes, err := json.Marshal(payload)
	if err != nil {
		return nil, err
	}
	req, err := http.NewRequest("POST", u, bytes.NewReader(bodyBytes))
	if err != nil {
		return nil, err
	}
	req.Header.Set("User-Agent", browserUA)
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("Accept-Encoding", "gzip")
	resp, err := httpClient.Do(req)
	if err != nil {
		return nil, err
	}
	return readResponseBytes(resp)
}

func stripTags(s string) string {
	s = reHTMLTag.ReplaceAllString(s, " ")
	s = html.UnescapeString(s)
	s = strings.ReplaceAll(s, "\u00a0", " ")
	return strings.TrimSpace(reMultiSpace.ReplaceAllString(s, " "))
}

func parseIntPtr(s string) *int {
	s = strings.ReplaceAll(s, ",", "")
	m := reInt.FindString(s)
	if m == "" {
		return nil
	}
	v, err := strconv.Atoi(m)
	if err != nil {
		return nil
	}
	return &v
}

func parseIntDef(s string, def int) int {
	if p := parseIntPtr(s); p != nil {
		return *p
	}
	return def
}

func FetchMarkSixLatest(lastN int) ([]MarkSixDraw, error) {
	payload := map[string]any{
		"operationName": "marksixResult",
		"variables": map[string]any{
			"lastNDraw": lastN,
			"startDate": nil,
			"endDate":   nil,
			"drawType":  "All",
		},
		"query": markSixGQLQuery,
	}
	raw, err := httpPostJSON(hkjcGraphQLURL, payload)
	if err != nil {
		return nil, err
	}
	var parsed struct {
		Data struct {
			LotteryDraws []struct {
				Year       string `json:"year"`
				No         int    `json:"no"`
				DrawDate   string `json:"drawDate"`
				DrawResult *struct {
					DrawnNo  []int `json:"drawnNo"`
					XDrawnNo *int  `json:"xDrawnNo"`
				} `json:"drawResult"`
			} `json:"lotteryDraws"`
		} `json:"data"`
	}
	if err := json.Unmarshal(raw, &parsed); err != nil {
		return nil, err
	}
	var out []MarkSixDraw
	for _, d := range parsed.Data.LotteryDraws {
		if d.DrawResult == nil || len(d.DrawResult.DrawnNo) != 6 || d.DrawResult.XDrawnNo == nil {
			continue
		}
		yr := d.Year
		if len(yr) > 2 {
			yr = yr[len(yr)-2:]
		}
		nums := append([]int(nil), d.DrawResult.DrawnNo...)
		sort.Ints(nums)
		dt := d.DrawDate
		if len(dt) >= 10 {
			dt = dt[:10]
		}
		out = append(out, MarkSixDraw{
			ID:   fmt.Sprintf("%s/%03d", yr, d.No),
			Date: dt,
			Nums: nums,
			Sp:   *d.DrawResult.XDrawnNo,
		})
	}
	return out, nil
}

func MergeMarkSix(existing, fresh []MarkSixDraw) (int, []MarkSixDraw) {
	byID := make(map[string]MarkSixDraw, len(existing)+len(fresh))
	for _, d := range existing {
		byID[d.ID] = d
	}
	added := 0
	for _, d := range fresh {
		if _, ok := byID[d.ID]; !ok {
			byID[d.ID] = d
			added++
		}
	}
	merged := make([]MarkSixDraw, 0, len(byID))
	for _, d := range byID {
		merged = append(merged, d)
	}
	sort.Slice(merged, func(i, j int) bool {
		if merged[i].Date != merged[j].Date {
			return merged[i].Date > merged[j].Date
		}
		return merged[i].ID > merged[j].ID
	})
	return added, merged
}

func fetchRanking(u string) map[string]EntityStat {
	out := make(map[string]EntityStat)
	page, err := httpGetText(u)
	if err != nil {
		return out
	}
	for _, tr := range reTR.FindAllStringSubmatch(page, -1) {
		tds := reTD.FindAllStringSubmatch(tr[1], -1)
		if len(tds) < 8 {
			continue
		}
		cols := make([]string, len(tds))
		for i, c := range tds {
			cols[i] = stripTags(c[1])
		}
		name := cols[0]
		if name == "" || name == "騎師" || name == "練馬師" || name == "總計" {
			continue
		}
		w := parseIntPtr(cols[1])
		p2 := parseIntPtr(cols[2])
		p3 := parseIntPtr(cols[3])
		runs := parseIntPtr(cols[6])
		if w == nil || p2 == nil || p3 == nil || runs == nil {
			continue
		}
		out[name] = EntityStat{
			W:      *w,
			P2:     *p2,
			P3:     *p3,
			Runs:   *runs,
			Stakes: parseIntDef(cols[7], 0),
		}
	}
	return out
}

func fetchDrawStats(venueZh string) map[int]DrawGroup {
	out := make(map[int]DrawGroup)
	page, err := httpGetText("https://racing.hkjc.com/zh-hk/local/information/draw")
	if err != nil {
		return out
	}
	for _, tm := range reTable.FindAllStringSubmatch(page, -1) {
		tbl := tm[1]
		if !strings.Contains(tbl, "檔位") || !strings.Contains(tbl, "勝出率") {
			continue
		}
		rows := reTR.FindAllStringSubmatch(tbl, -1)
		if len(rows) < 4 {
			continue
		}
		r0 := stripTags(rows[0][1])
		rm := reRaceNoZh.FindStringSubmatch(r0)
		if len(rm) < 2 {
			continue
		}
		raceNo, _ := strconv.Atoi(rm[1])
		label := strings.TrimSpace(reRaceNoZh.ReplaceAllString(r0, ""))
		label = strings.TrimSpace(fmt.Sprintf("%s %s (近三季)", venueZh, label))
		draws := make(map[string]DrawCell)
		favWin, favPlace := 28, 60
		for _, row := range rows[1:] {
			tds := reTD.FindAllStringSubmatch(row[1], -1)
			if len(tds) == 0 {
				continue
			}
			cols := make([]string, len(tds))
			for i, c := range tds {
				cols[i] = stripTags(c[1])
			}
			if strings.Contains(cols[0], "大熱門") {
				joined := strings.Join(cols, " ")
				if mw := reFavWin.FindStringSubmatch(joined); len(mw) > 1 {
					favWin, _ = strconv.Atoi(mw[1])
				}
				if mp := reFavPlace.FindStringSubmatch(joined); len(mp) > 1 {
					favPlace, _ = strconv.Atoi(mp[1])
				}
			} else if _, err := strconv.Atoi(cols[0]); err == nil && len(cols) >= 9 {
				draws[cols[0]] = DrawCell{
					Win:   parseIntDef(cols[6], 8),
					Place: parseIntDef(cols[8], 24),
				}
			}
		}
		if len(draws) > 0 {
			out[raceNo] = DrawGroup{
				Label:    label,
				FavWin:   favWin,
				FavPlace: favPlace,
				Draws:    draws,
			}
		}
	}
	return out
}

func lookupStdTime(venueCode string, isAWT bool, dist int) float64 {
	type key struct {
		v string
		a bool
		d int
	}
	table := map[key]float64{
		{"ST", false, 1000}: 56.55,
		{"ST", false, 1200}: 69.25,
		{"ST", false, 1400}: 81.90,
		{"ST", false, 1600}: 94.75,
		{"ST", false, 1800}: 107.60,
		{"ST", false, 2000}: 121.65,
		{"ST", false, 2400}: 147.80,
		{"ST", true, 1200}:  68.85,
		{"ST", true, 1650}:  98.75,
		{"ST", true, 1800}:  108.90,
		{"HV", false, 1000}: 57.05,
		{"HV", false, 1200}: 69.85,
		{"HV", false, 1650}: 100.10,
		{"HV", false, 1800}: 109.65,
		{"HV", false, 2200}: 136.85,
	}
	if v, ok := table[key{venueCode, isAWT, dist}]; ok {
		return v
	}
	return math.Round(float64(dist)*0.0585*100) / 100
}

type parsedRacePage struct {
	meetingDate string
	dayOfWeek   string
	venue       string
	race        Race
}

func parseRacecardHTML(page string, fallbackRaceNo int, venueCode string) *parsedRacePage {
	hdrTxt := ""
	if hm := reHdrDiv.FindStringSubmatch(page); len(hm) > 1 {
		hdrTxt = stripTags(hm[1])
	}
	raceNo := fallbackRaceNo
	raceName := fmt.Sprintf("第 %d 場", raceNo)
	if nm := reRaceTitle.FindStringSubmatch(hdrTxt); len(nm) > 2 {
		raceNo, _ = strconv.Atoi(nm[1])
		raceName = strings.TrimSpace(nm[2])
	}

	meetingDate := ""
	if dm := reDateZh.FindStringSubmatch(hdrTxt); len(dm) > 3 {
		y, _ := strconv.Atoi(dm[1])
		mo, _ := strconv.Atoi(dm[2])
		d, _ := strconv.Atoi(dm[3])
		meetingDate = fmt.Sprintf("%04d-%02d-%02d", y, mo, d)
	}
	dow := reDowZh.FindString(hdrTxt)
	venueZh := "沙田"
	if strings.Contains(hdrTxt, "跑馬地") || venueCode == "HV" {
		venueZh = "跑馬地"
	}
	raceTime := reTimeHM.FindString(hdrTxt)
	isAWT := strings.Contains(hdrTxt, "全天候") || strings.Contains(hdrTxt, "泥地")
	surface := "草地"
	if isAWT {
		surface = "全天候跑道"
	}
	course := "草地"
	if isAWT {
		course = "泥地"
	}
	if cm := reCourse.FindStringSubmatch(hdrTxt); len(cm) > 1 {
		course = cm[1] + " 賽道"
	}
	distance := 1200
	if dm := reDist.FindStringSubmatch(hdrTxt); len(dm) > 1 {
		distance, _ = strconv.Atoi(dm[1])
	}
	prize := 1170000
	if pm := rePrize.FindStringSubmatch(hdrTxt); len(pm) > 1 {
		prize = parseIntDef(pm[1], 1170000)
	}
	ratingRange := "-"
	if rm := reRtgRange.FindStringSubmatch(hdrTxt); len(rm) > 1 {
		ratingRange = rm[1]
	}
	className, classNum := "第四班", 4
	classOrder := []struct {
		name string
		num  int
	}{
		{"第一班", 1}, {"第二班", 2}, {"第三班", 3}, {"第四班", 4}, {"第五班", 5},
		{"一級賽", 1}, {"二級賽", 1}, {"三級賽", 1}, {"四歲", 1}, {"新馬賽", 4},
	}
	for _, c := range classOrder {
		if strings.Contains(hdrTxt, c.name) {
			className, classNum = c.name, c.num
			break
		}
	}

	tm := reRCList.FindStringSubmatch(page)
	if len(tm) < 2 {
		return nil
	}
	rows := reTR.FindAllStringSubmatch(tm[1], -1)
	headerIdx := make(map[string]int)
	startRow := 0
	for idx, r := range rows {
		tds := reTD.FindAllStringSubmatch(r[1], -1)
		cols := make([]string, len(tds))
		for i, c := range tds {
			cols[i] = stripTags(c[1])
		}
		hasNo, hasName := false, false
		for _, c := range cols {
			if c == "馬匹編號" {
				hasNo = true
			}
			if c == "馬名" {
				hasName = true
			}
		}
		if hasNo && hasName {
			for ci, cname := range cols {
				headerIdx[cname] = ci
			}
			startRow = idx + 1
			break
		}
	}

	colVal := func(cols []string, key string, fallback int) string {
		ci, ok := headerIdx[key]
		if !ok {
			ci = fallback
		}
		if ci >= 0 && ci < len(cols) {
			return strings.TrimSpace(cols[ci])
		}
		return ""
	}

	var runners []Runner
	for _, r := range rows[startRow:] {
		tds := reTD.FindAllStringSubmatch(r[1], -1)
		if len(tds) < 12 {
			continue
		}
		cols := make([]string, len(tds))
		for i, c := range tds {
			cols[i] = stripTags(c[1])
		}
		noStr := colVal(cols, "馬匹編號", 0)
		no, err := strconv.Atoi(noStr)
		if err != nil {
			continue
		}
		name := colVal(cols, "馬名", 3)
		if name == "" {
			continue
		}
		jockeyRaw := colVal(cols, "騎師", 6)
		claim := 0
		jockey := jockeyRaw
		if cm := reClaim.FindStringSubmatch(jockeyRaw); len(cm) > 1 {
			v, _ := strconv.Atoi(cm[1])
			if v < 0 {
				v = -v
			}
			claim = v
			jockey = strings.TrimSpace(reParens.ReplaceAllString(jockeyRaw, ""))
		}
		form := colVal(cols, "6次近績", 1)
		if form == "" {
			form = "-"
		}
		bestTime := strings.TrimSpace(strings.ReplaceAll(colVal(cols, "最佳時間", 15), "-", ""))
		gear := strings.TrimSpace(strings.ReplaceAll(colVal(cols, "配備", 22), "---", ""))
		priority := colVal(cols, "優先參賽次序", 20)

		runners = append(runners, Runner{
			No:           no,
			Name:         name,
			Brand:        colVal(cols, "烙號", 4),
			Form:         form,
			Wt:           parseIntDef(colVal(cols, "負磅", 5), 125),
			Jockey:       jockey,
			Claim:        claim,
			Draw:         parseIntDef(colVal(cols, "檔位", 8), 1),
			Trainer:      colVal(cols, "練馬師", 9),
			Rtg:          parseIntDef(colVal(cols, "評分", 11), 52),
			RtgDelta:     parseIntPtr(colVal(cols, "評分+/-", 12)),
			HorseWt:      parseIntDef(colVal(cols, "排位體重", 13), 1100),
			HorseWtDelta: parseIntPtr(colVal(cols, "排位體重+/-", 14)),
			BestTime:     bestTime,
			Age:          parseIntDef(colVal(cols, "馬齡", 16), 4),
			Stakes:       parseIntDef(colVal(cols, "今季獎金", 19), 0),
			Ace:          strings.Contains(priority, "+"),
			Days:         parseIntPtr(colVal(cols, "上賽距今日數", 21)),
			Gear:         gear,
		})
	}
	if len(runners) == 0 {
		return nil
	}

	return &parsedRacePage{
		meetingDate: meetingDate,
		dayOfWeek:   dow,
		venue:       venueZh,
		race: Race{
			RaceNo:      raceNo,
			Name:        raceName,
			Time:        raceTime,
			Surface:     surface,
			Course:      course,
			Distance:    distance,
			ClassNum:    classNum,
			ClassName:   className,
			RatingRange: ratingRange,
			Prize:       prize,
			DrawKey:     fmt.Sprintf("RACE_%d", raceNo),
			StdTime:     lookupStdTime(venueCode, isAWT, distance),
			Runners:     runners,
		},
	}
}

func FetchLatestMeeting(existing *MeetingData) (*MeetingData, error) {
	baseURL := "https://racing.hkjc.com/zh-hk/local/information/racecard"
	page1, err := httpGetText(baseURL)
	if err != nil {
		return nil, err
	}
	links := reRCLink.FindAllStringSubmatch(page1, -1)
	if len(links) == 0 {
		return nil, fmt.Errorf("未能從馬會排位表偵測到即將舉行嘅賽事場次")
	}
	racedate := links[0][1]
	venueCode := links[0][2]
	seenNo := map[int]bool{1: true}
	for _, lk := range links {
		if lk[1] == racedate && lk[2] == venueCode {
			if n, err := strconv.Atoi(lk[3]); err == nil && n > 0 {
				seenNo[n] = true
			}
		}
	}
	raceNos := make([]int, 0, len(seenNo))
	for n := range seenNo {
		raceNos = append(raceNos, n)
	}
	sort.Ints(raceNos)

	meetingDate := strings.ReplaceAll(racedate, "/", "-")
	dayOfWeek := ""
	venueZh := "沙田"
	if venueCode == "HV" {
		venueZh = "跑馬地"
	}

	var races []Race
	for _, rno := range raceNos {
		var htmlPage string
		if rno == 1 {
			htmlPage = page1
		} else {
			u := fmt.Sprintf("%s?racedate=%s&Racecourse=%s&RaceNo=%d", baseURL, racedate, venueCode, rno)
			htmlPage, err = httpGetText(u)
			if err != nil {
				continue
			}
		}
		info := parseRacecardHTML(htmlPage, rno, venueCode)
		if info != nil {
			if info.meetingDate != "" {
				meetingDate = info.meetingDate
			}
			if info.dayOfWeek != "" {
				dayOfWeek = info.dayOfWeek
			}
			venueZh = info.venue
			races = append(races, info.race)
		}
	}
	if len(races) == 0 {
		return nil, fmt.Errorf("排位表解析為空，請稍後再試")
	}

	jockeyStats := make(map[string]EntityStat)
	trainerStats := make(map[string]EntityStat)
	drawStats := make(map[string]DrawGroup)
	if existing != nil {
		for k, v := range existing.JockeyStats {
			jockeyStats[k] = v
		}
		for k, v := range existing.TrainerStats {
			trainerStats[k] = v
		}
		for k, v := range existing.DrawStats {
			drawStats[k] = v
		}
	}
	for k, v := range fetchRanking("https://racing.hkjc.com/zh-hk/local/information/jockeyranking") {
		if prev, ok := jockeyStats[k]; ok {
			v.En = prev.En
			v.GuestPriorWin = prev.GuestPriorWin
			v.GuestPriorPlace = prev.GuestPriorPlace
		}
		jockeyStats[k] = v
	}
	for k, v := range fetchRanking("https://racing.hkjc.com/zh-hk/local/information/trainerranking") {
		trainerStats[k] = v
	}
	for rno, dg := range fetchDrawStats(venueZh) {
		drawStats[fmt.Sprintf("RACE_%d", rno)] = dg
	}

	defaultDraws := make(map[string]DrawCell, 14)
	for i := 1; i <= 14; i++ {
		defaultDraws[strconv.Itoa(i)] = DrawCell{Win: 8, Place: 25}
	}
	for _, r := range races {
		if _, ok := drawStats[r.DrawKey]; !ok {
			drawStats[r.DrawKey] = DrawGroup{
				Label:    fmt.Sprintf("%s%s %s %d米", venueZh, r.Surface, r.Course, r.Distance),
				FavWin:   28,
				FavPlace: 60,
				Draws:    defaultDraws,
			}
		}
	}

	liveOdds := FetchLiveOdds(meetingDate, venueCode, raceNos)
	oddsAt := ""
	if len(liveOdds) > 0 {
		oddsAt = nowHKTString()
	}

	return &MeetingData{
		LiveOdds:        liveOdds,
		OddsUpdatedAt:   oddsAt,
		MeetingDate:     meetingDate,
		Venue:           venueZh,
		VenueCode:       venueCode,
		DayOfWeek:       dayOfWeek,
		SeasonStatsAsOf: time.Now().In(hktLoc).Format("2006-01-02"),
		UpdatedAt:       nowHKTString(),
		JockeyStats:     jockeyStats,
		TrainerStats:    trainerStats,
		DrawStats:       drawStats,
		Races:           races,
	}, nil
}
