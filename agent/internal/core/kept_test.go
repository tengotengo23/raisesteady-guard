package core

import (
	"errors"
	"os"
	"path/filepath"
	"slices"
	"testing"
	"time"
)

type keptThing struct {
	N int `json:"n"`
}

// A file that a power cut or a bad disk left damaged is read from its copy. A
// file that is missing stays missing, and reading never writes.
func TestLoadKept(t *testing.T) {
	const good, older = `{"n":2}`, `{"n":1}`
	for name, c := range map[string]struct {
		file, copy string // "-" = missing
		n          int
		fromCopy   bool
		err        error
	}{
		"both there":         {good, older, 2, false, nil},
		"no copy":            {good, "-", 2, false, nil},
		"empty":              {"", older, 1, true, nil},
		"cut short":          {`{"n":`, older, 1, true, nil},
		"zeros":              {"\x00\x00\x00\x00", older, 1, true, nil},
		"null":               {"null", older, 1, true, nil},
		"another type":       {`[1]`, older, 1, true, nil},
		"damaged, no copy":   {`{"n":`, "-", 0, false, ErrDamaged},
		"both damaged":       {`{"n":`, "{", 0, false, ErrDamaged},
		"missing":            {"-", older, 0, false, os.ErrNotExist},
		"missing altogether": {"-", "-", 0, false, os.ErrNotExist},
	} {
		dir := t.TempDir()
		path := filepath.Join(dir, "thing.json")
		for p, s := range map[string]string{path: c.file, path + copyExt: c.copy} {
			if s != "-" {
				if err := os.WriteFile(p, []byte(s), 0o600); err != nil {
					t.Fatal(err)
				}
			}
		}
		v, fromCopy, err := LoadKept[keptThing](path)
		if v.N != c.n || fromCopy != c.fromCopy || !errors.Is(err, c.err) {
			t.Errorf("%s: %+v %v %v", name, v, fromCopy, err)
		}
		for p, s := range map[string]string{path: c.file, path + copyExt: c.copy} {
			if b, err := os.ReadFile(p); s == "-" != os.IsNotExist(err) || s != "-" && string(b) != s {
				t.Errorf("%s: reading changed %s", name, filepath.Base(p))
			}
		}
	}
}

// A file that cannot be read says nothing about its content: the copy may be
// older than it, so it is not used.
func TestLoadKeptUnreadable(t *testing.T) {
	path := filepath.Join(t.TempDir(), "thing.json")
	if err := SaveKept(path, keptThing{3}); err != nil {
		t.Fatal(err)
	}
	if err := os.Remove(path); err != nil {
		t.Fatal(err)
	}
	if err := os.Mkdir(path, 0o700); err != nil { // reading a folder fails
		t.Fatal(err)
	}
	if _, fromCopy, err := LoadKept[keptThing](path); err == nil || fromCopy || errors.Is(err, ErrDamaged) || os.IsNotExist(err) {
		t.Errorf("%v %v", fromCopy, err)
	}
}

func TestSaveKept(t *testing.T) {
	path := filepath.Join(t.TempDir(), "thing.json")
	for n := 1; n < 3; n++ {
		if err := SaveKept(path, keptThing{n}); err != nil {
			t.Fatal(err)
		}
		for _, load := range []func(string) (keptThing, error){
			LoadCopy[keptThing],
			func(p string) (keptThing, error) { v, _, err := LoadKept[keptThing](p); return v, err },
		} {
			if v, err := load(path); err != nil || v.N != n {
				t.Errorf("%+v %v, want %d", v, err, n)
			}
		}
	}
	// A copy that cannot be renewed would be out of date: better none.
	if err := os.Remove(path + copyExt); err != nil {
		t.Fatal(err)
	}
	if err := os.Mkdir(path+copyExt, 0o700); err != nil {
		t.Fatal(err)
	}
	if err := SaveKept(path, keptThing{7}); err != nil {
		t.Errorf("the file itself is saved, but: %v", err)
	}
	if v, _, err := LoadKept[keptThing](path); err != nil || v.N != 7 {
		t.Errorf("%+v %v", v, err)
	}
}

func TestSetAside(t *testing.T) {
	path := filepath.Join(t.TempDir(), "thing.json")
	if err := os.WriteFile(path, []byte("{half"), 0o600); err != nil {
		t.Fatal(err)
	}
	if err := SetAside(path); err != nil {
		t.Fatal(err)
	}
	if b, err := os.ReadFile(path + damagedExt); err != nil || string(b) != "{half" {
		t.Errorf("%q %v", b, err)
	}
	if err := SetAside(filepath.Join(t.TempDir(), "missing.json")); err != nil && !os.IsNotExist(err) {
		t.Error(err)
	}
}

// A power cut while a file is being written leaves a second copy of the settings
// or of a child's report. It goes; everything else in the folder stays.
func TestClearTemp(t *testing.T) {
	dir := t.TempDir()
	now := time.Now()
	for name, at := range map[string]time.Time{
		".tmp-old":     now.Add(-time.Hour),
		".tmp-future":  now.Add(48 * time.Hour), // the clock was wrong when it was written
		".tmp-current": now,
		"config.json":  now.Add(-time.Hour),
		"a.tmp-b":      now.Add(-time.Hour),
	} {
		p := filepath.Join(dir, name)
		if err := os.WriteFile(p, []byte("{}"), 0o600); err != nil {
			t.Fatal(err)
		}
		if err := os.Chtimes(p, at, at); err != nil {
			t.Fatal(err)
		}
	}
	if err := os.Mkdir(filepath.Join(dir, ".tmp-folder"), 0o700); err != nil {
		t.Fatal(err)
	}
	ClearTemp(dir, time.Minute)
	entries, err := os.ReadDir(dir)
	if err != nil {
		t.Fatal(err)
	}
	var left []string
	for _, e := range entries {
		left = append(left, e.Name())
	}
	if want := []string{".tmp-current", ".tmp-folder", "a.tmp-b", "config.json"}; !slices.Equal(left, want) {
		t.Fatalf("left %v, want %v", left, want)
	}
	ClearTemp(filepath.Join(dir, "missing"), time.Minute) // no folder, nothing to do
}
