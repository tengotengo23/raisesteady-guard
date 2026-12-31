//go:build !windows

package policy

import (
	"errors"
	"os"
	"syscall"
	"time"
)

// owner returns the account and group a file belongs to.
func owner(fi os.FileInfo) (uid, gid int) {
	if st, ok := fi.Sys().(*syscall.Stat_t); ok {
		return int(st.Uid), int(st.Gid)
	}
	return 0, 0
}

// lockDir waits until no other Guard process is changing the policy files: a
// package update and "apply-once" run beside the service. The lock ends with
// the process, so a crash or a power cut never leaves it behind.
func lockDir(dir string, wait time.Duration) (unlock func(), err error) {
	d, err := os.Open(dir)
	if err != nil {
		return nil, err
	}
	for end := time.Now().Add(wait); ; time.Sleep(50 * time.Millisecond) {
		err = syscall.Flock(int(d.Fd()), syscall.LOCK_EX|syscall.LOCK_NB)
		switch {
		case err == nil:
			return func() { d.Close() }, nil
		case errors.Is(err, syscall.EINTR):
		case !errors.Is(err, syscall.EWOULDBLOCK):
			// This file system has no locks. Working without one is what
			// Guard did before; not working at all would be worse.
			d.Close()
			return func() {}, nil
		case time.Now().After(end):
			d.Close()
			return nil, errors.New("another Guard process is changing the policy files; try again in a moment")
		}
	}
}
