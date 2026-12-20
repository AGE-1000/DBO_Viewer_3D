//go:build !windows

package main

import "errors"

func chooseDirectory(string) (string, error) {
	return "", errors.New("wybór folderu jest dostępny tylko w systemie Windows")
}

func runDesktop(string, <-chan struct{}) error {
	return errors.New("host WebView2 jest dostępny tylko w systemie Windows")
}

func launchError(msg string) {}
