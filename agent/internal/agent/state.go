package agent

import (
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"slices"
	"time"

	"raisesteady-guard/agent/internal/core"
	"raisesteady-guard/agent/internal/policy"
)

// stateFile is what Guard has to remember to undo its own changes.
type stateFile struct {
	Restore   []policy.Record   `json:"restore,omitempty"`
	Policy    policy.State      `json:"policy"`
	Langs     map[string]string `json:"langs"`
	LastApply time.Time         `json:"lastApply"`
	// Problems are the errors of the last apply. The status command is
	// another process and could not know them otherwise.
	Problems []string `json:"problems,omitempty"`
}

// loadState reads the record of Guard's changes. A damaged or missing one
// gives way to its copy. Without either, protection and removal still have to
// work: the record starts again empty, and the policies find Guard's own
// values by what they contain (policy.Memory).
func (a *Agent) loadState() error {
	st, fromCopy, err := core.LoadKept[stateFile](a.Paths.State)
	damaged := fromCopy || errors.Is(err, core.ErrDamaged)
	switch {
	case fromCopy:
		a.notes = append(a.notes, "state.json was damaged; its copy took its place")
	case damaged:
		a.notes = append(a.notes, "state.json was damaged and has no usable copy; Guard recognises its own settings by their content")
		a.lost = true
	case errors.Is(err, os.ErrNotExist):
		if st, err = core.LoadCopy[stateFile](a.Paths.State); err == nil {
			a.notes = append(a.notes, "state.json was missing; its copy took its place")
		} else {
			a.lost = true
		}
	case err != nil:
		return fmt.Errorf("read state: %w", err)
	}
	if damaged {
		a.damaged = append(a.damaged, a.Paths.State)
	}
	if st.Langs == nil {
		st.Langs = map[string]string{}
	}
	a.st = st
	a.last.Errors = st.Problems
	return nil
}

// heal puts damaged files aside before they are written again. An installation
// that comes from a version without copies gets its first copy of the
// configuration here, and a copy that says something else than the
// configuration is written again: a version without copies changed the
// settings after an update was rolled back, or the power went out between the
// two files. It runs under applyMu.
func (a *Agent) heal() {
	for _, p := range a.damaged {
		if err := core.SetAside(p); err != nil {
			a.logf("keep the damaged file: %v", err)
		}
	}
	again := slices.Contains(a.damaged, a.Paths.Config)
	a.damaged = nil
	if a.healed {
		return
	}
	a.healed = true
	a.saveMu.Lock()
	defer a.saveMu.Unlock()
	cfg := a.Config()
	if kept, err := core.LoadCopy[core.Config](a.Paths.Config); err != nil || again || !same(kept, cfg) {
		if err := core.SaveKept(a.Paths.Config, cfg); err != nil {
			a.logf("copy the configuration: %v", err)
		}
	}
}

// same reports whether two configurations say the same.
func same(a, b core.Config) bool {
	x, errX := json.Marshal(a)
	y, errY := json.Marshal(b)
	return errX == nil && errY == nil && bytes.Equal(x, y)
}

// saveState writes the record. The time of the last apply changes every few
// minutes; that alone does not write the copy again.
func (a *Agent) saveState() error {
	st := a.st
	st.LastApply = time.Time{}
	b, err := json.Marshal(st)
	if err != nil {
		return err
	}
	if bytes.Equal(b, a.kept) {
		return core.SaveJSON(a.Paths.State, &a.st)
	}
	if err := core.SaveKept(a.Paths.State, &a.st); err != nil {
		return err
	}
	a.kept = b
	return nil
}

// memory tells the policies how to recognise Guard's values without a record.
func (a *Agent) memory(cfg core.Config, removal bool) policy.Memory {
	m := policy.Memory{Save: a.saveState, Could: func() []policy.Entry { return a.could(cfg) }}
	for _, ids := range []core.ExtIDs{a.Data.ExtIDs, cfg.ExtIDs} {
		for _, id := range []string{ids.ChromeStoreID, ids.EdgeStoreID, ids.ChromiumDevID, ids.FirefoxID} {
			if id != "" && !slices.Contains(m.IDs, id) {
				m.IDs = append(m.IDs, id)
			}
		}
	}
	if _, linux := a.Sys.Reg().(*policy.FileRegistry); linux || !removal && !a.lost {
		return m // Linux keeps everything in one place
	}
	// Where Guard may have written besides the places in the record.
	m.Roots = []string{"HKLM"}
	for _, acct := range cfg.Accounts {
		if acct.SID != core.AllSID {
			m.Roots = append(m.Roots, policy.RootForSID(acct.SID))
		}
	}
	if a.lost {
		local, err := a.Sys.LocalAccounts()
		if err != nil {
			a.logf("list accounts: %v", err)
		}
		for _, l := range local {
			if root := policy.RootForSID(l.SID); !slices.Contains(m.Roots, root) {
				m.Roots = append(m.Roots, root)
			}
		}
	}
	return m
}

// could lists every value this version writes in any setting: all ages and
// languages, with the family DNS filter.
func (a *Agent) could(cfg core.Config) []policy.Entry {
	var t []policy.Target
	for _, b := range a.Data.Bands.List {
		for _, l := range []string{"en", "ka", "ru"} {
			t = append(t, policy.Target{Root: "HKLM", Account: core.Account{SID: core.AllSID, Settings: core.SettingsForBand(b)}, Lang: l})
		}
	}
	return policy.Build(a.inputs(cfg), t)
}
