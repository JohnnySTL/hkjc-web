package main

import (
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"os"
	"os/exec"
	"regexp"
	"runtime"
	"strconv"
	"strings"
	"time"
)

type UpdateManifest struct {
	Version     string `json:"version"`
	ReleaseDate string `json:"releaseDate"`
	Notes       string `json:"notes"`
	DownloadURL string `json:"downloadUrl"`
	SHA256      string `json:"sha256"`
}

type UpdateCheckResult struct {
	OK             bool   `json:"ok"`
	CurrentVersion string `json:"currentVersion"`
	LatestVersion  string `json:"latestVersion"`
	HasUpdate      bool   `json:"hasUpdate"`
	ReleaseDate    string `json:"releaseDate"`
	Notes          string `json:"notes"`
	DownloadURL    string `json:"downloadUrl"`
	SHA256         string `json:"sha256"`
	Error          string `json:"error,omitempty"`
}

var (
	reGDriveFileD  = regexp.MustCompile(`drive\.google\.com/file/d/([a-zA-Z0-9_-]+)`)
	reGDriveOpenID = regexp.MustCompile(`drive\.google\.com/(?:open|uc)\?[^#]*\bid=([a-zA-Z0-9_-]+)`)
	reDigits       = regexp.MustCompile(`\d+`)
)

// NormalizeDownloadURL turns Google Drive share links into direct binary download URLs.
func NormalizeDownloadURL(raw string, largeBinary bool) string {
	u := strings.TrimSpace(raw)
	if u == "" {
		return ""
	}
	var fileID string
	if m := reGDriveFileD.FindStringSubmatch(u); len(m) > 1 {
		fileID = m[1]
	} else if m := reGDriveOpenID.FindStringSubmatch(u); len(m) > 1 {
		fileID = m[1]
	}
	if fileID != "" {
		if largeBinary {
			return fmt.Sprintf("https://drive.usercontent.google.com/download?id=%s&export=download&confirm=t", fileID)
		}
		return fmt.Sprintf("https://drive.google.com/uc?export=download&id=%s", fileID)
	}
	return u
}

func CompareSemver(a, b string) int {
	parse := func(v string) [3]int {
		var out [3]int
		parts := reDigits.FindAllString(v, 3)
		for i := 0; i < len(parts) && i < 3; i++ {
			out[i], _ = strconv.Atoi(parts[i])
		}
		return out
	}
	pa, pb := parse(a), parse(b)
	for i := 0; i < 3; i++ {
		if pa[i] > pb[i] {
			return 1
		}
		if pa[i] < pb[i] {
			return -1
		}
	}
	return 0
}

func CheckAppUpdate(manifestURL, currentVer string) *UpdateCheckResult {
	u := NormalizeDownloadURL(manifestURL, false)
	if u == "" {
		return &UpdateCheckResult{OK: false, Error: "尚未設定 version.json 更新網址。"}
	}
	txt, err := httpGetText(u)
	if err != nil {
		return &UpdateCheckResult{OK: false, Error: fmt.Sprintf("無法讀取更新清單 (%v)", err)}
	}
	var m UpdateManifest
	if err := json.Unmarshal([]byte(txt), &m); err != nil {
		return &UpdateCheckResult{OK: false, Error: "更新清單 JSON 格式錯誤（請確認 Google Drive 連結已設為「知道連結的任何人可檢視」）。"}
	}
	if strings.TrimSpace(m.Version) == "" {
		return &UpdateCheckResult{OK: false, Error: "更新清單缺少 version 欄位。"}
	}
	return &UpdateCheckResult{
		OK:             true,
		CurrentVersion: currentVer,
		LatestVersion:  strings.TrimSpace(m.Version),
		HasUpdate:      CompareSemver(m.Version, currentVer) > 0,
		ReleaseDate:    m.ReleaseDate,
		Notes:          m.Notes,
		DownloadURL:    NormalizeDownloadURL(m.DownloadURL, true),
		SHA256:         strings.TrimSpace(m.SHA256),
	}
}

