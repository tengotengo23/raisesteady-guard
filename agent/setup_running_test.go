package main

import (
	"bufio"
	"bytes"
	"os"
	"strings"
	"testing"

	"raisesteady-guard/agent/internal/agent"
	"raisesteady-guard/agent/internal/core"
	"raisesteady-guard/agent/internal/policy"
)

// The parent page sends a parent whose account Guard cannot verify to "sudo
// raisesteady-guard setup". The service runs then: it shows that page.
func TestSetupInATerminalWhileTheServiceWaits(t *testing.T) {
	data, err := core.LoadData()
	if err != nil {
		t.Fatal(err)
	}
	paths, svc := agent.PathsIn(t.TempDir()), &setupSvc{}
	sys := &setupSys{reg: policy.NewFake()}
	if _, fresh, err := agent.PackageInstall(sys, svc, data, paths, "/usr/lib/raisesteady-guard/raisesteady-guard", nil); err != nil || !fresh || !svc.Running() {
		t.Fatalf("package: fresh %v running %v: %v", fresh, svc.Running(), err)
	}
	if setupRefused(svc, paths) {
		t.Fatal("setup is refused while it waits")
	}
	var out bytes.Buffer
	sio := &setupIO{in: bufio.NewReader(strings.NewReader("")), out: &out, lang: "en", exePath: "/usr/lib/raisesteady-guard/raisesteady-guard", getenv: func(string) string { return "" }}
	if code := runSetup(sio, setupFlags{yes: true, band: "9-12", pin: "2468", familyDNS: "on"}, sys, svc, data, paths); code != exitOK {
		t.Fatalf("code %d\n%s", code, out.String())
	}
	cfg, _, err := core.LoadKept[core.Config](paths.Config)
	if err != nil || cfg.SetupPending || !svc.Running() {
		t.Fatalf("pending %v running %v: %v", cfg.SetupPending, svc.Running(), err)
	}

	// Done: the command may run, says so and changes nothing.
	before, _ := os.ReadFile(paths.Config)
	out.Reset()
	if setupRefused(svc, paths) {
		t.Error("a finished setup is refused without the address of the parent page")
	}
	if code := runSetup(sio, setupFlags{yes: true, band: "3-5", pin: "1111"}, sys, svc, data, paths); code != exitOK || !strings.Contains(out.String(), "already set up") {
		t.Errorf("code %d\n%s", code, out.String())
	}
	if after, _ := os.ReadFile(paths.Config); !bytes.Equal(before, after) {
		t.Error("a second setup changed the settings")
	}

	// The settings are gone, but the service still holds them: no new setup
	// over its head.
	for _, p := range []string{paths.Config, paths.Config + ".copy"} {
		if err := os.Remove(p); err != nil {
			t.Fatal(err)
		}
	}
	if !setupRefused(svc, paths) {
		t.Error("a running service without a settings file accepts a new setup")
	}
	svc.started = false
	if setupRefused(svc, paths) {
		t.Error("setup is refused though no service runs")
	}
}
