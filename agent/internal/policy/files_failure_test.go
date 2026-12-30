//go:build !windows

package policy

import (
	"os"
	"path/filepath"
	"reflect"
	"strings"
	"testing"
)

func TestFirefoxOwnershipAfterFailedFlush(t *testing.T) {
	const key = `Software\Policies\Mozilla\Firefox`
	base := Entry{Root: "HKLM", Key: key, Name: "DisablePrivateBrowsing", Val: Bool(true)}
	dns := Entry{Root: "HKLM", Key: key + `\DNSOverHTTPS`, Name: "Enabled", Val: Bool(true)}
	on, off := []Entry{base, dns}, []Entry{base}
	for _, tc := range []struct {
		name          string
		before, after []Entry
		ownFile       bool
		wantDNS       any
	}{
		{"enable DNS", off, on, false, map[string]any{"Enabled": true}},
		{"restore original DNS", on, off, false, map[string]any{"Enabled": false, "Locked": true}},
		{"remove own DNS", on, off, true, nil},
		{"restore shared file", on, nil, false, nil},
		{"delete own file", on, nil, true, nil},
	} {
		t.Run(tc.name, func(t *testing.T) {
			r, root := newFiles(t)
			path := filepath.Join(root, FirefoxMainFile)
			var original map[string]any
			if !tc.ownFile {
				if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
					t.Fatal(err)
				}
				const shared = `{"policies":{"DisableAppUpdate":true,"DisablePrivateBrowsing":false,"DNSOverHTTPS":{"Enabled":false,"Locked":true}}}`
				if err := os.WriteFile(path, []byte(shared), 0o644); err != nil {
					t.Fatal(err)
				}
				original = readJSON(t, path)
			}
			var st State
			applyFlush(t, r, &st, tc.before)
			installed := readJSON(t, path)
			ownership := func(r *FileRegistry) string {
				return string(marshal(imageFile{Ours: r.img.Ours, Theirs: r.img.Theirs, Written: r.img.Written}))
			}
			want := ownership(r)

			// Fail only the final operation, even when the test runs as root.
			r.Targets = []FileTarget{{Key: key, Firefox: true, Paths: []string{FirefoxMainFile}}}
			r.rename = func(string, string) error { return os.ErrPermission }
			r.remove = func(string) error { return os.ErrPermission }
			if res := Apply(r, &st, tc.after); len(res.Errors) != 0 {
				t.Fatal(res.Errors)
			}
			if err := r.Flush(); err == nil || !strings.Contains(err.Error(), os.ErrPermission.Error()) {
				t.Fatalf("expected failed file replacement, got %v", err)
			}
			if !reflect.DeepEqual(readJSON(t, path), installed) || ownership(r) != want {
				t.Error("failed flush changed Firefox policies or their ownership")
			}
			r, err := OpenFileRegistry(root, r.Image)
			if err != nil {
				t.Fatal(err)
			}
			if ownership(r) != want {
				t.Error("saved ownership advanced past the installed policy")
			}
			if err := r.Flush(); err != nil {
				t.Fatal(err)
			}
			if tc.after != nil {
				p := readJSON(t, path)["policies"].(map[string]any)
				if !reflect.DeepEqual(p["DNSOverHTTPS"], tc.wantDNS) || p["DisablePrivateBrowsing"] != true {
					t.Errorf("wrong policies after retry: %v", p)
				}
				if !tc.ownFile && p["DisableAppUpdate"] != true {
					t.Error("unrelated policy lost on retry")
				}
				applyFlush(t, r, &st, nil)
			}
			if len(r.img.Ours)+len(r.img.Theirs)+len(r.img.Written) != 0 {
				t.Error("ownership retained after uninstall")
			}
			if tc.ownFile {
				if _, err := os.Stat(path); !os.IsNotExist(err) {
					t.Errorf("Guard file still present after uninstall: %v", err)
				}
			} else if got := readJSON(t, path); !reflect.DeepEqual(got, original) {
				t.Errorf("uninstall did not restore the original file: %v", got)
			}
		})
	}
}
