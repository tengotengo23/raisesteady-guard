package agent

import (
	"errors"
	"os"
	"reflect"
	"testing"

	"raisesteady-guard/agent/internal/core"
)

// A parent who forgot the PIN gets a new one and loses nothing else: accounts,
// tokens, settings and the installation stay, and a lock after wrong tries ends.
func TestResetPin(t *testing.T) {
	t.Parallel()
	c := newPC(t)
	c.must(c.install)
	c.must(c.older)
	for range core.MaxTries {
		_ = VerifyPin(c.p, "0000", nil)
	}
	if err := VerifyPin(c.p, "2468", nil); !errors.Is(err, core.ErrLocked) {
		t.Fatalf("the PIN is not locked: %v", err)
	}
	before, stops := c.onDisk(), c.svc.stops
	if err := ResetPin(c.svc, c.p, "1357"); err != nil {
		t.Fatal(err)
	}
	if err := VerifyPin(c.p, "1357", nil); err != nil {
		t.Errorf("the new PIN does not open: %v", err)
	}
	if err := VerifyPin(c.p, "2468", nil); !errors.Is(err, ErrWrongPin) {
		t.Errorf("the old PIN: %v", err)
	}
	if kept, err := core.LoadCopy[core.Config](c.p.Config); err != nil || !kept.Pin.Check("1357") {
		t.Errorf("the copy of the settings could bring the old PIN back (%v)", err)
	}
	after := c.onDisk()
	before.Pin, after.Pin = core.PinHash{}, core.PinHash{}
	if !reflect.DeepEqual(before, after) {
		t.Errorf("more than the PIN changed:\n%+v\n%+v", before, after)
	}
	// The service keeps the PIN and open parent pages in its memory.
	if c.svc.stops != stops+1 || !c.svc.running {
		t.Errorf("the service was stopped %d times and running is %v", c.svc.stops-stops, c.svc.running)
	}
	if !c.boot().Config().Pin.Check("1357") {
		t.Error("the service that starts again does not know the new PIN")
	}
	c.must(func() error { _, err := Uninstall(c.sys, c.svc, c.data, c.p, "1357", nil); return err })
	c.asBefore()
}

// Where there is no PIN, or none that can be read, nothing is touched: the
// service is not even stopped.
func TestResetPinRefuses(t *testing.T) {
	t.Parallel()
	for name, tc := range map[string]struct {
		pin  string
		with func(*pc)
		want error
	}{
		"too short":  {pin: "123", want: ErrUsage},
		"not digits": {pin: "12a4", want: ErrUsage},
		"setup waits": {pin: "1357", want: ErrNoPin, with: func(c *pc) {
			cfg := c.onDisk()
			cfg.SetupPending = true
			c.must(func() error { return core.SaveKept(c.p.Config, cfg) })
		}},
		"not installed": {pin: "1357", want: ErrNoPin, with: func(c *pc) { c.must(func() error { return os.Remove(c.p.Config) }) }},
		"closed file":   {pin: "1357", want: os.ErrPermission, with: func(c *pc) { c.must(func() error { return os.Chmod(c.p.Config, 0) }) }},
	} {
		t.Run(name, func(t *testing.T) {
			t.Parallel()
			c := newPC(t)
			c.must(c.install)
			if tc.with != nil {
				tc.with(c)
			}
			if name == "closed file" {
				defer os.Chmod(c.p.Config, 0o600)
				if f, err := os.Open(c.p.Config); err == nil {
					f.Close()
					t.Skip("this account reads every file")
				}
			}
			before, _ := os.ReadFile(c.p.Config)
			stops := c.svc.stops
			if err := ResetPin(c.svc, c.p, tc.pin); !errors.Is(err, tc.want) {
				t.Errorf("got %v, want %v", err, tc.want)
			}
			if after, _ := os.ReadFile(c.p.Config); string(before) != string(after) {
				t.Error("the settings changed")
			}
			if c.svc.stops != stops || !c.svc.running {
				t.Error("the service was touched")
			}
		})
	}
}

// What the service saves while it stops counts, and a file it cannot bring
// back leaves everything as it was, with the service running again.
func TestResetPinWhileTheServiceStillSaves(t *testing.T) {
	t.Parallel()
	c := newPC(t)
	c.must(c.install)
	a := c.boot()
	c.halve(c.p.Config, c.p.Config+".copy")
	svc := &lateSvc{c.svc, func() {
		cfg := a.Config()
		cfg.Accounts[0].Settings.Band = "13-15"
		c.must(func() error { return a.SaveConfig(cfg) })
	}}
	if err := ResetPin(svc, c.p, "1357"); err != nil {
		t.Fatal(err)
	}
	if cfg := c.onDisk(); cfg.Accounts[0].Settings.Band != "13-15" || !cfg.Pin.Check("1357") {
		t.Error("the last change or the new PIN is lost")
	}

	c.halve(c.p.Config, c.p.Config+".copy")
	before, _ := os.ReadFile(c.p.Config)
	if err := ResetPin(c.svc, c.p, "8642"); !errors.Is(err, core.ErrDamaged) {
		t.Errorf("damaged settings: %v", err)
	}
	if after, _ := os.ReadFile(c.p.Config); string(before) != string(after) || !c.svc.running {
		t.Error("damaged settings were written, or the service is off")
	}
}

// When the settings cannot be written, the old PIN stays and the service runs.
func TestResetPinCannotBeSaved(t *testing.T) {
	t.Parallel()
	c := newPC(t)
	c.must(c.install)
	c.must(func() error { return os.Chmod(c.p.Dir, 0o500) })
	defer os.Chmod(c.p.Dir, 0o700)
	if os.WriteFile(c.p.Dir+"/probe", nil, 0o600) == nil {
		t.Skip("this account writes everywhere")
	}
	if err := ResetPin(c.svc, c.p, "1357"); err == nil {
		t.Error("no error although nothing could be saved")
	}
	if !c.onDisk().Pin.Check("2468") || !c.svc.running {
		t.Error("the old PIN is gone, or the service is off")
	}
}
