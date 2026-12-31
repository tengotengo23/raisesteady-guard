//go:build !windows

package policy

import (
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"

	"raisesteady-guard/agent/internal/core"
)

// Versions up to 0.7.3 set a Firefox file aside when Firefox could not read it
// (policies.json.broken) and never put it back. That copy is the only exact
// original any of them left. Every value here is made up.

const unreadable = "{bad file\n"

// asideOf is a computer after such a version, with its copy beside the file.
func asideOf(t *testing.T, others map[string]any, folder bool, copied string) (*FileRegistry, string, string) {
	t.Helper()
	o := older{keys: ffEntries(true), file: guards(true, others), exact: true, folder: folder,
		ours: []string{"BlockAboutConfig", "DNSOverHTTPS", "DisablePrivateBrowsing"}}
	r, root := o.open(t)
	aside := filepath.Join(root, FirefoxMainFile) + ".broken"
	if err := os.WriteFile(aside, []byte(copied), 0o644); err != nil {
		t.Fatal(err)
	}
	return r, root, aside
}

func TestFileSetAsideByAnOlderVersionComesBack(t *testing.T) {
	t.Parallel()
	r, root, aside := asideOf(t, nil, false, unreadable)
	var st State
	applyFlush(t, r, &st, ffEntries(true))
	if got := policiesOf(t, root); got["BlockAboutConfig"] != true {
		t.Fatalf("Guard's settings are not in the file: %v", got)
	}
	if _, err := os.Stat(aside); err != nil {
		t.Fatalf("the only exact copy went while Guard is on: %v", err)
	}
	r = reopen(t, r) // a restart between the update and the removal
	applyFlush(t, r, &st, nil)
	got, err := os.ReadFile(filepath.Join(root, FirefoxMainFile))
	if err != nil || string(got) != unreadable {
		t.Fatalf("after removal: %q, %v; want the original %q", got, err, unreadable)
	}
	if left, _ := filepath.Glob(filepath.Join(root, FirefoxMainFile) + ".*"); len(left) != 0 {
		t.Errorf("left beside the original: %v", left)
	}
	// The bytes are the original's. Its owner and mode were never written down.
	if n := strings.Join(r.Notes(), "\n"); !strings.Contains(n, "owner and permissions") || strings.Contains(n, "rebuilt") {
		t.Errorf("the note does not say what is exact and what is not: %q", n)
	}
}

// On Fedora the system refused such a version every change after the
// installation (see refused), so the DNS lock of the installation is still in
// the file. The copy shows that Guard's file started empty: the lock is its
// own, and the original comes back.
func TestOwnLockGoesWhereTheOriginalWasSetAside(t *testing.T) {
	t.Parallel()
	for name, o := range refused {
		if o.ours == nil {
			continue // without a record nothing shows when the copy was made
		}
		t.Run(name, func(t *testing.T) {
			o.file, o.exact = guards(true, nil), true
			r, root := o.open(t)
			if err := os.WriteFile(filepath.Join(root, FirefoxMainFile)+aside, []byte(unreadable), 0o644); err != nil {
				t.Fatal(err)
			}
			var st State
			applyFlush(t, r, &st, ffEntries(false))
			if got := policiesOf(t, root); got["DNSOverHTTPS"] != nil || got["BlockAboutConfig"] != true {
				t.Errorf("after the update with the filter off: %v", got)
			}
			if q := r.Review(); len(q) != 0 {
				t.Errorf("a question without a doubt: %+v", q)
			}
			r = reopen(t, r)
			applyFlush(t, r, &st, nil)
			if got, err := os.ReadFile(filepath.Join(root, FirefoxMainFile)); err != nil || string(got) != unreadable {
				t.Errorf("after removal: %q, %v; want the original %q", got, err, unreadable)
			}
			if left, _ := filepath.Glob(filepath.Join(root, FirefoxMainFile) + ".*"); len(left) != 0 {
				t.Errorf("left beside the original: %v", left)
			}
		})
	}
}

// The copy is not the original where anything shows that it came later or
// holds more. Then it stays where it is, and the note names it.
func TestCopyOfAnOlderVersionIsNotTakenForTheOriginal(t *testing.T) {
	t.Parallel()
	guardFile := string(marshal(map[string]any{"policies": guards(true, nil)}))
	for name, tc := range map[string]struct {
		others map[string]any
		folder bool
		copied string
		left   string // the policies after removal, "" = no file
	}{
		"somebody made a new file since": {others: map[string]any{"DisablePocket": true}, copied: unreadable, left: `{"DisablePocket":true}`},
		"Guard made the folder":          {folder: true, copied: unreadable},
		"Guard's add-on is in it":        {copied: `{"policies":{"DisablePocket":true,"ExtensionSettings":{"` + core.PlaceholderFirefoxID + `":{}}`},
		"Firefox can read it":            {copied: pocket},
		"empty after a power cut":        {copied: ""},
		"zeros after a power cut":        {copied: "\x00\x00\x00\n"},
		"the start of Guard's file":      {copied: guardFile[:len(guardFile)/2]},
	} {
		t.Run(name, func(t *testing.T) {
			r, root, aside := asideOf(t, tc.others, tc.folder, tc.copied)
			var st State
			applyFlush(t, r, &st, ffEntries(true))
			applyFlush(t, r, &st, nil)
			if got := policiesOf(t, root); tc.left == "" && got != nil || tc.left != "" && !sameJSON(raw(got), []byte(tc.left)) {
				t.Errorf("after removal: %v, want %s", got, tc.left)
			}
			if b, err := os.ReadFile(aside); err != nil || string(b) != tc.copied {
				t.Errorf("the copy changed: %q, %v", b, err)
			}
			if !slices.ContainsFunc(r.Notes(), func(n string) bool { return strings.Contains(n, aside) }) {
				t.Error("nobody is told where the copy is")
			}
		})
	}
}

// A link at the copy's name is somebody's doing, never Guard's.
func TestLinkIsNeverTakenForTheCopy(t *testing.T) {
	t.Parallel()
	r, root, aside := asideOf(t, nil, false, unreadable)
	other := filepath.Join(root, "other")
	if err := os.Rename(aside, other); err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink(other, aside); err != nil {
		t.Fatal(err)
	}
	var st State
	applyFlush(t, r, &st, ffEntries(true))
	applyFlush(t, r, &st, nil)
	if got := policiesOf(t, root); got != nil {
		t.Errorf("a file came back through a link: %v", got)
	}
	if b, err := os.ReadFile(other); err != nil || string(b) != unreadable {
		t.Errorf("the file behind the link changed: %q, %v", b, err)
	}
}
