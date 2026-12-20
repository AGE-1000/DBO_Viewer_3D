package main

import (
	"encoding/json"
	"errors"
	"fmt"
	"io/fs"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"time"
	"unicode"
)

func preferencesPath() (string, error) {
	dir, err := os.UserConfigDir()
	if err != nil {
		return "", err
	}
	return filepath.Join(dir, preferenceDir, preferenceFile), nil
}

func loadPreferences() (preferences, error) {
	var p preferences
	name, err := preferencesPath()
	if err != nil {
		return p, err
	}
	data, err := os.ReadFile(name)
	if errors.Is(err, fs.ErrNotExist) {
		return p, nil
	}
	if err != nil {
		return p, err
	}
	if err := json.Unmarshal(data, &p); err != nil {
		return p, err
	}
	return p, nil
}

func savePreferences(root, language string) error {
	name, err := preferencesPath()
	if err != nil {
		return err
	}
	dir := filepath.Dir(name)
	if err := os.MkdirAll(dir, 0o700); err != nil {
		return err
	}
	tmp, err := os.CreateTemp(dir, "settings-*.json")
	if err != nil {
		return err
	}
	tmpName := tmp.Name()
	encodeErr := json.NewEncoder(tmp).Encode(preferences{Root: root, Language: language})
	closeErr := tmp.Close()
	if err := errors.Join(encodeErr, closeErr); err != nil {
		_ = os.Remove(tmpName)
		return err
	}
	if err := os.Rename(tmpName, name); err != nil {
		_ = os.Remove(tmpName)
		return err
	}
	return nil
}

const (
	maxDiagnosticBytes   = 1600
	maxDiagnosticEntries = 512
)

func (d *diagnostics) add(format string, args ...any) {
	line := fmt.Sprintf(format, args...)
	line = strings.Map(func(r rune) rune {
		if unicode.IsControl(r) {
			return ' '
		}
		return r
	}, line)
	if len(line) > maxDiagnosticBytes {
		line = strings.ToValidUTF8(line[:maxDiagnosticBytes], "")
		line += "…"
	}
	line = time.Now().Format(time.RFC3339) + "  " + line

	d.mu.Lock()
	defer d.mu.Unlock()
	if len(d.entries) == maxDiagnosticEntries {
		copy(d.entries, d.entries[1:])
		d.entries = d.entries[:maxDiagnosticEntries-1]
		d.dropped++
	}
	d.entries = append(d.entries, line)
}

func (d *diagnostics) snapshot() string {
	d.mu.Lock()
	defer d.mu.Unlock()

	var b strings.Builder
	fmt.Fprintf(&b, "DBO Viewer 3D V%s | %s/%s\nPoczątek sesji: %s\n",
		appVersion, runtime.GOOS, runtime.GOARCH, d.started.Format(time.RFC3339))
	if d.dropped > 0 {
		fmt.Fprintf(&b, "Starsze wpisy pominięte po zapełnieniu bufora: %d\n", d.dropped)
	}
	for _, line := range d.entries {
		b.WriteString(line)
		b.WriteByte('\n')
	}
	return b.String()
}

func diagnosticError(err error) string {
	var pathErr *fs.PathError
	if errors.As(err, &pathErr) {
		return pathErr.Err.Error()
	}
	return err.Error()
}
