//go:build !windows

package policy

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
)

// Guard keeps a copy when it meets text it cannot use, and names it in its log.
// The log goes with Guard and the copy stays, so the removal must name it again:
// it can hold the only settings of another program.
func TestRemovalNamesTheCopiesThatStay(t *testing.T) {
	t.Parallel()
	d := testData(t)
	cfg := allCfg(d, "9-12", false)
	full := Build(Inputs{Cfg: cfg, Data: d}, targetsFor(cfg))
	for name, change := range map[string]func(path string) error{
		"deleted file": os.Remove,
		"mistake in the file": func(path string) error {
			b, err := os.ReadFile(path)
			if err != nil {
				return err
			}
			return os.WriteFile(path, []byte(strings.Replace(string(b), ",", "", 1)), 0o644)
		},
	} {
		t.Run(name, func(t *testing.T) {
			r, root := newFiles(t)
			path := putShared(t, root, pocket, 0o644)
			var st State
			applyFlush(t, r, &st, full)
			if err := change(path); err != nil {
				t.Fatal(err)
			}
			applyFlush(t, r, &st, full)
			kept, _ := filepath.Glob(path + ".kept-*")
			if len(kept) != 1 {
				t.Fatalf("copies: %v", kept)
			}
			r = reopen(t, r) // the message of that day went into the log
			applyFlush(t, r, &st, nil)
			if _, err := os.Stat(kept[0]); err != nil {
				t.Fatalf("the copy went with Guard: %v", err)
			}
			if n := strings.Join(r.Notes(), "\n"); !strings.Contains(n, kept[0]) || !strings.Contains(n, "stays where it is") {
				t.Errorf("the removal does not say what it leaves: %q", n)
			}
		})
	}
	t.Run("nothing kept", func(t *testing.T) {
		r, root := newFiles(t)
		putShared(t, root, pocket, 0o644)
		var st State
		applyFlush(t, r, &st, full)
		applyFlush(t, r, &st, nil)
		if n := strings.Join(r.Notes(), "\n"); strings.Contains(n, "stays") {
			t.Errorf("a note without a reason: %q", n)
		}
	})
}
