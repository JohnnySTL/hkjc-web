package main

import (
	"bytes"
	"embed"
	"encoding/csv"
	"encoding/json"
	"flag"
	"fmt"
	"io/fs"
	"mime"
	"net"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"sort"
	"strconv"
	"strings"
	"sync"
	"time"
)

const appVersion = "2.1.0"

//go:embed public/* data/marksix.json data/meeting_latest.json
var embeddedFS embed.FS

type AppConfig struct {
	AutoUpdateOnStart bool   `json:"autoUpdateOnStart"`
	UpdateURL         string `json:"updateUrl"`
	LastDataUpdate    string `json:"lastDataUpdate"`
}

type AppServer struct {
	mu          sync.Mutex
	dataDir     string
	marksixPath string
	meetingPath string
	configPath  string
	publicFS    fs.FS
}

func resolveDataDir() string {
	if exe, err := os.Executable(); err == nil {
		portable := filepath.Join(filepath.Dir(exe), "HKJCQuant_data")
		if err := os.MkdirAll(portable, 0o755); err == nil {
			probe := filepath.Join(portable, ".write_test")
			if os.WriteFile(probe, []byte("ok"), 0o644) == nil {
				_ = os.Remove(probe)
				return portable
			}
		}
	}
	if cfgDir, err := os.UserConfigDir(); err == nil {
		d := filepath.Join(cfgDir, "HKJCQuant", "data")
		if os.MkdirAll(d, 0o755) == nil {
			return d
		}
	}
	fallback := filepath.Join(os.TempDir(), "HKJCQuant_data")
	_ = os.MkdirAll(fallback, 0o755)
	return fallback
}

func seedFileIfMissing(dst, embedPath string) {
	if _, err := os.Stat(dst); err == nil {
		return
	}
	if b, err := embeddedFS.ReadFile(embedPath); err == nil {
		_ = os.WriteFile(dst, b, 0o644)
	}
}

func newAppServer() (*AppServer, error) {
	pub, err := fs.Sub(embeddedFS, "public")
	if err != nil {
		return nil, err
	}
	dataDir := resolveDataDir()
	s := &AppServer{
		dataDir:     dataDir,
		marksixPath: filepath.Join(dataDir, "marksix.json"),
		meetingPath: filepath.Join(dataDir, "meeting_latest.json"),
		configPath:  filepath.Join(dataDir, "config.json"),
		publicFS:    pub,
	}
	seedFileIfMissing(s.marksixPath, "data/marksix.json")
	seedFileIfMissing(s.meetingPath, "data/meeting_latest.json")
	return s, nil
}

func (s *AppServer) readMarkSix() ([]MarkSixDraw, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	b, err := os.ReadFile(s.marksixPath)
	if err != nil {
		return nil, err
	}
	var draws []MarkSixDraw
	return draws, json.Unmarshal(b, &draws)
}

func (s *AppServer) writeMarkSix(draws []MarkSixDraw) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	b, err := json.MarshalIndent(draws, "", "  ")
	if err != nil {
		return err
	}
	return os.WriteFile(s.marksixPath, b, 0o644)
}

func (s *AppServer) readMeeting() (*MeetingData, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	b, err := os.ReadFile(s.meetingPath)
	if err != nil {
		return nil, err
	}
	var m MeetingData
	return &m, json.Unmarshal(b, &m)
}

func (s *AppServer) writeMeeting(m *MeetingData) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	b, err := json.MarshalIndent(m, "", "  ")
	if err != nil {
		return err
	}
	return os.WriteFile(s.meetingPath, b, 0o644)
}

func (s *AppServer) readConfig() AppConfig {
	s.mu.Lock()
	defer s.mu.Unlock()
	cfg := AppConfig{AutoUpdateOnStart: true}
	if b, err := os.ReadFile(s.configPath); err == nil {
		_ = json.Unmarshal(b, &cfg)
	}
	return cfg
}

func (s *AppServer) writeConfig(cfg AppConfig) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	b, err := json.MarshalIndent(cfg, "", "  ")
	if err != nil {
		return err
	}
	return os.WriteFile(s.configPath, b, 0o644)
}

