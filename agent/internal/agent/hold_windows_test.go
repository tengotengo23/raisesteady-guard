package agent

import (
	"os"
	"syscall"
	"testing"
)

// holdFile opens a file as a program does that shares it with nobody: until
// release, no other program can read, replace or delete it.
func holdFile(t *testing.T, name string) (release func()) {
	t.Helper()
	p, err := syscall.UTF16PtrFromString(name)
	if err != nil {
		t.Fatal(err)
	}
	h, err := syscall.CreateFile(p, syscall.GENERIC_READ, 0, nil, syscall.OPEN_EXISTING, syscall.FILE_ATTRIBUTE_NORMAL, 0)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := os.ReadFile(name); err == nil {
		t.Fatal("the test's own lock does not hold: the file can still be read")
	}
	return func() {
		if err := syscall.CloseHandle(h); err != nil {
			t.Error(err)
		}
	}
}
