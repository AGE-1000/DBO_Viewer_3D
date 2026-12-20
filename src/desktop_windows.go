//go:build windows

package main

import (
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"runtime"
	"sync/atomic"
	"syscall"
	"unsafe"

	webview2 "github.com/jchv/go-webview2"
	"github.com/jchv/go-webview2/webviewloader"
	"golang.org/x/sys/windows"
)

var (
	desktopHWND atomic.Uintptr

	shell32                 = syscall.NewLazyDLL("shell32.dll")
	ole32                   = syscall.NewLazyDLL("ole32.dll")
	user32                  = syscall.NewLazyDLL("user32.dll")
	procCoInitializeEx      = ole32.NewProc("CoInitializeEx")
	procCoUninitialize      = ole32.NewProc("CoUninitialize")
	procSHBrowseForFolderW  = shell32.NewProc("SHBrowseForFolderW")
	procSHGetPathFromIDList = shell32.NewProc("SHGetPathFromIDListEx")
	procCoTaskMemFree       = ole32.NewProc("CoTaskMemFree")
	procMessageBoxW         = user32.NewProc("MessageBoxW")
)

const (
	// BIF_RETURNONLYFSDIRS | BIF_EDITBOX | BIF_NEWDIALOGSTYLE
	browseFlags = 0x0001 | 0x0010 | 0x0040
)

// chooseDirectory opens the native Windows folder picker. `language` mirrors
// the frontend's selected locale ("en" uses the English title, otherwise Polish).
func chooseDirectory(language string) (string, error) {
	runtime.LockOSThread()
	defer runtime.UnlockOSThread()

	// COINIT_APARTMENTTHREADED = 0x2. A failure is tolerated: the shell dialog
	// can still work when COM was already initialized in another mode.
	_, _, _ = procCoInitializeEx.Call(0, 2)
	defer procCoUninitialize.Call()

	title := "Wskaż rozpakowany folder klienta Dragon Ball Online"
	if language == "en" {
		title = "Select the extracted Dragon Ball Online client folder"
	}
	titlePtr, err := syscall.UTF16PtrFromString(title)
	if err != nil {
		return "", err
	}
	var displayName [260]uint16
	info := browseInfo{
		owner:       desktopHWND.Load(),
		displayName: &displayName[0],
		title:       titlePtr,
		flags:       browseFlags,
	}
	pidl, _, _ := procSHBrowseForFolderW.Call(uintptr(unsafe.Pointer(&info)))
	if pidl == 0 {
		return "", errors.New("nie udało się otworzyć okna wyboru folderu")
	}
	defer procCoTaskMemFree.Call(pidl)

	var buffer [32768]uint16
	ok, _, _ := procSHGetPathFromIDList.Call(pidl, uintptr(unsafe.Pointer(&buffer[0])), uintptr(len(buffer)), 0)
	if ok == 0 {
		return "", errors.New("wybrany folder nie ma dostępnej ścieżki")
	}
	return syscall.UTF16ToString(buffer[:]), nil
}

// runDesktop starts the WebView2 host and blocks in its message loop.
func runDesktop(url string, exitCh <-chan struct{}) error {
	runtime.LockOSThread()
	defer runtime.UnlockOSThread()

	version, err := webviewloader.GetInstalledVersion()
	if err != nil {
		return fmt.Errorf("Nie udało się sprawdzić Microsoft Edge WebView2 Runtime.\n%w", err)
	}
	if version == "" {
		return errors.New("Brakuje Microsoft Edge WebView2 Runtime. Zainstaluj wersję Evergreen x64 ze strony Microsoft i ponownie uruchom DBO Viewer.")
	}
	cache, err := os.UserCacheDir()
	if err != nil {
		return fmt.Errorf("Nie można ustalić katalogu profilu aplikacji.\n%w", err)
	}
	profileDir := filepath.Join(cache, preferenceDir, "WebView2")
	if err := os.MkdirAll(profileDir, 0o700); err != nil {
		return fmt.Errorf("Nie można otworzyć katalogu profilu aplikacji.\n%w", err)
	}
	view := webview2.NewWithOptions(webview2.WebViewOptions{
		DataPath: profileDir,
		WindowOptions: webview2.WindowOptions{
			Title:  appTitle,
			Width:  1200,
			Height: 760,
			Center: true,
		},
	})
	if view == nil {
		return errors.New("Nie udało się utworzyć okna podglądu WebView2.")
	}
	desktopHWND.Store(uintptr(view.Window()))
	// Make 640x450 the minimum window size.
	view.SetSize(640, 450, webview2.HintMin)
	view.Navigate(url)

	done := make(chan struct{})
	defer close(done)
	go func() {
		select {
		case <-exitCh:
			view.Destroy()
		case <-done:
		}
	}()
	view.Run()
	return nil
}

func launchError(msg string) {
	titlePtr, _ := syscall.UTF16PtrFromString(appTitle)
	msgPtr, _ := syscall.UTF16PtrFromString(msg)
	_, _, _ = procMessageBoxW.Call(0, uintptr(unsafe.Pointer(msgPtr)), uintptr(unsafe.Pointer(titlePtr)), 0x10)
	_ = windows.GetCurrentProcessId // keep x/sys/windows linked for WebView2's helper package
}
