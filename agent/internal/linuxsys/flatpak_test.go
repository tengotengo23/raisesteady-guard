//go:build !windows

package linuxsys

import (
	"maps"
	"os"
	"path/filepath"
	"strconv"
	"testing"

	"raisesteady-guard/agent/internal/guard"
)

// The Firefox Flatpak installed for the whole computer, as it runs on Fedora
// 45: a starter outside, then inside the sandbox its first process (the
// starter again), Firefox itself and Firefox's own processes, and next to it
// the proxy for its messages. All but the first say they are that Flatpak.
const (
	flatpakRulesFile = "var/lib/flatpak/extension/org.mozilla.firefox.systemconfig/x86_64/stable/policies/policies.json"
	flatpakRulesText = `{"policies":{"DisablePrivateBrowsing":true}}`
	flatpakHost      = "mnt:[4026531841]"
	flatpakInside    = "mnt:[4026532500]"
	flatpakClaim     = "[Application]\nname=org.mozilla.firefox\nruntime=runtime/org.freedesktop.Platform/x86_64/25.08\n\n[Instance]\napp-path=/var/lib/flatpak/app/org.mozilla.firefox/x86_64/stable/abc/files\nruntime-path=/var/lib/flatpak/runtime/org.freedesktop.Platform/x86_64/25.08/def/files\n"

	// Where Firefox looks for its rules inside, as seen from /proc.
	flatpakRulesSeen = "root/app/etc/firefox/policies/policies.json"

	// A program that an administrator installed, such as the starter: every
	// computer that runs this test has this one.
	ofTheComputer = "/bin/sh"
)

type sandbox struct {
	t    *testing.T
	root string
}

func newSandbox(t *testing.T) sandbox {
	t.Helper()
	x := sandbox{t, t.TempDir()}
	proc(t, x.root, 1, 0, 0, "/usr/lib/systemd/systemd", flatpakHost)
	for _, name := range []string{"firefox", "firefox-bin", "crashhelper"} {
		write(t, x.root, filepath.Join(FirefoxFlatpakFiles, name), "program "+name)
	}
	write(t, x.root, flatpakRulesFile, flatpakRulesText)
	return x
}

func (x sandbox) firefox(name string) string { return filepath.Join(x.root, FirefoxFlatpakFiles, name) }

// inside adds a process of the sandbox. rules is the file that it finds where
// Firefox looks for its rules; "" means that nothing is there.
func (x sandbox) inside(pid, ppid int, exe, rules string) {
	x.t.Helper()
	proc(x.t, x.root, pid, ppid, 1001, exe, flatpakInside)
	dir := filepath.Join("proc", strconv.Itoa(pid))
	write(x.t, x.root, filepath.Join(dir, "root/.flatpak-info"), flatpakClaim)
	if rules != "" {
		seen := filepath.Join(x.root, dir, flatpakRulesSeen)
		if err := os.MkdirAll(filepath.Dir(seen), 0o755); err != nil {
			x.t.Fatal(err)
		}
		if err := os.Link(filepath.Join(x.root, rules), seen); err != nil {
			x.t.Fatal(err)
		}
	}
}

// written is what the service has written for the Flatpak.
func written() Expect {
	return ExpectFrom(map[string]string{flatpakRulesFile: sum([]byte(flatpakRulesText))})
}

// closed runs the look of the service and says what is closed, and as what.
func (x sandbox) closed(exp Expect) map[uint32]string {
	x.t.Helper()
	procs, err := FS{Root: x.root}.Processes(exp)
	if err != nil {
		x.t.Fatal(err)
	}
	out := map[uint32]string{}
	for _, p := range procs {
		if m := guard.ClassifyLinux(data(x.t).Unsupported, p.Path, ""); m.Unsupported != nil {
			out[p.PID] = m.Unsupported.ID
		}
	}
	return out
}

func TestFirefoxFlatpakWithOurRulesStaysOpen(t *testing.T) {
	x := newSandbox(t)
	proc(t, x.root, 200, 1, 1001, ofTheComputer, flatpakHost) // the starter outside
	x.inside(201, 200, ofTheComputer, flatpakRulesFile)       // the first process inside
	x.inside(202, 201, x.firefox("firefox-bin"), flatpakRulesFile)
	x.inside(203, 201, x.firefox("crashhelper"), flatpakRulesFile)
	x.inside(204, 202, x.firefox("firefox-bin"), "") // a tab: its own sandbox may show it no files
	x.inside(205, 1, ofTheComputer, "")              // the proxy for its messages
	if got := x.closed(written()); len(got) != 0 {
		t.Errorf("closed %v, want nothing: this Firefox has our rules", got)
	}
}

