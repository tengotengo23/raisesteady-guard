package core

import (
	"errors"
	"os"
	"path/filepath"
	"runtime"
	"testing"
	"time"
)

// A disk that is full or refuses writing must not give anybody endless tries:
// the older file on disk may not replace what this process already counted.
func TestWrongPinsLockWhenTheFileCannotBeWritten(t *testing.T) {
	if runtime.GOOS == "windows" || os.Geteuid() == 0 {
		t.Skip("needs a folder that refuses this account")
	}
	now := time.Date(2026, 12, 30, 10, 0, 0, 0, time.UTC)
	dir := t.TempDir()
	path := filepath.Join(dir, "lockout.json")
	l := &Lockout{Path: path, Now: func() time.Time { return now }}
	h, _ := HashPin("1234")
	if _, left, _, err := l.VerifyKey("parent", h, "0000"); err != nil || left != MaxTries-1 {
		t.Fatalf("first wrong PIN: left=%d err=%v", left, err)
	}
	if err := os.Chmod(dir, 0o500); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { os.Chmod(dir, 0o700) })
	for i := 2; i <= MaxTries; i++ {
		if ok, left, _, _ := l.VerifyKey("parent", h, "0000"); ok || left != MaxTries-i {
			t.Fatalf("wrong PIN %d: ok=%v left=%d, want %d", i, ok, left, MaxTries-i)
		}
	}
	if ok, _, _, err := l.VerifyKey("parent", h, "1234"); ok || !errors.Is(err, ErrLocked) {
		t.Fatalf("five wrong PINs must lock although nothing could be saved: ok=%v err=%v", ok, err)
	}
	if n, _ := l.Today(); n != MaxTries {
		t.Fatalf("the parent page tells %d wrong PINs today, want %d", n, MaxTries)
	}
	// With space again, the next change reaches the file and other programs.
	if err := os.Chmod(dir, 0o700); err != nil {
		t.Fatal(err)
	}
	l.VerifyKey("local", h, "0000")
	other := &Lockout{Path: path, Now: l.Now}
	if ok, _, _, err := other.VerifyKey("parent", h, "1234"); ok || !errors.Is(err, ErrLocked) {
		t.Fatalf("the lock must be in the file again: ok=%v err=%v", ok, err)
	}
	now = now.Add(LockFor + time.Second)
	if ok, _, _, err := l.VerifyKey("parent", h, "1234"); !ok || err != nil {
		t.Fatalf("the right PIN opens after the lock: ok=%v err=%v", ok, err)
	}
}

// A lock taken while the clock stood in the future lasts its quarter of an hour
// after the clock is right again, not until that future day.
func TestLockEndsAfterTheClockIsCorrected(t *testing.T) {
	now := time.Date(2028, 2, 3, 10, 0, 0, 0, time.UTC)
	path := filepath.Join(t.TempDir(), "lockout.json")
	l := &Lockout{Path: path, Now: func() time.Time { return now }}
	h, _ := HashPin("1234")
	for range MaxTries {
		l.VerifyKey("parent", h, "0000")
	}
	now = time.Date(2026, 12, 30, 10, 0, 0, 0, time.UTC)
	if ok, _, wait, err := l.VerifyKey("parent", h, "1234"); ok || !errors.Is(err, ErrLocked) || wait <= 0 || wait > LockFor {
		t.Fatalf("still locked, for a quarter of an hour at most: ok=%v err=%v wait=%v", ok, err, wait)
	}
	now = now.Add(5 * time.Minute)
	if _, _, wait, _ := l.VerifyKey("parent", h, "1234"); wait != LockFor-5*time.Minute {
		t.Fatalf("asking again must not start the wait anew: %v", wait)
	}
	now = now.Add(LockFor)
	if ok, _, _, err := (&Lockout{Path: path, Now: l.Now}).VerifyKey("parent", h, "1234"); !ok || err != nil {
		t.Fatalf("the right PIN opens after a quarter of an hour, also for another program: ok=%v err=%v", ok, err)
	}
}
