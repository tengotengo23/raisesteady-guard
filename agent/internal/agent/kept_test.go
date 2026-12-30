package agent

import (
	"context"
	"errors"
	"os"
	"path/filepath"
	"reflect"
	"runtime"
	"strings"
	"sync"
	"testing"
	"time"

	"raisesteady-guard/agent/internal/core"
	"raisesteady-guard/agent/internal/policy"
)

// halve leaves half of each file, as a power cut can.
func (c *pc) halve(paths ...string) {
	c.Helper()
	for _, p := range paths {
		b, err := os.ReadFile(p)
		if err != nil {
			c.Fatal(err)
		}
		if err := os.WriteFile(p, b[:len(b)/2], 0o600); err != nil {
			c.Fatal(err)
		}
	}
}

// onDisk is what config.json says.
func (c *pc) onDisk() core.Config {
	c.Helper()
	var cfg core.Config
	if err := core.LoadJSON(c.p.Config, &cfg); err != nil {
		c.Fatal(err)
	}
	return cfg
}

func (c *pc) band() string { c.Helper(); return c.onDisk().Accounts[0].Settings.Band }

func TestDamagedSettings(t *testing.T) {
	t.Parallel()
	c := newPC(t)
	c.must(c.install)
	c.must(c.older)
	c.halve(c.p.Config)
	half, err := os.ReadFile(c.p.Config)
	if err != nil {
		t.Fatal(err)
	}

	// Looking changes nothing: the service may be writing at the same time.
	if s := GetStatus(c.sys, c.svc, c.data, c.p, nil); !s.Installed || s.Accounts[0].Band != "13-15" {
		t.Errorf("status with a damaged configuration: %+v", s)
	}
	if err := VerifyPin(c.p, "2468", nil); err != nil {
		t.Errorf("the parent's PIN: %v", err)
	}
	if err := VerifyPin(c.p, "1357", nil); !errors.Is(err, ErrWrongPin) {
		t.Errorf("a wrong PIN: %v", err)
	}
	if b, _ := os.ReadFile(c.p.Config); string(b) != string(half) {
		t.Error("a command that only reads wrote config.json")
	}

	c.boot()
	if b := c.band(); b != "13-15" {
		t.Errorf("age band %q after the repair, want 13-15", b)
	}
	if b, _ := os.ReadFile(c.p.Config + ".damaged"); string(b) != string(half) {
		t.Error("the damaged file was not kept")
	}
	if !strings.Contains(strings.Join(c.log, "\n"), "config.json was damaged") {
		t.Errorf("agent.log says nothing about it: %q", c.log)
	}
	c.must(c.uninstall)
	c.asBefore()
}

// Without a usable copy nobody knows the settings or the PIN any more. What
// protects the child stays, and an administrator can install again or remove.
func TestSettingsLostForGood(t *testing.T) {
	for name, lose := range map[string]func(*pc){
		"damaged": func(c *pc) { c.halve(c.p.Config, c.p.Config+".copy") },
		"deleted": func(c *pc) {
			c.must(func() error { return os.Remove(c.p.Config) })
			c.must(func() error { return os.Remove(c.p.Config + ".copy") })
		},
	} {
		t.Run(name, func(t *testing.T) {
			t.Parallel()
			lost := func(t *testing.T) *pc {
				c := newPC(t)
				c.must(c.install)
				lose(c)
				before := c.sys.reg.Dump()
				if _, err := Load(c.sys, c.data, c.p, nil); err == nil {
					t.Fatal("the service starts without its settings")
				}
				if !reflect.DeepEqual(before, c.sys.reg.Dump()) {
					t.Error("the protection changed")
				}
				return c
			}
			t.Run("install again", func(t *testing.T) {
				t.Parallel()
				c := lost(t)
				if _, err := Install(c.sys, c.svc, c.data, c.p, InstallOptions{Accounts: kidOn, Band: "13-15", Pin: "9753", ExePath: "guard.exe"}, nil); err != nil {
					t.Fatal(err)
				}
				if b := c.band(); b != "13-15" || !c.svc.running {
					t.Errorf("age band %q, service running: %v", b, c.svc.running)
				}
				if _, err := Uninstall(c.sys, c.svc, c.data, c.p, "9753", nil); err != nil {
					t.Fatal(err)
				}
				c.asBefore()
			})
			t.Run("remove", func(t *testing.T) {
				t.Parallel()
				c := lost(t)
				if err := VerifyPin(c.p, "9753", nil); err != nil {
					t.Errorf("the uninstaller asks for a PIN that nobody can check: %v", err)
				}
				if _, err := Uninstall(c.sys, c.svc, c.data, c.p, "9753", nil); err != nil {
					t.Fatal(err)
				}
				c.asBefore()
				if _, err := os.Stat(c.p.Dir); !os.IsNotExist(err) || c.svc.installed {
					t.Errorf("left behind: data folder (%v), service %v", err, c.svc.installed)
				}
			})
		})
	}
}