// Flatpak looks in the person's home first, so a folder there can take the
// place of the computer's rules. Nothing but the computer's own file counts.
func TestFirefoxFlatpakWithOtherRulesIsClosed(t *testing.T) {
	const own = "home/kid/.local/share/flatpak/extension/org.mozilla.firefox.systemconfig/x86_64/stable/policies/policies.json"
	t.Run("rules of their own", func(t *testing.T) {
		x := newSandbox(t)
		write(t, x.root, own, `{"policies":{}}`)
		x.inside(202, 1, x.firefox("firefox-bin"), own)
		if got := x.closed(written()); got[202] != "firefox-other" {
			t.Errorf("closed %v, want 202 as firefox-other", got)
		}
	})
	t.Run("a copy of ours, put there after Firefox read another file", func(t *testing.T) {
		x := newSandbox(t)
		write(t, x.root, own, flatpakRulesText)
		x.inside(202, 1, x.firefox("firefox-bin"), own)
		if got := x.closed(written()); got[202] != "firefox-other" {
			t.Errorf("closed %v, want 202 as firefox-other", got)
		}
	})
	t.Run("a link that leads to ours only outside the sandbox", func(t *testing.T) {
		x := newSandbox(t)
		x.inside(202, 1, x.firefox("firefox-bin"), "")
		link(t, x.root, "proc/202/root/app/etc/firefox/policies", filepath.Join(x.root, filepath.Dir(flatpakRulesFile)))
		if got := x.closed(written()); got[202] != "firefox-other" {
			t.Errorf("closed %v, want 202 as firefox-other", got)
		}
	})
	t.Run("no rules", func(t *testing.T) {
		x := newSandbox(t)
		x.inside(202, 1, x.firefox("firefox-bin"), "")
		if got := x.closed(written()); got[202] != "firefox-other" {
			t.Errorf("closed %v, want 202 as firefox-other", got)
		}
	})
}

// The Flatpak may be installed after Guard: its rules follow within minutes.
func TestFirefoxFlatpakStaysOpenUntilItsRulesAreWritten(t *testing.T) {
	x := newSandbox(t)
	x.inside(202, 1, x.firefox("firefox-bin"), "")
	if got := x.closed(ExpectFrom(map[string]string{"etc/firefox/policies/policies.json": "c"})); len(got) != 0 {
		t.Errorf("closed %v, want nothing: no rules are written for it yet", got)
	}
}

// An update leaves an open Firefox running: Flatpak keeps the files aside
// until it is closed. What another app leaves there is no Firefox.
func TestFirefoxFlatpakStaysOpenDuringItsUpdate(t *testing.T) {
	x := newSandbox(t)
	program := func(rel string) string {
		write(t, x.root, rel, rel)
		if err := os.Chmod(filepath.Join(x.root, rel), 0o777); err != nil { // no administrator's file, also when root runs the test
			t.Fatal(err)
		}
		return filepath.Join(x.root, rel)
	}
	x.inside(202, 1, program("var/lib/flatpak/.removed/org.mozilla.firefox-0123abcd/files/lib/firefox/firefox-bin"), flatpakRulesFile)
	x.inside(203, 1, program("var/lib/flatpak/app/org.mozilla.firefox/x86_64/stable/4567ef/files/lib/firefox/firefox-bin"), flatpakRulesFile)
	x.inside(204, 1, program("var/lib/flatpak/.removed/org.example.App-0123abcd/files/lib/firefox/firefox-bin"), flatpakRulesFile)
	if got, want := x.closed(written()), (map[uint32]string{204: "firefox-other"}); !maps.Equal(got, want) {
		t.Errorf("closed %v, want %v", got, want)
	}
}

// Another program in that sandbox, or in one that only says so, is closed as
// before, even when it sees our rules.
func TestAnotherProgramInTheFirefoxFlatpakIsClosed(t *testing.T) {
	x := newSandbox(t)
	write(t, x.root, "home/kid/tool", "a program of the person's own")
	exe := filepath.Join(x.root, "home/kid/tool")
	if err := os.Chmod(exe, 0o777); err != nil { // no administrator's file, also when root runs the test
		t.Fatal(err)
	}
	x.inside(202, 1, exe, flatpakRulesFile)
	if got := x.closed(written()); got[202] != "firefox-other" {
		t.Errorf("closed %v, want 202 as firefox-other", got)
	}
}