func cleanupOldBinary() {
	exe, err := os.Executable()
	if err != nil {
		return
	}
	_ = os.Remove(exe + ".old")
}

// ApplySelfUpdate downloads the updated binary, validates magic header + optional SHA-256,
// swaps the running executable safely (supported on Windows NTFS & Linux), and spawns the new binary.
func ApplySelfUpdate(downloadURL, expectedSHA256 string) error {
	u := NormalizeDownloadURL(downloadURL, true)
	if u == "" {
		return fmt.Errorf("缺少下載連結")
	}
	exePath, err := os.Executable()
	if err != nil {
		return fmt.Errorf("無法取得執行檔路徑: %w", err)
	}

	dlClient := &http.Client{Timeout: 120 * time.Second}
	req, err := http.NewRequest("GET", u, nil)
	if err != nil {
		return err
	}
	req.Header.Set("User-Agent", browserUA)
	resp, err := dlClient.Do(req)
	if err != nil {
		return fmt.Errorf("下載失敗: %w", err)
	}
	defer resp.Body.Close()
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		return fmt.Errorf("下載伺服器回應 HTTP %d", resp.StatusCode)
	}

	newPath := exePath + ".new"
	out, err := os.OpenFile(newPath, os.O_CREATE|os.O_WRONLY|os.O_TRUNC, 0o755)
	if err != nil {
		return fmt.Errorf("無法建立暫存檔（請檢查資料夾寫入權限）: %w", err)
	}

	hasher := sha256.New()
	limited := io.LimitReader(resp.Body, 120*1024*1024)
	n, copyErr := io.Copy(io.MultiWriter(out, hasher), limited)
	closeErr := out.Close()
	if copyErr != nil || closeErr != nil || n < 4096 {
		_ = os.Remove(newPath)
		return fmt.Errorf("下載檔案不完整 (%d bytes)", n)
	}

	// Verify executable magic bytes so an HTML error page never overwrites the .exe
	hdr := make([]byte, 4)
	f, err := os.Open(newPath)
	if err == nil {
		_, _ = f.Read(hdr)
		_ = f.Close()
	}
	if runtime.GOOS == "windows" {
		if hdr[0] != 'M' || hdr[1] != 'Z' {
			_ = os.Remove(newPath)
			return fmt.Errorf("下載內容不是有效的 Windows .exe 檔案（可能係網頁或權限受限）")
		}
	} else {
		if hdr[0] != 0x7f || hdr[1] != 'E' || hdr[2] != 'L' || hdr[3] != 'F' {
			_ = os.Remove(newPath)
			return fmt.Errorf("下載內容不是有效的執行檔")
		}
	}

	if expectedSHA256 != "" {
		got := hex.EncodeToString(hasher.Sum(nil))
		if !strings.EqualFold(got, strings.TrimSpace(expectedSHA256)) {
			_ = os.Remove(newPath)
			return fmt.Errorf("SHA-256 校驗不符（預期 %s，實際 %s）", expectedSHA256[:12], got[:12])
		}
	}

	oldPath := exePath + ".old"
	_ = os.Remove(oldPath)
	if err := os.Rename(exePath, oldPath); err != nil {
		_ = os.Remove(newPath)
		return fmt.Errorf("無法替換執行中程式: %w", err)
	}
	if err := os.Rename(newPath, exePath); err != nil {
		_ = os.Rename(oldPath, exePath)
		return fmt.Errorf("無法寫入新版本執行檔: %w", err)
	}

	// Launch updated binary after brief delay so this process can finish HTTP response & exit
	go func() {
		time.Sleep(800 * time.Millisecond)
		cmd := exec.Command(exePath, os.Args[1:]...)
		cmd.Stdout = os.Stdout
		cmd.Stderr = os.Stderr
		_ = cmd.Start()
		os.Exit(0)
	}()
	return nil
}