// A file that cannot be read now is not a lost one: the PIN still counts.
func TestUnreadableSettingsStillAskForThePin(t *testing.T) {
	t.Parallel()
	c := newPC(t)
	c.must(c.install)
	c.must(func() error { return os.Chmod(c.p.Config, 0) })
	defer os.Chmod(c.p.Config, 0o600)
	if f, err := os.Open(c.p.Config); err == nil {
		f.Close()
		t.Skip("this account reads every file")
	}
	if err := VerifyPin(c.p, "2468", nil); err == nil {
		t.Error("the PIN was accepted unchecked")
	}
	if err := c.uninstall(); err == nil {
		t.Error("removed without a PIN check")
	}
	again := InstallOptions{Accounts: kidOn, Band: "9-12", Pin: "9999", ExePath: "new.exe"}
	if _, err := Install(c.sys, c.svc, c.data, c.p, again, nil); err == nil {
		t.Error("installed again with another PIN")
	}
	if !c.svc.running {
		t.Error("the service stopped")
	}
}

// A damaged settings file has no PIN to ask for. When the service, which still
// knows the settings, saves them once more while it stops, there is one again.
func TestSettingsComeBackWhileTheServiceStops(t *testing.T) {
	t.Parallel()
	for pin, ok := range map[string]bool{"2468": true, "9999": false} {
		t.Run(pin, func(t *testing.T) {
			t.Parallel()
			c := newPC(t)
			c.must(c.install)
			a := c.boot()
			c.halve(c.p.Config, c.p.Config+".copy")
			svc := &lateSvc{c.svc, func() { c.must(func() error { return a.SaveConfig(a.Config()) }) }}
			_, err := Install(c.sys, svc, c.data, c.p, InstallOptions{Accounts: kidOn, Band: "9-12", Pin: pin, ExePath: "new.exe"}, nil)
			if ok != (err == nil) {
				t.Errorf("with PIN %s: %v", pin, err)
			}
			if !ok && !errors.Is(err, ErrWrongPin) {
				t.Errorf("the message is not about the PIN: %v", err)
			}
			if VerifyPin(c.p, "2468", nil) != nil || !c.svc.running {
				t.Error("the parent's PIN is gone, or the service is off")
			}
		})
	}
}

// On Linux the record of the shared Firefox file is in the data folder. When
// someone deletes the folder, everything that carries Guard's own marks goes
// with the package; a DNS setting of unclear origin stays and is named.
func TestLinuxRemovalWithoutTheDataFolder(t *testing.T) {
	t.Parallel()
	modes := runtime.GOOS != "windows" // Windows keeps no owner, group and others
	c := &filesPC{newPC(t), t.TempDir()}
	ff := filepath.Join(c.root, ffFile)
	c.must(func() error { return os.MkdirAll(filepath.Dir(ff), 0o755) })
	c.must(func() error { return os.WriteFile(ff, []byte(`{"policies":{"DisablePocket":true}}`), 0o644) })
	c.must(c.install)
	token := c.onDisk().Accounts[0].Token
	c.must(func() error { return os.RemoveAll(c.p.Dir) })

	res, err := PackageRemove(c.sys2(), c.svc, c.data, c.p, nil)
	if err != nil {
		t.Fatal(err)
	}
	if got := c.firefox(); len(got) != 3 || got["DisablePocket"] == nil || got["DNSOverHTTPS"] == nil || got["DisableDeveloperTools"] == nil {
		t.Errorf("Firefox's policies after the removal: %v", got)
	}
	// The message names what stays and the command that takes it out.
	_, args, ok := strings.Cut(strings.Join(res.Notes, "\n"), "still sets DNSOverHTTPS and DisableDeveloperTools.")
	_, args, _ = strings.Cut(args, "sudo mv ")
	if f := strings.Fields(args); !ok || len(f) < 2 {
		t.Errorf("nobody is told about the two settings: %q", res.Notes)
	} else {
		c.must(func() error { return os.Rename(f[0], f[1]) })
		if got := c.firefox(); len(got) != 1 || got["DisablePocket"] == nil {
			t.Errorf("Firefox's policies after the command: %v", got)
		}
		if fi, err := os.Stat(ff); err != nil || modes && fi.Mode().Perm() != 0o644 {
			t.Errorf("Firefox cannot read its policies: %v, %v", fi.Mode(), err)
		}
	}
	err = filepath.WalkDir(c.root, func(p string, d os.DirEntry, err error) error {
		if err != nil || d.IsDir() {
			return err
		}
		if strings.Contains(p, ".kept-") { // the file as it was, for the administrator alone
			if fi, err := d.Info(); err != nil || modes && fi.Mode().Perm() != 0o600 {
				t.Errorf("%s: %v, %v", p, fi.Mode(), err)
			}
			return nil
		}
		b, err := os.ReadFile(p)
		if strings.Contains(string(b), token) || strings.Contains(string(b), c.data.ExtIDs.FirefoxID) {
			t.Errorf("%s still holds Guard's settings", p)
		}
		if strings.Contains(p, "managed") {
			t.Errorf("left behind: %s", p)
		}
		return err
	})
	if err != nil {
		t.Error(err)
	}
}

