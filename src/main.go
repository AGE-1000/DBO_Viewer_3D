package main

import (
	"bytes"
	"crypto/rand"
	"embed"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io/fs"
	"log"
	"mime"
	"net"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"time"
)

//go:embed web
var webFiles embed.FS

func jsonResponse(w http.ResponseWriter, v any) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	if err := json.NewEncoder(w).Encode(v); err != nil {
		log.Printf("json: %v", err)
	}
}

func main() {
	ln, err := net.Listen("tcp4", "127.0.0.1:0")
	if err != nil {
		launchError(err.Error())
		return
	}
	defer ln.Close()

	tokenBytes := make([]byte, 18)
	if _, err := rand.Read(tokenBytes); err != nil {
		launchError(err.Error())
		return
	}
	token := hex.EncodeToString(tokenBytes)
	host := ln.Addr().String()
	tokenPath := "/" + token + "/"
	baseURL := "http://" + host + tokenPath

	sub, err := fs.Sub(webFiles, "web")
	if err != nil {
		launchError(err.Error())
		return
	}
	files := http.FileServer(http.FS(sub))

	diag := &diagnostics{started: time.Now()}
	prefs, err := loadPreferences()
	if err != nil {
		diag.add("Odczyt ustawień: %s", diagnosticError(err))
	}
	var prefsMu sync.Mutex
	var catMu sync.RWMutex
	var cat *catalog
	exitCh := make(chan struct{})
	var exitOnce sync.Once
	requestExit := func() { exitOnce.Do(func() { close(exitCh) }) }

	// updatePreferences applies a mutation under the preferences mutex and only
	// commits it in memory after the file was saved successfully.
	updatePreferences := func(mutate func(*preferences)) error {
		prefsMu.Lock()
		defer prefsMu.Unlock()
		next := prefs
		mutate(&next)
		if err := savePreferences(next.Root, next.Language); err != nil {
			return err
		}
		prefs = next
		return nil
	}

	mux := http.NewServeMux()
	mux.HandleFunc("GET /api/diagnostics", func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "text/plain; charset=utf-8")
		_, _ = w.Write([]byte(diag.snapshot()))
	})
	mux.HandleFunc("POST /api/diagnostics", func(w http.ResponseWriter, r *http.Request) {
		var entry struct {
			Kind   string `json:"kind"`
			Detail string `json:"detail"`
		}
		if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 4096)).Decode(&entry); err != nil {
			http.Error(w, "Nieprawidłowy wpis diagnostyczny.", 400)
			return
		}
		switch entry.Kind {
		case "grafika", "mapa BSP", "mapa GWP", "podgląd", "błąd pola", "węzły DFF",
			"animacja spaceru", "błąd podglądu", "szczegóły mapy", "błąd interfejsu", "materiały modelu":
			diag.add("%s: %s", entry.Kind, entry.Detail)
			w.WriteHeader(http.StatusNoContent)
		default:
			http.Error(w, "Nieznany rodzaj wpisu.", 400)
		}
	})
	mux.HandleFunc("GET /api/preferences", func(w http.ResponseWriter, r *http.Request) {
		prefsMu.Lock()
		current := prefs
		jsonResponse(w, current)
		prefsMu.Unlock()
	})
	mux.HandleFunc("PUT /api/preferences", func(w http.ResponseWriter, r *http.Request) {
		var body struct {
			Language string `json:"language"`
		}
		err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 1024)).Decode(&body)
		if err != nil || len(body.Language) != 2 || (body.Language != "pl" && body.Language != "en") {
			http.Error(w, "Nieobsługiwany język.", 400)
			return
		}
		if err := updatePreferences(func(p *preferences) { p.Language = body.Language }); err != nil {
			diag.add("Zapis języka: %s", diagnosticError(err))
			http.Error(w, "Nie udało się zapamiętać języka.", 500)
			return
		}
		w.WriteHeader(http.StatusNoContent)
	})
	mux.HandleFunc("POST /api/browse", func(w http.ResponseWriter, r *http.Request) {
		prefsMu.Lock()
		lang := prefs.Language
		prefsMu.Unlock()
		dir, err := chooseDirectory(lang)
		if err != nil {
			diag.add("Wybór folderu: %s", diagnosticError(err))
			http.Error(w, err.Error(), 422)
			return
		}
		jsonResponse(w, map[string]string{"root": dir})
	})
	mux.HandleFunc("POST /api/scan", func(w http.ResponseWriter, r *http.Request) {
		var body struct {
			Root string `json:"root"`
		}
		if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 4096)).Decode(&body); err != nil {
			http.Error(w, "Wskaż folder klienta.", 400)
			return
		}
		root := strings.TrimSpace(body.Root)
		if root == "" {
			http.Error(w, "Wskaż folder klienta.", 400)
			return
		}
		cleaned := filepath.Clean(root)
		diag.add("Skanowanie folderu %q", filepath.Base(cleaned))
		scanned := scanCatalog(root, diag)
		if scanned == nil {
			const unavailable = "wybrana ścieżka nie jest dostępnym folderem"
			diag.add("Błąd skanowania: %s", unavailable)
			http.Error(w, unavailable, http.StatusUnprocessableEntity)
			return
		}
		if len(scanned.Entries) > 0 {
			if err := updatePreferences(func(p *preferences) { p.Root = cleaned }); err != nil {
				diag.add("Zapis ostatniego folderu: %s", diagnosticError(err))
				scanned.Warnings = append(scanned.Warnings, "Nie udało się zapamiętać folderu klienta.")
			}
		}
		catMu.Lock()
		cat = scanned
		catMu.Unlock()
		diag.add("Wynik skanowania: %d indeksów, %d modeli i światów, %d ostrzeżeń", scanned.Packs, len(scanned.Entries), len(scanned.Warnings))
		jsonResponse(w, scanned)
	})
	mux.HandleFunc("GET /api/asset/{id}", func(w http.ResponseWriter, r *http.Request) {
		catMu.RLock()
		current := cat
		catMu.RUnlock()
		id, err := parseIDPath(r.PathValue("id"))
		if current == nil || err != nil || id < 0 || id >= len(current.all) {
			http.Error(w, "404 page not found", 404)
			return
		}
		original := current.all[id]
		query := r.URL.Query()
		texture := query.Get("texture")
		lightmap := query.Get("lightmap")
		selected := original
		if lightmap != "" {
			selected = current.findBspLightMap(original, lightmap)
		} else if texture != "" {
			selected = current.findTexture(original, texture)
		}
		if selected == nil {
			http.Error(w, "404 page not found", 404)
			return
		}
		data, err := selected.read()
		if err != nil {
			if texture == "" && lightmap == "" {
				diag.add("Błąd odczytu %q z %q (pozycja %d, rozmiar %d): %s", selected.Path, filepath.Base(selected.file), selected.offset, selected.Size, diagnosticError(err))
			}
			http.Error(w, diagnosticError(err), 500)
			return
		}
		if selected.effect != nil {
			result, err := readEffectAsset(selected)
			if err != nil {
				http.Error(w, "Nie udało się odczytać warstw efektu.", 500)
				return
			}
			jsonResponse(w, map[string]any{"layers": result.layers, "sounds": result.sounds})
			return
		}
		ext := strings.ToLower(pathExt(selected.Path))
		mime := mime.TypeByExtension(ext)
		if mime == "" {
			mime = "application/octet-stream"
		}
		w.Header().Set("Content-Type", mime)
		w.Header().Set("X-Asset-Name", ext)
		http.ServeContent(w, r, selected.Name, time.Time{}, bytes.NewReader(data))
	})
	mux.HandleFunc("GET /api/overview/{id}", func(w http.ResponseWriter, r *http.Request) {
		catMu.RLock()
		current := cat
		catMu.RUnlock()
		id, err := parseIDPath(r.PathValue("id"))
		if current == nil || err != nil || id < 0 || id >= len(current.all) {
			http.Error(w, "404 page not found", 404)
			return
		}
		serveTerrainOverview(w, r, current, current.all[id], diag)
	})
	mux.HandleFunc("GET /api/fields/{world}", func(w http.ResponseWriter, r *http.Request) {
		catMu.RLock()
		current := cat
		catMu.RUnlock()
		if current == nil {
			http.Error(w, "404 page not found", 404)
			return
		}
		fields := current.Fields[strings.ToLower(r.PathValue("world"))]
		if fields == nil {
			fields = []*asset{}
		}
		jsonResponse(w, fields)
	})
	mux.HandleFunc("GET /api/field-properties/{world}", func(w http.ResponseWriter, r *http.Request) {
		catMu.RLock()
		current := cat
		catMu.RUnlock()
		if current == nil {
			http.Error(w, "404 page not found", 404)
			return
		}
		props := current.fieldProperties[strings.ToLower(r.PathValue("world"))]
		jsonResponse(w, props)
	})
	mux.HandleFunc("POST /api/exit", func(w http.ResponseWriter, r *http.Request) {
		w.WriteHeader(http.StatusNoContent)
		if flusher, ok := w.(http.Flusher); ok {
			flusher.Flush()
		}
		requestExit()
	})
	// All API routes live on the inner mux. The outer handler below validates
	// the capability token prefix before stripping it and delegating here.
	mux.Handle("/", files)

	entry := http.StripPrefix(strings.TrimSuffix(tokenPath, "/"), mux)
	outerHandler := http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Host != host || !strings.HasPrefix(r.URL.Path, tokenPath) {
			http.Error(w, "404 page not found", 404)
			return
		}
		if origin := r.Header.Get("Origin"); origin != "" && origin != "http://"+host {
			http.Error(w, "Niedozwolone źródło", http.StatusForbidden)
			return
		}
		w.Header().Set("Cache-Control", "no-store")
		w.Header().Set("X-Content-Type-Options", "nosniff")
		w.Header().Set("Referrer-Policy", "no-referrer")
		w.Header().Set("Content-Security-Policy", "default-src 'self'; connect-src 'self' blob: data:; img-src 'self' blob: data:; style-src 'self'; object-src 'none'; frame-ancestors 'none'; base-uri 'none'")
		entry.ServeHTTP(w, r)
	})

	server := &http.Server{Handler: outerHandler, ReadHeaderTimeout: 8 * time.Second}
	errCh := make(chan error, 1)
	go func() {
		if err := server.Serve(ln); err != nil && !errors.Is(err, http.ErrServerClosed) {
			errCh <- err
		}
	}()

	noBrowser := false
	for _, arg := range os.Args[1:] {
		if arg == "--no-browser" {
			noBrowser = true
			break
		}
	}
	if noBrowser {
		fmt.Fprintln(os.Stdout, baseURL)
		select {
		case <-exitCh:
			_ = server.Close()
			return
		case err := <-errCh:
			launchError(err.Error())
			return
		}
	}

	if err := runDesktop(baseURL, exitCh); err != nil {
		launchError(err.Error())
		return
	}
	_ = server.Close()
}

func parseIDPath(raw string) (int, error) {
	if raw == "" {
		return 0, errors.New("pusty identyfikator")
	}
	n := 0
	for _, r := range raw {
		if r < '0' || r > '9' {
			return 0, errors.New("nieprawidłowy identyfikator")
		}
		n = n*10 + int(r-'0')
		if n > 1<<30 {
			return 0, errors.New("identyfikator poza zakresem")
		}
	}
	return n, nil
}

func pathExt(p string) string {
	base := p
	if i := strings.LastIndexAny(base, "/\\"); i >= 0 {
		base = base[i+1:]
	}
	if dot := strings.LastIndexByte(base, '.'); dot >= 0 {
		return base[dot:]
	}
	return ""
}