func sendJSON(w http.ResponseWriter, status int, payload any) {
	b, _ := json.Marshal(payload)
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.Header().Set("Cache-Control", "no-store")
	w.WriteHeader(status)
	_, _ = w.Write(b)
}

func (s *AppServer) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	path := r.URL.Path

	switch {
	case path == "/api/health" && r.Method == http.MethodGet:
		sendJSON(w, 200, map[string]any{"ok": true, "service": "hkjc-quant-exe", "version": appVersion})
		return

	case path == "/api/version" && r.Method == http.MethodGet:
		cfg := s.readConfig()
		sendJSON(w, 200, map[string]any{
			"version":           appVersion,
			"runtime":           "exe",
			"os":                runtime.GOOS,
			"arch":              runtime.GOARCH,
			"dataDir":           s.dataDir,
			"autoUpdateOnStart": cfg.AutoUpdateOnStart,
			"updateUrl":         cfg.UpdateURL,
			"lastDataUpdate":    cfg.LastDataUpdate,
		})
		return

	case path == "/api/config" && r.Method == http.MethodPost:
		var body struct {
			AutoUpdateOnStart *bool   `json:"autoUpdateOnStart"`
			UpdateURL         *string `json:"updateUrl"`
		}
		if err := json.NewDecoder(r.Body).Decode(&body); err != nil {
			sendJSON(w, 400, map[string]any{"ok": false, "error": err.Error()})
			return
		}
		cfg := s.readConfig()
		if body.AutoUpdateOnStart != nil {
			cfg.AutoUpdateOnStart = *body.AutoUpdateOnStart
		}
		if body.UpdateURL != nil {
			cfg.UpdateURL = strings.TrimSpace(*body.UpdateURL)
		}
		if err := s.writeConfig(cfg); err != nil {
			sendJSON(w, 500, map[string]any{"ok": false, "error": err.Error()})
			return
		}
		sendJSON(w, 200, map[string]any{"ok": true, "config": cfg})
		return

	case path == "/api/marksix" && r.Method == http.MethodGet:
		draws, err := s.readMarkSix()
		if err != nil {
			sendJSON(w, 500, map[string]any{"ok": false, "error": err.Error()})
			return
		}
		sendJSON(w, 200, map[string]any{"draws": draws, "count": len(draws)})
		return

	case path == "/api/export/marksix.csv" && r.Method == http.MethodGet:
		draws, err := s.readMarkSix()
		if err != nil {
			http.Error(w, err.Error(), 500)
			return
		}
		var buf bytes.Buffer
		buf.Write([]byte{0xEF, 0xBB, 0xBF}) // UTF-8 BOM for Excel on Windows
		cw := csv.NewWriter(&buf)
		_ = cw.Write([]string{"DrawID", "Date", "N1", "N2", "N3", "N4", "N5", "N6", "Special"})
		for _, d := range draws {
			if len(d.Nums) == 6 {
				_ = cw.Write([]string{
					d.ID, d.Date,
					strconv.Itoa(d.Nums[0]), strconv.Itoa(d.Nums[1]), strconv.Itoa(d.Nums[2]),
					strconv.Itoa(d.Nums[3]), strconv.Itoa(d.Nums[4]), strconv.Itoa(d.Nums[5]),
					strconv.Itoa(d.Sp),
				})
			}
		}
		cw.Flush()
		w.Header().Set("Content-Type", "text/csv; charset=utf-8")
		w.Header().Set("Content-Disposition", `attachment; filename="marksix_history.csv"`)
		w.WriteHeader(200)
		_, _ = w.Write(buf.Bytes())
		return

	case path == "/api/marksix/add" && r.Method == http.MethodPost:
		var body struct {
			ID   string `json:"id"`
			Date string `json:"date"`
			Nums []int  `json:"nums"`
			Sp   int    `json:"sp"`
		}
		if err := json.NewDecoder(r.Body).Decode(&body); err != nil {
			sendJSON(w, 400, map[string]any{"ok": false, "error": err.Error()})
			return
		}
		body.ID = strings.TrimSpace(body.ID)
		body.Date = strings.TrimSpace(body.Date)
		uniq := make(map[int]bool)
		valid := body.ID != "" && body.Date != "" && len(body.Nums) == 6 && body.Sp >= 1 && body.Sp <= 49
		for _, n := range body.Nums {
			if n < 1 || n > 49 {
				valid = false
			}
			uniq[n] = true
		}
		uniq[body.Sp] = true
		if !valid || len(uniq) != 7 {
			sendJSON(w, 400, map[string]any{"ok": false, "error": "號碼格式錯誤：必須為 6 個正碼 + 1 個特別號（1–49 不重複）。"})
			return
		}
		draws, _ := s.readMarkSix()
		for _, d := range draws {
			if d.ID == body.ID {
				sendJSON(w, 400, map[string]any{"ok": false, "error": fmt.Sprintf("期數 %s 已存在。", body.ID)})
				return
			}
		}
		nums := append([]int(nil), body.Nums...)
		sort.Ints(nums)
		entry := MarkSixDraw{ID: body.ID, Date: body.Date, Nums: nums, Sp: body.Sp}
		draws = append([]MarkSixDraw{entry}, draws...)
		_ = s.writeMarkSix(draws)
		sendJSON(w, 200, map[string]any{"ok": true, "entry": entry, "draws": draws})
		return

	case path == "/api/marksix/sync" && r.Method == http.MethodPost:
		fresh, err := FetchMarkSixLatest(30)
		if err != nil {
			sendJSON(w, 200, map[string]any{"ok": false, "error": fmt.Sprintf("未能連線馬會六合彩 API (%v)", err)})
			return
		}
		existing, _ := s.readMarkSix()
		added, merged := MergeMarkSix(existing, fresh)
		if added > 0 {
			_ = s.writeMarkSix(merged)
		}
		latestID := "-"
		if len(merged) > 0 {
			latestID = merged[0].ID
		}
		msg := fmt.Sprintf("六合彩已經係最新狀態（截至 %s）。", latestID)
		if added > 0 {
			msg = fmt.Sprintf("六合彩同步完成，新增 %d 期（最新 %s）。", added, latestID)
		}
		sendJSON(w, 200, map[string]any{"ok": true, "added": added, "message": msg, "draws": merged})
		return

	case path == "/api/races" && r.Method == http.MethodGet:
		m, err := s.readMeeting()
		if err != nil {
			sendJSON(w, 500, map[string]any{"ok": false, "error": err.Error()})
			return
		}
		sendJSON(w, 200, m)
		return

	case path == "/api/races/sync" && r.Method == http.MethodPost:
		existing, _ := s.readMeeting()
		m, err := FetchLatestMeeting(existing)
		if err != nil {
			sendJSON(w, 200, map[string]any{"ok": false, "error": fmt.Sprintf("未能連線馬會排位表 (%v)", err)})
			return
		}
		_ = s.writeMeeting(m)
		cfg := s.readConfig()
		cfg.LastDataUpdate = nowHKTString()
		_ = s.writeConfig(cfg)
		sendJSON(w, 200, map[string]any{
			"ok":      true,
			"meeting": m,
			"message": fmt.Sprintf("已更新 %s %s 全日 %d 場排位、騎練榜及檔位統計！", m.MeetingDate, m.Venue, len(m.Races)),
		})
		return

	case path == "/api/odds/sync" && r.Method == http.MethodPost:
		m, err := s.readMeeting()
		if err != nil || m == nil || len(m.Races) == 0 {
			sendJSON(w, 200, map[string]any{"ok": false, "error": "未有賽事排位資料，請先更新賽事排位。"})
			return
		}
		vc := m.VenueCode
		if vc == "" {
			if strings.Contains(m.Venue, "跑馬地") {
				vc = "HV"
			} else {
				vc = "ST"
			}
		}
		nos := make([]int, 0, len(m.Races))
		for _, rc := range m.Races {
			nos = append(nos, rc.RaceNo)
		}
		odds := FetchLiveOdds(m.MeetingDate, vc, nos)
		if len(odds) == 0 {
			sendJSON(w, 200, map[string]any{"ok": false, "meeting": m, "racesWithOdds": 0, "error": "馬會暫未開出即時賠率（通常賽前一日下午先有），稍後再試。"})
			return
		}
		m.LiveOdds = odds
		m.OddsUpdatedAt = nowHKTString()
		_ = s.writeMeeting(m)
		sendJSON(w, 200, map[string]any{
			"ok": true, "meeting": m, "racesWithOdds": len(odds),
			"message": fmt.Sprintf("已刷新 %s %s 共 %d 場即時賠率（%s）。", m.MeetingDate, m.Venue, len(odds), m.OddsUpdatedAt),
		})
		return

	case path == "/api/update/all" && r.Method == http.MethodPost:
		existingMS, _ := s.readMarkSix()
		existingHR, _ := s.readMeeting()
		msRes := map[string]any{"ok": false, "added": 0, "draws": existingMS}
		hrRes := map[string]any{"ok": false, "meeting": existingHR}
		var msgs []string

		if fresh, err := FetchMarkSixLatest(30); err == nil && len(fresh) > 0 {
			added, merged := MergeMarkSix(existingMS, fresh)
			if added > 0 {
				_ = s.writeMarkSix(merged)
			}
			msRes = map[string]any{"ok": true, "added": added, "draws": merged}
			if added > 0 {
				msgs = append(msgs, fmt.Sprintf("六合彩+%d期(最新 %s)", added, merged[0].ID))
			} else {
				msgs = append(msgs, fmt.Sprintf("六合彩最新(%s)", merged[0].ID))
			}
		} else {
			msgs = append(msgs, "六合彩暫未能連線")
		}

		if m, err := FetchLatestMeeting(existingHR); err == nil {
			_ = s.writeMeeting(m)
			hrRes = map[string]any{"ok": true, "meeting": m}
			msgs = append(msgs, fmt.Sprintf("賽事 %s %s %d場", m.MeetingDate, m.Venue, len(m.Races)))
		} else {
			msgs = append(msgs, "排位表暫未能連線")
		}

		ts := nowHKTString()
		cfg := s.readConfig()
		cfg.LastDataUpdate = ts
		_ = s.writeConfig(cfg)
		sendJSON(w, 200, map[string]any{
			"ok":        msRes["ok"].(bool) || hrRes["ok"].(bool),
			"updatedAt": ts,
			"marksix":   msRes,
			"racing":    hrRes,
			"message":   "同步完成：" + strings.Join(msgs, " · "),
		})
		return

	case path == "/api/races/custom" && r.Method == http.MethodPost:
		var body struct {
			Name      string   `json:"name"`
			DrawKey   string   `json:"drawKey"`
			ClassNum  int      `json:"classNum"`
			ClassName string   `json:"className"`
			Surface   string   `json:"surface"`
			Course    string   `json:"course"`
			Distance  int      `json:"distance"`
			StdTime   float64  `json:"stdTime"`
			Runners   []Runner `json:"runners"`
		}
		if err := json.NewDecoder(r.Body).Decode(&body); err != nil {
			sendJSON(w, 400, map[string]any{"ok": false, "error": err.Error()})
			return
		}
		if len(body.Runners) < 3 {
			sendJSON(w, 400, map[string]any{"ok": false, "error": "最少需要 3 匹馬。"})
			return
		}
		m, err := s.readMeeting()
		if err != nil {
			sendJSON(w, 500, map[string]any{"ok": false, "error": err.Error()})
			return
		}
		maxNo := 0
		for _, rc := range m.Races {
			if rc.RaceNo > maxNo {
				maxNo = rc.RaceNo
			}
		}
		if strings.TrimSpace(body.Name) == "" {
			body.Name = "自訂讓賽"
		}
		if body.StdTime <= 0 {
			body.StdTime = 69.25
		}
		newRace := Race{
			RaceNo:      maxNo + 1,
			Name:        strings.TrimSpace(body.Name),
			Time:        "自訂",
			Surface:     body.Surface,
			Course:      body.Course,
			Distance:    body.Distance,
			ClassNum:    body.ClassNum,
			ClassName:   body.ClassName,
			RatingRange: "自訂",
			Prize:       1170000,
			DrawKey:     body.DrawKey,
			StdTime:     body.StdTime,
			Runners:     body.Runners,
		}
		m.Races = append(m.Races, newRace)
		_ = s.writeMeeting(m)
		sendJSON(w, 200, map[string]any{"ok": true, "race": newRace, "meeting": m})
		return

	case path == "/api/app/check-update" && r.Method == http.MethodPost:
		var body struct {
			UpdateURL string `json:"updateUrl"`
		}
		_ = json.NewDecoder(r.Body).Decode(&body)
		cfg := s.readConfig()
		u := strings.TrimSpace(body.UpdateURL)
		if u == "" {
			u = cfg.UpdateURL
		}
		sendJSON(w, 200, CheckAppUpdate(u, appVersion))
		return

	case path == "/api/app/self-update" && r.Method == http.MethodPost:
		var body struct {
			DownloadURL string `json:"downloadUrl"`
			SHA256      string `json:"sha256"`
			Version     string `json:"version"`
		}
		if err := json.NewDecoder(r.Body).Decode(&body); err != nil {
			sendJSON(w, 400, map[string]any{"ok": false, "error": err.Error()})
			return
		}
		if err := ApplySelfUpdate(body.DownloadURL, body.SHA256); err != nil {
			sendJSON(w, 200, map[string]any{"ok": false, "error": err.Error()})
			return
		}
		sendJSON(w, 200, map[string]any{
			"ok":         true,
			"restarting": true,
			"message":    fmt.Sprintf("已下載並套用新版本 v%s，程式正在自動重啟...", body.Version),
		})
		return
	}

	// Serve embedded static frontend
	rel := strings.TrimPrefix(path, "/")
	if rel == "" {
		rel = "index.html"
	}
	b, err := fs.ReadFile(s.publicFS, rel)
	if err != nil {
		http.NotFound(w, r)
		return
	}
	ct := mime.TypeByExtension(filepath.Ext(rel))
	if ct == "" {
		ct = "application/octet-stream"
	}
	w.Header().Set("Content-Type", ct)
	w.WriteHeader(200)
	_, _ = w.Write(b)
}