// lateSvc is a service that still saves something while it is told to stop.
type lateSvc struct {
	*fakeSvc
	last func()
}

func (s *lateSvc) Stop() error {
	if s.running && s.last != nil {
		s.last()
		s.last = nil
	}
	return s.fakeSvc.Stop()
}

// The parent may change a setting in the moment an update or a second
// installation starts. What the old service saved last must win.
func TestLastChangeBeforeAnUpdate(t *testing.T) {
	for name, update := range map[string]func(*pc, Services) error{
		"update": func(c *pc, s Services) error {
			_, _, err := PackageInstall(c.sys, s, c.data, c.p, "new.exe", nil)
			return err
		},
		"installation": func(c *pc, s Services) error {
			_, err := Install(c.sys, s, c.data, c.p, InstallOptions{Accounts: kidOn, Band: "9-12", Pin: "2468", ExePath: "new.exe"}, nil)
			return err
		},
	} {
		t.Run(name, func(t *testing.T) {
			t.Parallel()
			c := newPC(t)
			c.must(c.install)
			a := c.boot()
			svc := &lateSvc{c.svc, func() {
				cfg := a.Config()
				cfg.Accounts[0].Settings.Band = "13-15"
				cfg.Accounts[0].Settings.FamilyDNSOff = true
				cfg.SettingsVersion += 5
				c.must(func() error { return a.SaveConfig(cfg) })
			}}
			version := a.Config().SettingsVersion
			if err := update(c, svc); err != nil {
				t.Fatal(err)
			}
			cfg := c.onDisk()
			if s := cfg.Accounts[0].Settings; s.Band != "13-15" || !s.FamilyDNSOff || cfg.SettingsVersion < version+5 {
				t.Errorf("the last change is lost: %+v, version %d", s, cfg.SettingsVersion)
			}
			if v, err := c.sys.reg.Get(`HKU\`+kidOn, chrome, "DnsOverHttpsTemplates"); !errors.Is(err, policy.ErrNotFound) {
				t.Errorf("the DNS filter is off, but Chrome still has %v (%v)", v, err)
			}
			c.must(c.uninstall)
			c.asBefore()
		})
	}
}

// Two parent pages can save at the same moment. File, memory and policies
// must agree afterwards, whoever was last.
func TestSimultaneousSaves(t *testing.T) {
	t.Parallel()
	c := newPC(t)
	c.must(c.install)
	a := c.boot()
	bands := []string{"9-12", "13-15", "16-17"}
	for round := range 40 {
		var wg sync.WaitGroup
		for i, b := range bands {
			cfg := a.Config()
			cfg.Accounts[0].Settings.Band = b
			cfg.SettingsVersion += i + 1
			wg.Go(func() {
				if err := a.writeConfig(cfg); err != nil {
					t.Error(err)
				}
			})
		}
		wg.Wait()
		disk := c.onDisk()
		copied, err := core.LoadCopy[core.Config](c.p.Config)
		if err != nil {
			t.Fatal(err)
		}
		if !reflect.DeepEqual(disk, a.Config()) || !reflect.DeepEqual(copied, disk) {
			t.Fatalf("round %d: file %q, copy %q, memory %q", round, disk.Accounts[0].Settings.Band, copied.Accounts[0].Settings.Band, a.Config().Accounts[0].Settings.Band)
		}
	}
}

// The service clears what a power cut left of a file that was being saved: it
// can hold the settings or a child's report, and nothing else would delete it.
func TestStartClearsUnfinishedFiles(t *testing.T) {
	c := newPC(t)
	c.must(c.install)
	left := filepath.Join(c.p.Dir, ".tmp-1234")
	if err := os.WriteFile(left, []byte(`{"days":{}}`), 0o600); err != nil {
		t.Fatal(err)
	}
	hour := time.Now().Add(-time.Hour)
	if err := os.Chtimes(left, hour, hour); err != nil {
		t.Fatal(err)
	}
	ctx, stop := context.WithCancel(context.Background())
	stop()
	c.boot().Run(ctx, nil)
	if _, err := os.Lstat(left); !os.IsNotExist(err) {
		t.Fatalf("the unfinished file is still there (%v)", err)
	}
	for _, p := range []string{c.p.Config, c.p.State} { // no usage yet, so no usage file
		if _, err := os.Stat(p); err != nil {
			t.Errorf("%s: %v", filepath.Base(p), err)
		}
	}
}
