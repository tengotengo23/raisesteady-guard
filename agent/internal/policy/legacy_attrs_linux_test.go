package policy

import (
	"errors"
	"path/filepath"
	"testing"

	"golang.org/x/sys/unix"
)

// A label or access list that somebody gave the file after 0.7.3 wrote it.
func TestUpdateKeepsAttributesSetSince(t *testing.T) {
	t.Parallel()
	for name, o := range legacies() {
		t.Run(name, func(t *testing.T) {
			r, root := o.open(t)
			path := filepath.Join(root, FirefoxMainFile)
			const attr, val = "user.lab", "made up"
			if err := unix.Lsetxattr(path, attr, []byte(val), 0); errors.Is(err, unix.ENOTSUP) {
				t.Skip("this file system has no user attributes")
			} else if err != nil {
				t.Fatal(err)
			}
			var st State
			applyFlush(t, r, &st, ffEntries(true))
			r = reopen(t, r)
			applyFlush(t, r, &st, nil)
			if got := string(readAttrs(path)[attr]); got != val {
				t.Errorf("after removal %s is %q, want %q", attr, got, val)
			}
		})
	}
}
