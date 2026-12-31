//go:build !windows

package policy

import (
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"syscall"
	"testing"
	"time"
)

// Version 0.7.3 wrote a shared Firefox file anew, as root's and open to all.
// What it had been before is lost. What the file is at the update is not: an
// administrator can have closed it, given it to a group or labelled it since.
// Every value here is made up.

// props are the properties of a file that an administrator can set.
type props struct {
	mode     os.FileMode
	uid, gid int
}

func propsOf(t *testing.T, p string) props {
	t.Helper()
	fi, err := os.Stat(p)
	if err != nil {
		t.Fatal(err)
	}
	uid, gid := owner(fi)
	return props{fi.Mode().Perm(), uid, gid}
}

// otherGroup is a group this account may give its files to, else its own.
func otherGroup() int {
	groups, _ := os.Getgroups()
	for _, g := range groups {
		if g != os.Getegid() {
			return g
		}
	}
	return os.Getegid()
}

// administered is a computer after 0.7.3 on which an administrator then closed
// the shared file to other accounts and gave it to a group.
func administered(t *testing.T, o older) (r *FileRegistry, path string, want props) {
	t.Helper()
	r, root := o.open(t)
	path = filepath.Join(root, FirefoxMainFile)
	if err := os.Chown(path, -1, otherGroup()); err != nil {
		t.Fatal(err)
	}
	if err := os.Chmod(path, 0o640); err != nil {
		t.Fatal(err)
	}
	return r, path, propsOf(t, path)
}

// legacies are the records with which 0.7.3 leaves somebody else's settings.
func legacies() map[string]older {
	names := []string{"BlockAboutConfig", "DNSOverHTTPS", "DisablePrivateBrowsing"}
	other := map[string]any{"DisablePocket": true}
	return map[string]older{
		"another setting beside Guard's": {keys: ffEntries(true), exact: true, ours: names, file: guards(true, other)},
		"the same setting, noted as theirs": {keys: ffEntries(true), exact: true, ours: names, file: guards(true, other),
			theirs: policies{"BlockAboutConfig": raw(false)}},
		"only a setting that Guard's hides": {keys: ffEntries(true), exact: true, ours: names, file: guards(true, nil),
			theirs: policies{"BlockAboutConfig": raw(false)}},
		"edited after Guard wrote it": {keys: ffEntries(true), ours: names, file: guards(true, other)},
	}
}

func TestUpdateKeepsWhatAnAdministratorSetSince(t *testing.T) {
	t.Parallel()
	for name, o := range legacies() {
		t.Run(name, func(t *testing.T) {
			t.Parallel()
			r, path, want := administered(t, o)
			var st State
			for range 3 { // the update, a restart, one more start
				applyFlush(t, r, &st, ffEntries(true))
				if got := propsOf(t, path); got.mode != 0o644 {
					t.Fatalf("a browser cannot read Guard's file: %+v", got)
				}
				r = reopen(t, r)
			}
			applyFlush(t, r, &st, nil)
			if got := propsOf(t, path); got != want {
				t.Errorf("after removal the file is %+v; the administrator had made it %+v", got, want)
			}
		})
	}
}

// The same with the power cut at every step of the update and of the removal.
func TestCutUpdateKeepsWhatAnAdministratorSetSince(t *testing.T) {
	t.Parallel()
	for name, o := range legacies() {
		for _, during := range []string{"update", "removal"} {
			for _, done := range []bool{false, true} {
				t.Run(fmt.Sprintf("%s, %s, step done %v", name, during, done), func(t *testing.T) {
					t.Parallel()
					for n := 1; cutOnce(t, o, during, n, done); n++ {
						if n > 40 {
							t.Fatal("the steps do not end")
						}
					}
				})
			}
		}
	}
}

// cutOnce cuts the power at step n and reports whether there was such a step.
func cutOnce(t *testing.T, o older, during string, n int, done bool) (cut bool) {
	t.Helper()
	r, path, want := administered(t, o)
	var st State
	entries := ffEntries(true)
	if during == "removal" {
		applyFlush(t, r, &st, entries)
		entries = nil
	}
	cutPower(r, n, done)
	cut = flushUntilCut(t, r, &st, entries)
	r = reopen(t, r)
	if during == "update" {
		applyFlush(t, r, &st, entries)
	}
	applyFlush(t, r, &st, nil)
	if got := propsOf(t, path); got != want {
		t.Errorf("cut at step %d: %+v, want %+v", n, got, want)
	}
	if !cut && n < 3 {
		t.Errorf("only %d steps were cut", n-1)
	}
	return cut
}

// A full disk stops the update before it changes the file or its properties,
// however often it is tried.
func TestFullDiskLeavesTheAdministratorsFile(t *testing.T) {
	t.Parallel()
	for name, o := range legacies() {
		t.Run(name, func(t *testing.T) {
			t.Parallel()
			r, path, want := administered(t, o)
			before, err := os.ReadFile(path)
			if err != nil {
				t.Fatal(err)
			}
			var st State
			for range 2 {
				r.store = func(string, []byte) error { return syscall.ENOSPC }
				Apply(r, &st, ffEntries(true))
				if err := r.Flush(); err == nil {
					t.Fatal("a full disk was not reported")
				}
				if b, err := os.ReadFile(path); err != nil || string(b) != string(before) || propsOf(t, path) != want {
					t.Fatalf("the file changed on a full disk: %v, %+v", err, propsOf(t, path))
				}
				r = reopen(t, r)
			}
			applyFlush(t, r, &st, ffEntries(true))
			applyFlush(t, r, &st, nil)
			if got := propsOf(t, path); got != want {
				t.Errorf("after the retry and the removal: %+v, want %+v", got, want)
			}
		})
	}
}

