package core

import (
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"time"
)

// Beside a file that SaveKept writes stand its copy and, when it was found
// damaged once, the bytes it had then.
const (
	copyExt    = ".copy"
	damagedExt = ".damaged"
)

// tempPrefix starts the name of a file that WriteFileAtomic has not moved into
// place yet.
const tempPrefix = ".tmp-"

// ClearTemp removes what a power cut left in dir of files that were being
// written: each is a second copy of the settings or of a child's report, and
// nothing else would delete it. A file younger than age may still be in use.
func ClearTemp(dir string, age time.Duration) {
	entries, err := os.ReadDir(dir)
	if err != nil {
		return
	}
	for _, e := range entries {
		if !e.Type().IsRegular() || !strings.HasPrefix(e.Name(), tempPrefix) {
			continue
		}
		// A date in the future was written while the clock was wrong.
		if info, err := e.Info(); err == nil && time.Since(info.ModTime()).Abs() > age {
			_ = os.Remove(filepath.Join(dir, e.Name()))
		}
	}
}

// ErrDamaged means that neither a file nor its copy has usable content.
var ErrDamaged = errors.New("the content is damaged and there is no usable copy")

// LoadKept reads what SaveKept wrote. When the content is damaged, the copy
// counts and fromCopy is true. A missing file stays missing (os.ErrNotExist),
// and one that cannot be opened is an error of its own: its content may be
// fine. LoadKept writes nothing.
func LoadKept[T any](path string) (v T, fromCopy bool, err error) {
	v, damaged, err := loadObject[T](path)
	if !damaged {
		return v, false, err
	}
	if c, err := LoadCopy[T](path); err == nil {
		return c, true, nil
	}
	return v, false, fmt.Errorf("%s: %w", filepath.Base(path), ErrDamaged)
}

// LoadCopy reads the copy alone.
func LoadCopy[T any](path string) (T, error) {
	v, _, err := loadObject[T](path + copyExt)
	return v, err
}

// SaveKept writes v to path and then to the copy. A copy that cannot be
// written goes: an old one could bring back an old PIN or permission.
func SaveKept(path string, v any) error {
	if err := SaveJSON(path, v); err != nil {
		return err
	}
	if err := SaveJSON(path+copyExt, v); err != nil {
		_ = os.Remove(path + copyExt)
	}
	return nil
}

// SetAside keeps the bytes of a damaged file beside it, before the file is
// written again.
func SetAside(path string) error {
	b, err := os.ReadFile(path)
	if err != nil {
		return err
	}
	return WriteFileAtomic(path+damagedExt, b)
}

// loadObject reads one JSON object. A zeroed block, half a file and even a
// plain null are damage; encoding/json alone would take the last for a value.
func loadObject[T any](path string) (v T, damaged bool, err error) {
	b, err := os.ReadFile(path)
	if err != nil {
		return v, false, err
	}
	if !bytes.HasPrefix(bytes.TrimLeft(b, " \t\r\n"), []byte("{")) {
		return v, true, errors.New("not a JSON object")
	}
	var full T
	if err := json.Unmarshal(b, &full); err != nil {
		return v, true, err
	}
	return full, false, nil
}
