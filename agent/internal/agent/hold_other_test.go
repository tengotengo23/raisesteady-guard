//go:build !windows

package agent

import (
	"os"
	"testing"
)

// holdFile makes a file unreadable until release.
func holdFile(t *testing.T, name string) (release func()) {
	t.Helper()
	if err := os.Chmod(name, 0); err != nil {
		t.Fatal(err)
	}
	return func() {
		if err := os.Chmod(name, 0o600); err != nil {
			t.Error(err)
		}
	}
}
