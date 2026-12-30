//go:build !windows

package linuxsys

import (
	"os"
	"syscall"
)

// fromAdministrator reports whether only an administrator can have put a
// program there: it belongs to root and nobody else may write to it.
func fromAdministrator(fi os.FileInfo) bool {
	st, ok := fi.Sys().(*syscall.Stat_t)
	return ok && st.Uid == 0 && fi.Mode().Perm()&0o022 == 0
}
