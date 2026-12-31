//go:build !windows

package policy

import (
	"bytes"
	"errors"
	"os"
	"path/filepath"
	"strings"
	"syscall"
	"testing"
)

// The legacy writer merged a valid fixture and saved ownership but no byte
// preimage. Its serialized output cannot distinguish two layouts of one input.
const spacedSeed = " { \"policies\" : { \"DisablePocket\" : true } }\n"

func TestLegacyRestorationDisclosesLostLayout(t *testing.T) {
	for _, mode := range []string{"off", "on", "switch"} {
		t.Run(mode, func(t *testing.T) {
			dns := mode != "off"
			old := older{
				keys: ffEntries(dns), exact: true,
				ours: []string{"BlockAboutConfig", "DisablePrivateBrowsing", FirefoxDNS},
				file: guards(dns, map[string]any{"DisablePocket": true}),
			}
			r, root := old.open(t)
			var st State
			applyFlush(t, r, &st, ffEntries(dns))
			if mode == "switch" {
				applyFlush(t, r, &st, ffEntries(false))
			}
			r = reopen(t, r)
			applyFlush(t, r, &st, nil)
			actual, err := os.ReadFile(filepath.Join(root, FirefoxMainFile))
			if err != nil || !sameJSON(actual, []byte(spacedSeed)) {
				t.Fatal("lost settings on migration")
			}
			if bytes.Equal(actual, []byte(spacedSeed)) {
				t.Fatal("fixture no longer exercises missing preimage")
			}
			if !strings.Contains(strings.Join(r.Notes(), "\n"), "original formatting") {
				t.Fatal("removal did not disclose that the original formatting was unavailable")
			}
		})
	}
}

func TestUnchangedPrimaryRepairsRecoveryCopy(t *testing.T) {
	for _, mode := range []string{"missing", "corrupt"} {
		t.Run(mode, func(t *testing.T) {
			r, root := newFiles(t)
			path := putShared(t, root, spacedSeed, 0o640)
			var st State
			applyFlush(t, r, &st, ffEntries(true))
			secondary := r.Image + ".copy"
			if mode == "missing" {
				if err := os.Remove(secondary); err != nil {
					t.Fatal(err)
				}
			} else if err := os.WriteFile(secondary, []byte("{bad"), 0o600); err != nil {
				t.Fatal(err)
			}
			applyFlush(t, r, &st, ffEntries(true))
			a, err := os.ReadFile(r.Image)
			if err != nil {
				t.Fatal(err)
			}
			b, err := os.ReadFile(secondary)
			if err != nil || !bytes.Equal(a, b) {
				t.Fatal("a stable refresh did not recover the secondary image")
			}
			if mode == "corrupt" {
				old, err := os.ReadFile(secondary + ".damaged")
				if err != nil || string(old) != "{bad" {
					t.Fatal("lost the damaged secondary")
				}
			}
			if err := os.Remove(r.Image); err != nil {
				t.Fatal(err)
			}
			r = reopen(t, r)
			applyFlush(t, r, &st, nil)
			got, err := os.ReadFile(path)
			fi, statErr := os.Stat(path)
			if err != nil || statErr != nil || string(got) != spacedSeed || fi.Mode().Perm() != 0o640 {
				t.Fatal("original content or mode lost after primary loss")
			}
			if strings.Contains(strings.Join(r.Notes(), "\n"), "original formatting") {
				t.Fatal("false warning for a full backup")
			}
		})
	}
}

func TestRecoveryLowSpace(t *testing.T) {
	for _, mode := range []string{"before-plan", "before-replace", "before-restore"} {
		t.Run(mode, func(t *testing.T) {
			r, root := newFiles(t)
			path := putShared(t, root, spacedSeed, 0o640)
			var st State
			want := ffEntries(true)
			if mode == "before-restore" {
				applyFlush(t, r, &st, want)
				want = nil
			}
			before, err := os.ReadFile(path)
			if err != nil {
				t.Fatal(err)
			}
			if mode == "before-plan" {
				r.store = func(string, []byte) error { return syscall.ENOSPC }
			} else {
				rename := r.rename
				r.rename = func(a, b string) error {
					if b == path {
						return syscall.ENOSPC
					}
					return rename(a, b)
				}
			}
			Apply(r, &st, want)
			err = r.Flush()
			if err == nil || !(errors.Is(err, syscall.ENOSPC) || strings.Contains(err.Error(), syscall.ENOSPC.Error())) {
				t.Fatal("missing storage error")
			}
			after, err := os.ReadFile(path)
			if err != nil || !bytes.Equal(before, after) {
				t.Fatal("changed file during failed write")
			}
			r = reopen(t, r)
			applyFlush(t, r, &st, want)
			applyFlush(t, r, &st, nil)
			applyFlush(t, r, &st, nil)
			got, err := os.ReadFile(path)
			if err != nil || string(got) != spacedSeed {
				t.Fatal("retry lost original bytes")
			}
		})
	}
}
