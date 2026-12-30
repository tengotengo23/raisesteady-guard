package main

import (
	"bufio"
	"bytes"
	"os"
	"strings"
	"testing"

	"raisesteady-guard/agent/internal/agent"
	"raisesteady-guard/agent/internal/core"
)

func resetRun(paths agent.Paths, input string, term bool, pin string) (int, string, *setupSvc) {
	var out bytes.Buffer
	in := bufio.NewReader(strings.NewReader(input))
	sio := &setupIO{in: in, out: &out, isTerm: term, lang: "en", secret: func() (string, error) { return readSecret(in) }}
	svc := &setupSvc{started: true}
	code := runResetPin(sio, pin, svc, paths, &out)
	return code, out.String(), svc
}

func config(t *testing.T, paths agent.Paths) core.Config {
	t.Helper()
	var cfg core.Config
	if err := core.LoadJSON(paths.Config, &cfg); err != nil {
		t.Fatal(err)
	}
	return cfg
}

func TestResetPinCommand(t *testing.T) {
	paths := agent.PathsIn(t.TempDir())
	if code, out, _ := setupRun(t, paths, "", false, setupFlags{yes: true, band: "13-15", pin: "1234", familyDNS: "off"}); code != exitOK {
		t.Fatal(out)
	}
	before := config(t, paths)
	// Two that do not match, one that is too short, then the same twice.
	code, out, svc := resetRun(paths, "8642\n8643\n12\n12\n8642\n8642\n", true, "")
	if code != exitOK || !svc.started || strings.Count(out, "must be 4 to 8 digits") != 2 || !strings.Contains(out, "http://127.0.0.1:") {
		t.Errorf("code %d, started %v\n%s", code, svc.started, out)
	}
	if strings.Contains(out, "8642") {
		t.Error("the PIN is on the screen")
	}
	after := config(t, paths)
	if !after.Pin.Check("8642") || after.Pin.Check("1234") {
		t.Error("the new PIN does not count alone")
	}
	if a, b := after.Accounts[0], before.Accounts[0]; a.Token != b.Token || a.Band != "13-15" || !a.Settings.FamilyDNSOff || after.InstallID != before.InstallID {
		t.Error("more than the PIN changed")
	}
	// The page of a computer that is set up says how, too.
	if _, out, _ := setupRun(t, paths, "", true, setupFlags{}); !strings.Contains(out, "sudo raisesteady-guard reset-pin") {
		t.Errorf("setup does not tell: %s", out)
	}
}

func TestResetPinCommandThatStops(t *testing.T) {
	empty := agent.PathsIn(t.TempDir())
	if code, out, _ := resetRun(empty, "8642\n8642\n", true, ""); code == exitOK || !strings.Contains(out, "no PIN yet") {
		t.Errorf("without Guard: code %d\n%s", code, out)
	}
	paths := agent.PathsIn(t.TempDir())
	if code, out, _ := setupRun(t, paths, "", false, setupFlags{yes: true, band: "9-12", pin: "1234", familyDNS: "on"}); code != exitOK {
		t.Fatal(out)
	}
	before, _ := os.ReadFile(paths.Config)
	for name, c := range map[string]struct {
		input string
		term  bool
		code  int
		says  string
	}{
		"the terminal closes after one": {"8642\n", true, exitError, "The PIN was not changed"},
		"no terminal":                   {"8642\n8642\n", false, exitUsage, "--pin-env"},
	} {
		if code, out, _ := resetRun(paths, c.input, c.term, ""); code != c.code || !strings.Contains(out, c.says) {
			t.Errorf("%s: code %d\n%s", name, code, out)
		}
		if after, _ := os.ReadFile(paths.Config); !bytes.Equal(after, before) {
			t.Errorf("%s: the configuration changed", name)
		}
	}
}
