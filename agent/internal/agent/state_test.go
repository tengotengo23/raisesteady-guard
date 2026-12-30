package agent

import (
	"encoding/json"
	"fmt"
	"maps"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"sync"
	"testing"

	"raisesteady-guard/agent/internal/core"
	"raisesteady-guard/agent/internal/policy"
)

// Guard's list of what it wrote (state.json) and what really stands in the
// registry can come apart: the power goes, a file is damaged, someone deletes
// the data folder. Whatever happens, the service must start again and removing
// Guard must leave the computer as it was.

// cutReg is the registry of a computer that loses power after some changes.
type cutReg struct {
	*policy.Fake
	left int // changes until the power goes; negative: never
	done int // changes so far
}

type powerCut struct{}

func (r *cutReg) change() {
	if r.left == 0 {
		panic(powerCut{})
	}
	r.left--
	r.done++
}

func (r *cutReg) Set(root, key, name string, v policy.Value) error {
	r.change()
	return r.Fake.Set(root, key, name, v)
}

func (r *cutReg) DeleteValue(root, key, name string) error {
	r.change()
	return r.Fake.DeleteValue(root, key, name)
}

func (r *cutReg) DeleteKeyIfEmpty(root, key string) error {
	r.change()
	return r.Fake.DeleteKeyIfEmpty(root, key)
}

type cutSys struct {
	*fakeSys
	cut *cutReg
}

func (s *cutSys) Reg() policy.Registry { return s.cut }

const (
	edge  = `Software\Policies\Microsoft\Edge`
	brave = `Software\Policies\BraveSoftware\Brave`
	// another program's extension
	otherExt = "aaaabbbbccccddddeeeeffffgggghhhh;https://clients2.google.com/service/update2/crx"
)

// pc is one computer with a protected child and policies of another program.
type pc struct {
	*testing.T
	sys    *cutSys
	svc    *fakeSvc
	data   *core.Data
	p      Paths
	before map[string]policy.Value
	keys   int
	logMu  sync.Mutex
	log    []string
}

