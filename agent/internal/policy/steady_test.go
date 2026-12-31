//go:build !windows

package policy

import (
	"maps"
	"testing"
)

func TestSteadyRefreshTwoReaders(t *testing.T) {
	r, root := newFiles(t)
	observer, err := OpenFileRegistry(root, r.Image)
	if err != nil {
		t.Fatal(err)
	}
	var st State
	d := testData(t)
	cfg := allCfg(d, "9-12", false)
	for _, entries := range [][]Entry{Build(linuxInputs(cfg, d), targetsFor(cfg)), nil} {
		applyFlush(t, r, &st, entries)
		if err := observer.Refresh(); err != nil {
			t.Fatal(err)
		}
		called := 0
		observer.Steady(func(files map[string]string) {
			called++
			if !maps.Equal(files, r.Written()) || (len(files) == 0) != (entries == nil) {
				t.Fatal("inconsistent policy snapshot")
			}
		})
		if called != 1 {
			t.Fatal("missing snapshot")
		}
	}
}