// What the update message tells an administrator who has a backup: put it over
// the file once the new version runs. Guard then has a true original again and
// gives exactly that back. The same goes for the copy 0.7.3 set aside.
func TestBackupPutOverTheFileComesBackExactly(t *testing.T) {
	t.Parallel()
	for name, backup := range map[string]string{"readable": spacedSeed, "one Firefox cannot read": unreadable} {
		t.Run(name, func(t *testing.T) {
			r, root := legacies()["another setting beside Guard's"].open(t)
			path := filepath.Join(root, FirefoxMainFile)
			var st State
			applyFlush(t, r, &st, ffEntries(true))
			if got := reopen(t, r).Rebuilt(); len(got) != 1 || got[0] != path {
				t.Fatalf("the parent page is not told about %s: %q", path, got)
			}

			saved := filepath.Join(root, "backup.json") // then: cp -a backup.json policies.json
			when := time.Date(2024, 2, 3, 4, 5, 6, 0, time.UTC)
			for _, p := range []string{saved, path} {
				if err := os.WriteFile(p, []byte(backup), 0o600); err != nil {
					t.Fatal(err)
				}
				if err := os.Chown(p, -1, otherGroup()); err != nil {
					t.Fatal(err)
				}
				if err := os.Chmod(p, 0o640); err != nil {
					t.Fatal(err)
				}
				if err := os.Chtimes(p, when, when); err != nil {
					t.Fatal(err)
				}
			}
			for range 2 {
				applyFlush(t, r, &st, ffEntries(true))
				if got := policiesOf(t, root); got["BlockAboutConfig"] != true {
					t.Fatalf("Guard's settings are gone: %v", got)
				}
				r = reopen(t, r)
				if got := r.Rebuilt(); len(got) != 0 {
					t.Fatalf("the parent page still warns about a true original: %q", got)
				}
			}
			r.Notes()
			applyFlush(t, r, &st, nil)
			b, err := os.ReadFile(path)
			fi, statErr := os.Stat(path)
			if err != nil || statErr != nil || string(b) != backup {
				t.Fatalf("after removal: %q, %v", b, err)
			}
			if propsOf(t, path) != propsOf(t, saved) || !fi.ModTime().Equal(when) {
				t.Errorf("after removal: %+v of %v, want %+v of %v", propsOf(t, path), fi.ModTime(), propsOf(t, saved), when)
			}
			if n := strings.Join(r.Notes(), "\n"); strings.Contains(n, "rebuilt") || strings.Contains(n, "not recorded") {
				t.Errorf("a true original is called a guess: %q", n)
			}
		})
	}
}

// The other command of the message: the administrator gives the copy that
// 0.7.3 made the right owner and permissions and moves it back in place.
func TestCopyMovedBackIsExactAndNothingStaysBeside(t *testing.T) {
	t.Parallel()
	r, root, copied := asideOf(t, nil, false, unreadable)
	path := filepath.Join(root, FirefoxMainFile)
	var st State
	applyFlush(t, r, &st, ffEntries(true))
	if got := r.Rebuilt(); len(got) != 1 || got[0] != path {
		t.Fatalf("the parent page is not told about %s: %q", path, got)
	}

	if err := os.Chown(copied, -1, otherGroup()); err != nil {
		t.Fatal(err)
	}
	if err := os.Chmod(copied, 0o640); err != nil {
		t.Fatal(err)
	}
	want := propsOf(t, copied)
	if err := os.Rename(copied, path); err != nil {
		t.Fatal(err)
	}
	for range 2 {
		applyFlush(t, r, &st, ffEntries(true))
		if got := policiesOf(t, root); got["BlockAboutConfig"] != true {
			t.Fatalf("Guard's settings are gone: %v", got)
		}
		r = reopen(t, r)
	}
	if got := r.Rebuilt(); len(got) != 0 {
		t.Fatalf("the parent page still warns about a true original: %q", got)
	}
	r.Notes()
	applyFlush(t, r, &st, nil)
	if b, err := os.ReadFile(path); err != nil || string(b) != unreadable || propsOf(t, path) != want {
		t.Errorf("after removal: %q, %v, %+v, want %q, %+v", b, err, propsOf(t, path), unreadable, want)
	}
	if _, err := os.Lstat(copied); !os.IsNotExist(err) {
		t.Errorf("something is left beside the file: %v", err)
	}
	if n := r.Notes(); len(n) != 0 {
		t.Errorf("notes about a file that is exact: %q", n)
	}
}

// Guard's own file, and an original this version has read itself, give the
// parent page nothing to say.
func TestOnlyRewrittenFilesAreCalledRebuilt(t *testing.T) {
	t.Parallel()
	names := []string{"BlockAboutConfig", "DNSOverHTTPS", "DisablePrivateBrowsing"}
	alone, _ := older{keys: ffEntries(true), exact: true, ours: names, file: guards(true, nil)}.open(t)
	original, root := newFiles(t)
	putShared(t, root, spacedSeed, 0o640)
	for name, r := range map[string]*FileRegistry{"only Guard's settings": alone, "an original": original} {
		var st State
		applyFlush(t, r, &st, ffEntries(true))
		if got := reopen(t, r).Rebuilt(); len(got) != 0 {
			t.Errorf("%s: %q", name, got)
		}
	}
}
