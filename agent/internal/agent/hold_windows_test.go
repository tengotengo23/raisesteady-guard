package agent

import (
	"os"
	"testing"

	"golang.org/x/sys/windows"
)

// holdFile opens a file and locks its content, as another program can: until
// release, nobody else can read, replace or delete it. It proves the lock
// first, so that the test never runs without the fault it is about.
func holdFile(t *testing.T, name string) (release func()) {
	t.Helper()
	p, err := windows.UTF16PtrFromString(name)
	if err != nil {
		t.Fatal(err)
	}
	h, err := windows.CreateFile(p, windows.GENERIC_READ|windows.GENERIC_WRITE, windows.FILE_SHARE_READ|windows.FILE_SHARE_WRITE, nil, windows.OPEN_EXISTING, windows.FILE_ATTRIBUTE_NORMAL, 0)
	if err != nil {
		t.Fatal(err)
	}
	const all = ^uint32(0)
	if err := windows.LockFileEx(h, windows.LOCKFILE_EXCLUSIVE_LOCK|windows.LOCKFILE_FAIL_IMMEDIATELY, 0, all, all, new(windows.Overlapped)); err != nil {
		t.Fatal(err)
	}
	if _, err := os.ReadFile(name); err == nil {
		t.Fatal("the test's own lock does not hold: the file can still be read")
	}
	return func() {
		if err := windows.UnlockFileEx(h, 0, all, all, new(windows.Overlapped)); err != nil {
			t.Error(err)
		}
		if err := windows.CloseHandle(h); err != nil {
			t.Error(err)
		}
	}
}
