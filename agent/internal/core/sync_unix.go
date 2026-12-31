//go:build !windows

package core

import (
	"errors"
	"os"
	"syscall"
)

// SyncDir makes a rename in dir last through a power cut. A file system that
// cannot sync a folder is not an error: the rename itself is still whole.
func SyncDir(dir string) error {
	d, err := os.Open(dir)
	if err != nil {
		return err
	}
	defer d.Close()
	if err := d.Sync(); err != nil && !errors.Is(err, syscall.EINVAL) && !errors.Is(err, syscall.ENOTSUP) {
		return err
	}
	return nil
}
