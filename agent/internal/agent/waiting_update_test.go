package agent

import (
	"bytes"
	"os"
	"reflect"
	"runtime"
	"testing"

	"raisesteady-guard/agent/internal/core"
)

// ownerSys can tell who installs Guard, as Linux can.
type ownerSys struct {
	storeSys
	owner string
}

func (s ownerSys) SetupOwner() string { return s.owner }

// Version 0.7.3 kept no note of who installed it. When nobody had finished its
// setup, the update has to name that person: the page lets nobody else set
// Guard up.
func TestUpdateWhileSetupWaits(t *testing.T) {
	fs, svc, d, p := setup(t)
	update := func(owner string) core.Config {
		t.Helper()
		_, fresh, err := PackageInstall(ownerSys{storeSys{fs}, owner}, svc, d, p, "/usr/lib/raisesteady-guard/raisesteady-guard", nil)
		if err != nil || fresh || !svc.running {
			t.Fatalf("fresh=%v running=%v err=%v", fresh, svc.running, err)
		}
		return loadCfg(t, p)
	}
	if _, _, err := PackageInstall(storeSys{fs}, svc, d, p, "/usr/lib/raisesteady-guard/raisesteady-guard", nil); err != nil {
		t.Fatal(err)
	}
	want := loadCfg(t, p)
	if !want.SetupPending || want.SetupOwner != "" {
		t.Fatalf("not the state of an older version: %+v", want)
	}

	// Nobody can be named (several administrators, nobody signed in).
	raw, _ := os.ReadFile(p.Config)
	update("")
	if now, _ := os.ReadFile(p.Config); !bytes.Equal(raw, now) {
		t.Fatal("the settings were written although nobody could be named")
	}

	want.SetupOwner = "1000"
	if got := update("1000"); !reflect.DeepEqual(got, want) {
		t.Fatalf("got  %+v\nwant %+v", got, want)
	}
	if c, err := core.LoadCopy[core.Config](p.Config); err != nil || c.SetupOwner != "1000" {
		t.Fatalf("copy: %v, owner %q", err, c.SetupOwner)
	}
	if got := update("1001"); got.SetupOwner != "1000" {
		t.Fatalf("a later update changed the owner to %q", got.SetupOwner)
	}

	// After the setup nobody is noted.
	done := want
	done.SetupPending, done.SetupOwner = false, ""
	if err := core.SaveKept(p.Config, done); err != nil {
		t.Fatal(err)
	}
	if got := update("1001"); got.SetupOwner != "" {
		t.Fatalf("a finished setup got the owner %q", got.SetupOwner)
	}
}

// When the note cannot be saved, the service goes on as before.
func TestUpdateWhileSetupWaitsOnAFullDisk(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("only Linux notes who installed Guard, and Windows ignores the mode of a folder")
	}
	fs, svc, d, p := setup(t)
	if _, _, err := PackageInstall(storeSys{fs}, svc, d, p, "/x", nil); err != nil {
		t.Fatal(err)
	}
	if err := os.Chmod(p.Dir, 0o500); err != nil {
		t.Fatal(err)
	}
	defer os.Chmod(p.Dir, 0o700)
	if _, _, err := PackageInstall(ownerSys{storeSys{fs}, "1000"}, svc, d, p, "/x", nil); err == nil {
		t.Fatal("no error")
	}
	if !svc.running {
		t.Fatal("the service rests after a failed update")
	}
}
