package agent

import (
	"errors"
	"os"
	"testing"

	"raisesteady-guard/agent/internal/core"
)

// TestCopyFollowsTheSettings: config.json can be newer than its copy. The
// versions before 0.9.0 write no copy, so after a failed update that was
// rolled back a parent changes the PIN and the limits in config.json alone; a
// power cut between the two files does the same. When config.json is damaged
// later, the copy must not bring back the old PIN, which a child may know, or
// the old limits.
func TestCopyFollowsTheSettings(t *testing.T) {
	t.Parallel()
	c := newPC(t)
	c.must(c.install) // PIN 2468, age 9-12
	cfg := c.onDisk()
	pin, err := core.HashPin("8642")
	if err != nil {
		t.Fatal(err)
	}
	cfg.Pin = pin
	cfg.Accounts[0].Settings.Band = "13-15"
	c.must(func() error { return core.SaveJSON(c.p.Config, cfg) })

	c.boot()
	c.halve(c.p.Config)

	if err := VerifyPin(c.p, "8642", nil); err != nil {
		t.Errorf("the parent's PIN: %v", err)
	}
	if err := VerifyPin(c.p, "2468", nil); !errors.Is(err, ErrWrongPin) {
		t.Errorf("the PIN from before: %v, want a refusal", err)
	}
	c.boot()
	if b := c.band(); b != "13-15" {
		t.Errorf("age band %q after the repair, want 13-15", b)
	}
}

// TestCopyIsNotWrittenForNothing: a start alone writes neither file again.
func TestCopyIsNotWrittenForNothing(t *testing.T) {
	t.Parallel()
	c := newPC(t)
	c.must(c.install)
	c.must(c.older)
	c.boot()
	look := func() (out []os.FileInfo) {
		for _, p := range []string{c.p.Config, c.p.Config + ".copy"} {
			i, err := os.Stat(p)
			if err != nil {
				t.Fatal(err)
			}
			out = append(out, i)
		}
		return out
	}
	before := look()
	c.boot()
	for i, now := range look() {
		if !os.SameFile(before[i], now) {
			t.Errorf("%s was written again", now.Name())
		}
	}
}
