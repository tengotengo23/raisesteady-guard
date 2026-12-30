package policy

import (
	"errors"
	"strings"

	"golang.org/x/sys/unix"
)

// readAttrs returns the extended attributes of a file: its SELinux label, its
// access list and whatever else someone attached to it. One that cannot be
// read is left out.
func readAttrs(path string) map[string][]byte {
	n, err := unix.Llistxattr(path, nil)
	if err != nil || n == 0 {
		return nil
	}
	list := make([]byte, n)
	if n, err = unix.Llistxattr(path, list); err != nil {
		return nil
	}
	out := map[string][]byte{}
	for _, name := range strings.Split(strings.TrimRight(string(list[:n]), "\x00"), "\x00") {
		size, err := unix.Lgetxattr(path, name, nil)
		if err != nil || name == "" {
			continue
		}
		v := make([]byte, size)
		if size, err = unix.Lgetxattr(path, name, v); err == nil {
			out[name] = v[:size]
		}
	}
	if len(out) == 0 {
		return nil
	}
	return out
}

// writeAttrs gives a file the attributes another one had. It tries them all
// and returns what could not be set.
func writeAttrs(path string, attrs map[string][]byte) error {
	var errs []error
	for name, v := range attrs {
		if err := unix.Lsetxattr(path, name, v, 0); err != nil {
			errs = append(errs, errors.New(name+": "+err.Error()))
		}
	}
	return errors.Join(errs...)
}