func newPC(t *testing.T) *pc {
	t.Helper()
	sys, svc, d, p := setup(t)
	root := `HKU\` + kidOn
	for _, v := range []struct {
		key, name string
		val       policy.Value
	}{
		{chrome, "HomepageLocation", policy.Str("https://school.example/")},
		{chrome, "ForceGoogleSafeSearch", policy.DW(0)}, // Guard changes it
		{chrome, "SearchSuggestEnabled", policy.DW(0)},  // already what Guard wants
		{chrome + `\ExtensionInstallForcelist`, "1", policy.Str(otherExt)},
		{edge, "DnsOverHttpsMode", policy.Str("automatic")},
		// The same filter as Guard's, chosen by somebody else.
		{brave, "DnsOverHttpsMode", policy.Str("secure")},
		{brave, "DnsOverHttpsTemplates", policy.Str(core.DoHTemplate)},
	} {
		if err := sys.reg.Set(root, v.key, v.name, v.val); err != nil {
			t.Fatal(err)
		}
	}
	c := &pc{T: t, sys: &cutSys{sys, &cutReg{Fake: sys.reg, left: -1}}, svc: svc, data: d, p: p}
	c.before, c.keys = sys.reg.Dump(), sys.reg.KeyCount()
	return c
}

func (c *pc) logf(format string, a ...any) {
	c.logMu.Lock()
	defer c.logMu.Unlock()
	c.log = append(c.log, fmt.Sprintf(format, a...))
}

func (c *pc) install() error {
	_, err := Install(c.sys, c.svc, c.data, c.p, InstallOptions{Accounts: kidOn, Band: "9-12", Pin: "2468", ExePath: "guard.exe"}, nil)
	return err
}

func (c *pc) uninstall() error {
	_, err := Uninstall(c.sys, c.svc, c.data, c.p, "2468", nil)
	return err
}

// boot is what the service does when the computer comes back.
func (c *pc) boot() *Agent {
	c.Helper()
	a, err := Load(c.sys, c.data, c.p, nil)
	if err != nil {
		c.Fatalf("the service does not start: %v", err)
	}
	a.Log = c.logf
	a.Apply(false)
	return a
}

// settings changes the child's settings as the parent page does.
func (c *pc) settings(f func(*core.Settings)) error {
	a := c.boot()
	cfg := a.Config()
	f(&cfg.Accounts[0].Settings)
	cfg.SettingsVersion++
	return a.SaveConfig(cfg)
}

func (c *pc) older() error { return c.settings(func(s *core.Settings) { s.Band = "13-15" }) }
func (c *pc) dnsOff() error {
	return c.settings(func(s *core.Settings) { s.FamilyDNSOff = true })
}

func (c *pc) must(f func() error) {
	c.Helper()
	if err := f(); err != nil {
		c.Fatal(err)
	}
}

// changed names what differs from the time before Guard.
func (c *pc) changed() []string {
	now := c.sys.reg.Dump()
	diff := map[string]bool{}
	for n, v := range now {
		if old, ok := c.before[n]; !ok {
			diff["left behind: "+n] = true
		} else if !old.Equal(v) {
			diff["changed: "+n] = true
		}
	}
	for n := range c.before {
		if _, ok := now[n]; !ok {
			diff["lost: "+n] = true
		}
	}
	return slices.Sorted(maps.Keys(diff))
}

func (c *pc) asBefore() {
	c.Helper()
	if d := c.changed(); len(d) > 0 {
		c.Errorf("%d settings differ from the time before Guard:\n%s", len(d), strings.Join(d[:min(len(d), 8)], "\n"))
	} else if n := c.sys.reg.KeyCount(); n != c.keys {
		c.Errorf("%d registry keys, %d before Guard", n, c.keys)
	}
}

// cutAfter runs f on a computer that loses power after n changes.
func (c *pc) cutAfter(n int, f func() error) {
	c.Helper()
	defer func() {
		c.Helper()
		switch r := recover(); r.(type) {
		case powerCut:
		case nil:
			c.Fatal("the power cut did not happen")
		default:
			panic(r)
		}
		c.sys.cut.left = -1
	}()
	c.sys.cut.left = n
	_ = f()
}

func TestPowerCutWhilePoliciesAreWritten(t *testing.T) {
	steps := []struct {
		name string
		do   func(*pc) error
	}{
		{"first installation", (*pc).install},
		{"another age", (*pc).older},
		{"DNS filter off", (*pc).dnsOff},
		{"removal", (*pc).uninstall},
	}
	// How many changes each step makes when nothing goes wrong.
	whole, changes := newPC(t), []int{}
	for _, s := range steps {
		whole.sys.cut.done = 0
		whole.must(func() error { return s.do(whole) })
		changes = append(changes, whole.sys.cut.done)
	}
	whole.asBefore()

	for i, s := range steps {
		if changes[i] < 2 {
			t.Fatalf("%s: only %d changes", s.name, changes[i])
		}
		for _, n := range slices.Compact([]int{1, changes[i] / 2, changes[i] - 1}) {
			for _, next := range []string{"goes on", "is removed at once"} {
				t.Run(fmt.Sprintf("%s/after %d of %d/%s", s.name, n, changes[i], next), func(t *testing.T) {
					t.Parallel()
					c := newPC(t)
					for _, s := range steps[:i] {
						c.must(func() error { return s.do(c) })
					}
					c.cutAfter(n, func() error { return s.do(c) })
					c.boot()
					if next == "goes on" {
						for _, s := range steps[i : len(steps)-1] {
							c.must(func() error { return s.do(c) })
						}
					}
					c.must(c.uninstall)
					c.asBefore()
				})
			}
		}
	}
}

func TestDamagedRecord(t *testing.T) {
	for name, b := range map[string][]byte{
		"empty": {}, "zeros": make([]byte, 700), "cut short": []byte(`{"policy":{"records":[{"root":"HK`), "not ours": []byte(`[1,2]`),
	} {
		t.Run(name, func(t *testing.T) {
			t.Parallel()
			c := newPC(t)
			c.must(c.install)
			if err := os.WriteFile(c.p.State, b, 0o600); err != nil {
				t.Fatal(err)
			}
			c.boot() // the service starts and keeps protecting
			c.must(c.dnsOff)
			c.must(c.uninstall)
			c.asBefore()
		})
		t.Run(name+", then removal", func(t *testing.T) {
			t.Parallel()
			c := newPC(t)
			c.must(c.install)
			if err := os.WriteFile(c.p.State, b, 0o600); err != nil {
				t.Fatal(err)
			}
			c.must(c.uninstall)
			c.asBefore()
		})
	}
}

// With every copy of the record gone, Guard's own policies still go. A DNS
// choice stays, because somebody else can have made it, and Guard says so.
func TestLostRecord(t *testing.T) {
	forget := func(c *pc) {
		l, err := filepath.Glob(c.p.State + "*")
		if err != nil || len(l) == 0 {
			c.Fatal("no record to lose", err)
		}
		for _, f := range l {
			c.must(func() error { return os.Remove(f) })
		}
	}
	for name, lose := range map[string]func(*pc){
		"the service goes on": func(c *pc) { forget(c); c.boot() },
		"another age":         func(c *pc) { forget(c); c.must(c.older) },
		"removal at once":     forget,
		"the data folder was deleted by hand": func(c *pc) {
			c.must(func() error { return os.RemoveAll(c.p.Dir) })
		},
	} {
		t.Run(name, func(t *testing.T) {
			t.Parallel()
			c := newPC(t)
			c.must(c.install)
			lose(c)
			c.must(c.uninstall)
			for _, d := range c.changed() {
				if strings.HasPrefix(d, "left behind: ") && !strings.Contains(strings.ToLower(d), "dns") {
					t.Error(d)
				}
			}
			now := c.sys.reg.Dump()
			for _, n := range []string{chrome + `\HomepageLocation`, chrome + `\ExtensionInstallForcelist\1`, brave + `\DnsOverHttpsTemplates`} {
				n = `HKU\` + kidOn + `\` + n
				if !now[n].Equal(c.before[n]) {
					t.Errorf("somebody else's setting is gone or changed: %s", n)
				}
			}
		})
	}
}

// A failed step must never leave a protected computer with a stopped service.
func TestServiceRunsAgainAfterAFailure(t *testing.T) {
	if os.Getuid() == 0 {
		t.Skip("root can read every file")
	}
	for name, do := range map[string]func(*pc) error{"update": (*pc).install, "removal": (*pc).uninstall} {
		t.Run(name, func(t *testing.T) {
			c := newPC(t)
			c.must(c.install)
			// Another program holds the record for the moment.
			if err := os.Chmod(c.p.State, 0); err != nil {
				t.Fatal(err)
			}
			if err := do(c); err == nil {
				t.Error("no error although the record could not be read")
			}
			if !c.svc.running {
				t.Error("the service stays stopped")
			}
			if err := os.Chmod(c.p.State, 0o600); err != nil {
				t.Fatal(err)
			}
			c.must(c.uninstall)
			c.asBefore()
		})
	}
}

// The status command is a process of its own. It must not call a browser
// protected when the service could not write its policies.
func TestStatusKnowsAFailedApply(t *testing.T) {
	c := newPC(t)
	c.must(c.install)
	state := func() string {
		for _, b := range GetStatus(c.sys, c.svc, c.data, c.p, nil).Browsers {
			if b.Name == "Google Chrome" {
				return b.State
			}
		}
		return "no Chrome"
	}
	if s := state(); s != "set" {
		t.Fatalf("after a clean installation: %q", s)
	}
	c.sys.reg.Fail = map[string]error{`HKU\` + kidOn + `\` + chrome + `\DownloadRestrictions`: os.ErrPermission}
	_ = c.sys.reg.DeleteValue(`HKU\`+kidOn, chrome, "DownloadRestrictions")
	c.boot()
	if s := state(); s != "unverified" {
		t.Errorf("after a failed write: %q, want unverified", s)
	}
	c.sys.reg.Fail = nil
	c.boot()
	if s := state(); s != "set" {
		t.Errorf("after the repair: %q", s)
	}
}

// filesPC is a Linux computer: the policies are files.
type filesPC struct {
	*pc
	root string
}

type filesSys struct {
	storeSys
	root, image string
	reg         *policy.FileRegistry
}

func (s *filesSys) Reg() policy.Registry {
	if s.reg == nil {
		s.reg, _ = policy.OpenFileRegistry(s.root, s.image)
	}
	return s.reg
}

const ffFile = "etc/firefox/policies/policies.json"

func (c *filesPC) sys2() *filesSys { // every command is a process of its own
	return &filesSys{storeSys: storeSys{c.sys.fakeSys}, root: c.root, image: filepath.Join(c.p.Dir, "policy-image.json")}
}

func (c *filesPC) install() error {
	_, err := Install(c.sys2(), c.svc, c.data, c.p, InstallOptions{Accounts: "all", Band: "9-12", Pin: "2468", ExePath: "guard"}, nil)
	return err
}

func (c *filesPC) uninstall() error {
	_, err := PackageRemove(c.sys2(), c.svc, c.data, c.p, nil)
	return err
}

func (c *filesPC) dns(off bool) error {
	a, err := Load(c.sys2(), c.data, c.p, nil)
	if err != nil {
		return err
	}
	a.Log = c.logf
	a.Apply(false)
	cfg := a.Config()
	cfg.Accounts[0].Settings.FamilyDNSOff = off
	return a.SaveConfig(cfg)
}

func (c *filesPC) firefox() map[string]json.RawMessage {
	c.Helper()
	var f struct{ Policies map[string]json.RawMessage }
	b, err := os.ReadFile(filepath.Join(c.root, ffFile))
	if err == nil {
		err = json.Unmarshal(b, &f)
	}
	if err != nil {
		c.Fatal(err)
	}
	return f.Policies
}

// The Linux record of the shared Firefox file is the policy image. An older
// or missing state.json beside it must not turn Guard's own DNS lock into
// somebody else's.
func TestFirefoxLockWithAnOlderStateFile(t *testing.T) {
	const original = `{"policies":{"DisablePocket":true}}`
	for name, change := range map[string]func(c *filesPC, old []byte){
		"older":   func(c *filesPC, old []byte) { c.must(func() error { return os.WriteFile(c.p.State, old, 0o600) }) },
		"missing": func(c *filesPC, _ []byte) { c.must(func() error { return os.Remove(c.p.State) }) },
		"damaged": func(c *filesPC, _ []byte) {
			c.must(func() error { return os.WriteFile(c.p.State, []byte("{"), 0o600) })
		},
	} {
		for _, optOut := range []bool{true, false} {
			t.Run(fmt.Sprintf("%s/opt out first %v", name, optOut), func(t *testing.T) {
				t.Parallel()
				c := &filesPC{newPC(t), t.TempDir()}
				ff := filepath.Join(c.root, ffFile)
				c.must(func() error { return os.MkdirAll(filepath.Dir(ff), 0o755) })
				c.must(func() error { return os.WriteFile(ff, []byte(original), 0o644) })
				c.must(c.install)
				c.must(func() error { return c.dns(true) })
				old, err := os.ReadFile(c.p.State)
				if err != nil {
					t.Fatal(err)
				}
				c.must(func() error { return c.dns(false) })
				if c.firefox()["DNSOverHTTPS"] == nil {
					t.Fatal("the filter is on, but Firefox has no DNS policy")
				}
				change(c, old)
				if optOut {
					c.must(func() error { return c.dns(true) })
					if c.firefox()["DNSOverHTTPS"] != nil {
						t.Error("the filter is off, but Firefox stays locked")
					}
				}
				c.must(c.uninstall)
				if b, err := os.ReadFile(ff); err != nil || string(b) != original {
					t.Errorf("the other program's file is %q (%v)", b, err)
				}
				if l, _ := filepath.Glob(filepath.Join(c.root, "etc/*/*/policies/managed/*")); len(l) > 0 {
					t.Errorf("left behind: %v", l)
				}
			})
		}
	}
}
