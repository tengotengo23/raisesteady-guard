//go:build !windows

package linuxsys

import (
	"raisesteady-guard/agent/internal/guard"
	"testing"
)

func TestGraphicalInstaller(t *testing.T) {
	f := FS{Root: t.TempDir()}
	write(t, f.Root, "etc/passwd", passwd)
	write(t, f.Root, "etc/group", "wheel:x:10:mum,kid\n")
	mum, _ := f.UserByUID(1000)
	kid, _ := f.UserByUID(1001)
	if f.desktopOwner([]User{mum}) != "1000" || f.desktopOwner([]User{mum, kid}) != "" || f.desktopOwner(nil) != "" {
		t.Fatal("ambiguous installer")
	}
	write(t, f.Root, "etc/group", "wheel:x:10:mum\n")
	if f.desktopOwner([]User{kid}) != "" {
		t.Fatal("standard account")
	}
}
func TestClosedProfiles(t *testing.T) {
	in := map[string]string{"etc/opt/chrome/managed/test": "chrome-only", "etc/chromium/policies/test": "chromium-only", "etc/firefox/policies/test": "ff", "unrelated": ""}
	out := ClosedFor(in)
	if len(out) != 3 || out["chrome"] != "chrome-only" || out["chromium"] != "chromium-only" || out["firefox"] != "ff" || browserOf("etc/other") != "" {
		t.Fatal("mapping")
	}
	if !Unverified(guard.Proc{Path: unverified + "browser"}) || Unverified(guard.Proc{Path: "/bin/program"}) {
		t.Fatal("verification flags")
	}
}
