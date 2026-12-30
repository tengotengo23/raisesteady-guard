package agent

import (
	"errors"
	"fmt"
	"os"

	"raisesteady-guard/agent/internal/core"
)

// ErrNoPin means that there is no PIN to replace: Guard is not installed, or
// its setup still waits and asks for one.
var ErrNoPin = errors.New("there is no PIN yet; finish the setup on the parent page first")

// ResetPin gives a parent who forgot the PIN a new one. Only the PIN changes:
// accounts, tokens and settings stay, while removing Guard and installing it
// again would lose the settings. It asks for no old PIN, so the caller must
// have made sure that an administrator runs it.
//
// The service rests meanwhile: it keeps the PIN and the open parent pages in
// its memory, and what it saves until it has stopped is what counts.
func ResetPin(svc Services, p Paths, pin string) (err error) {
	hash, err := core.HashPin(pin)
	if err != nil {
		return fmt.Errorf("%w: %w", ErrUsage, err)
	}
	read := func() (core.Config, error) {
		cfg, _, err := core.LoadKept[core.Config](p.Config)
		if errors.Is(err, os.ErrNotExist) || err == nil && cfg.SetupPending {
			return cfg, ErrNoPin
		}
		return cfg, err
	}
	// A running service may still bring damaged settings back while it stops.
	if _, err := read(); err != nil && !errors.Is(err, core.ErrDamaged) {
		return err
	}
	if svc.Running() {
		if err := svc.Stop(); err != nil {
			return fmt.Errorf("stop service: %w", err)
		}
		defer func() {
			if e := svc.Start(); e != nil && err == nil {
				err = fmt.Errorf("the PIN is changed; start service: %w", e)
			}
		}()
	}
	cfg, err := read()
	if err != nil {
		return err
	}
	// The lock after wrong tries ends first: if the rest fails, the old PIN
	// simply counts again.
	if err := os.Remove(p.Lockout); err != nil && !errors.Is(err, os.ErrNotExist) {
		return fmt.Errorf("end the PIN lock: %w", err)
	}
	cfg.Pin = hash
	return core.SaveKept(p.Config, cfg)
}