func openBrowser(u string) {
	var cmd *exec.Cmd
	switch runtime.GOOS {
	case "windows":
		cmd = exec.Command("rundll32", "url.dll,FileProtocolHandler", u)
	case "darwin":
		cmd = exec.Command("open", u)
	default:
		cmd = exec.Command("xdg-open", u)
	}
	_ = cmd.Start()
}

func main() {
	cleanupOldBinary()

	host := flag.String("host", "127.0.0.1", "listen host")
	port := flag.Int("port", 3000, "preferred listen port")
	noBrowser := flag.Bool("no-browser", false, "do not open browser automatically")
	flag.Parse()

	app, err := newAppServer()
	if err != nil {
		fmt.Fprintf(os.Stderr, "初始化失敗: %v\n", err)
		os.Exit(1)
	}

	addr := fmt.Sprintf("%s:%d", *host, *port)
	ln, err := net.Listen("tcp", addr)
	if err != nil {
		// Preferred port busy -> automatically bind any free port
		ln, err = net.Listen("tcp", fmt.Sprintf("%s:0", *host))
		if err != nil {
			fmt.Fprintf(os.Stderr, "無法啟動本地伺服器: %v\n", err)
			os.Exit(1)
		}
	}
	actualPort := ln.Addr().(*net.TCPAddr).Port
	url := fmt.Sprintf("http://%s:%d", *host, actualPort)

	fmt.Println("============================================================")
	fmt.Printf("  港彩及賽馬量化運算系統 v%s (%s/%s)\n", appVersion, runtime.GOOS, runtime.GOARCH)
	fmt.Printf("  本地網址: %s\n", url)
	fmt.Printf("  數據目錄: %s\n", app.dataDir)
	fmt.Println("  提示: 關閉此視窗即可停止程式")
	fmt.Println("============================================================")

	if !*noBrowser {
		go func() {
			time.Sleep(450 * time.Millisecond)
			openBrowser(url)
		}()
	}

	if err := http.Serve(ln, app); err != nil {
		fmt.Fprintf(os.Stderr, "伺服器已停止: %v\n", err)
	}
}
