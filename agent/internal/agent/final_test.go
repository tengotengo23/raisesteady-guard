package agent

import (
	"os"
	"path/filepath"
	"raisesteady-guard/agent/internal/core"
	"raisesteady-guard/agent/internal/store"
	"strings"
	"testing"
)

type closedFolderSys struct{ *fakeSys }

func (*closedFolderSys) ClosedFolders() map[string]string {
	return map[string]string{"chrome": "/etc/opt/chrome"}
}
func TestClosedFolderScoped(t *testing.T) {
	sys, svc, d, paths := setup(t)
	if _, err := Install(sys, svc, d, paths, InstallOptions{Accounts: kidOn, Band: "9-12", Pin: "2468"}, nil); err != nil {
		t.Fatal(err)
	}
	a, err := Load(&closedFolderSys{sys}, d, paths, nil)
	if err != nil {
		t.Fatal(err)
	}
	a.Detect()
	a.Store.AddUsage(kidOn, store.Usage{Browser: "chrome", ExtensionVersion: "0.9.0"})
	found := false
	for _, b := range a.BrowserStatus() {
		if b.Name == "Google Chrome" {
			found = true
			if b.State != "unverified" {
				t.Error("closed Chrome marked", b.State)
			}
		} else if b.State == "unverified" {
			t.Error("unrelated", b.Name)
		}
	}
	if !found {
		t.Fatal("fixture missing")
	}
}
func TestPendingOldImage(t *testing.T) {
	c := &filesPC{newPC(t), t.TempDir()}
	ff := filepath.Join(c.root, ffFile)
	const original = `{"policies":{"DisablePocket":true}}`
	if e := os.MkdirAll(filepath.Dir(ff), 0755); e != nil {
		t.Fatal(e)
	}
	if e := os.WriteFile(ff, []byte(original), 0644); e != nil {
		t.Fatal(e)
	}
	c.must(c.install)
	a, e := Load(c.sys2(), c.data, c.p, nil)
	if e != nil {
		t.Fatal(e)
	}
	if c.firefox()["DNSOverHTTPS"] == nil {
		t.Fatal("missing legacy state")
	}
	cfg := a.Config()
	cfg.SetupPending = true
	cfg.Pin = core.Config{}.Pin
	if e = a.writeConfig(cfg); e != nil {
		t.Fatal(e)
	}
	for range 2 {
		if r := a.Apply(false); len(r.Errors) > 0 {
			t.Fatal("pending cleanup failed")
		}
	}
	if b, e := os.ReadFile(ff); e != nil || string(b) != original {
		t.Fatal("prior policy not restored")
	}
}
func TestReviewRoutePresent(t *testing.T) {
	b, e := os.ReadFile("../../main.go")
	if e != nil || !strings.Contains(string(b), "policy-check") {
		t.Fatal("missing administrator command")
	}
}
