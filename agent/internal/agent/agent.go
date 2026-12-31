// Package agent ties the parts together: configuration, the 5-minute policy
// loop, the 3-second process guard, the localhost server, install and uninstall.
// Windows calls go through System, so everything here is tested with fakes.
package agent

import (
	"context"
	"errors"
	"fmt"
	"path/filepath"
	"slices"
	"sort"
	"strings"
	"sync"
	"time"

	"raisesteady-guard/agent/internal/api"
	"raisesteady-guard/agent/internal/core"
	"raisesteady-guard/agent/internal/detect"
	"raisesteady-guard/agent/internal/guard"
	"raisesteady-guard/agent/internal/news"
	"raisesteady-guard/agent/internal/policy"
	"raisesteady-guard/agent/internal/store"
)

// System is everything the agent needs from Windows.
type System interface {
	Reg() policy.Registry
	// MountHive loads a signed-out user's NTUSER.DAT under HKU and returns its root.
	MountHive(sid string) (root string, unmount func() error, err error)
	SignedIn(sid string) bool
	LocalAccounts() ([]api.LocalAccount, error)
	UserLang(sid string) string // "" when unknown
	SystemLang() string
	DetectEnv() detect.Env
	GuardSys() guard.System
	SecureDir(path string) error // SYSTEM and Administrators only
}

// Services controls the Windows service.
type Services interface {
	Install(exePath string) error // create, automatic start, restart on failure
	Start() error
	Stop() error // waits until stopped; nil if not installed
	Delete() error
	Running() bool
}

// Paths are the agent's files.
type Paths struct {
	Dir, Config, State, Usage, Lockout, Log string
}

// PathsIn returns the standard file names in dir.
func PathsIn(dir string) Paths {
	return Paths{
		Dir: dir, Config: filepath.Join(dir, "config.json"), State: filepath.Join(dir, "state.json"),
		Usage: filepath.Join(dir, "usage.json"), Lockout: filepath.Join(dir, "lockout.json"), Log: filepath.Join(dir, "agent.log"),
	}
}

// Agent is the running agent.
type Agent struct {
	Access *api.AccessGate
	Sys    System
	Data   *core.Data
	Paths  Paths
	Now    func() time.Time
	Log    func(format string, args ...any)

	Store *store.Store
	Lock  *core.Lockout
	Guard *guard.Guard

	saveMu  sync.Mutex // writing config.json; taken before mu
	mu      sync.Mutex // cfg
	cfg     core.Config
	applyMu sync.Mutex // st, last and the rest of this group
	st      stateFile
	last    policy.Result
	kept    []byte   // the record as state.json and its copy hold it
	lost    bool     // there was no usable record
	notes   []string // what Load found, for the log
	damaged []string // files whose bytes are put aside before they are written again
	healed  bool
	foundMu sync.Mutex
	found   []detect.Found

	newsOnce sync.Once
	newsR    *news.Reader
}

// news returns the one reader of the news file (P2-252), cached next to the
// agent's other files. It reads nothing until the parent page asks for items.
func (a *Agent) news() *news.Reader {
	a.newsOnce.Do(func() { a.newsR = news.New(filepath.Join(a.Paths.Dir, "news.json"), time.Now) })
	return a.newsR
}

func (a *Agent) now() time.Time {
	if a.Now != nil {
		return a.Now()
	}
	return time.Now()
}

// Local is the agent's clock: the time now at the fixed UTC offset in the
// configuration (never the Windows time zone, which a standard user may change).
func (a *Agent) Local() time.Time {
	return a.now().In(core.Zone(a.Config().UTCOffsetMin))
}

func (a *Agent) logf(format string, args ...any) {
	if a.Log != nil {
		a.Log(format, args...)
	}
}

// Load reads the configuration and state from disk. A damaged file gives way
// to its copy; the first apply, which only a process that writes makes, puts
// things in order.
func Load(sys System, data *core.Data, p Paths, now func() time.Time) (*Agent, error) {
	a := &Agent{Sys: sys, Data: data, Paths: p, Now: now}
	cfg, fromCopy, err := core.LoadKept[core.Config](p.Config)
	if err != nil {
		return nil, fmt.Errorf("read config: %w", err)
	}
	a.cfg = cfg
	if fromCopy {
		a.notes = append(a.notes, "config.json was damaged; its copy took its place")
		a.damaged = append(a.damaged, p.Config)
	}
	if err := a.cfg.Validate(&data.Bands); err != nil {
		return nil, fmt.Errorf("config: %w", err)
	}
	a.refresh()
	if err := a.loadState(); err != nil {
		return nil, err
	}
	st, err := store.Open(p.Usage, a.Local)
	if err != nil {
		return nil, err
	}
	a.Store = st
	if err := st.Save(); err != nil {
		a.logf("save pruned usage: %v", err)
	}
	a.Lock = &core.Lockout{Path: p.Lockout, Now: a.Local}
	a.Guard = &guard.Guard{Sys: sys.GuardSys(), List: data.Unsupported, Protected: a.Protected, Now: now}
	if c, ok := sys.(interface {
		Classify(core.UnsupportedList, string, string) guard.Match
	}); ok {
		a.Guard.Classify = c.Classify // Linux
		a.Guard.Linux = true
	}
	if win, ok := sys.(interface {
		ActiveConsole() (api.Console, bool)
		ActiveConsoleNow() (api.Console, bool)
		LogTo(func(string, ...any))
	}); ok {
		win.LogTo(a.logf)
		a.Access = &api.AccessGate{Read: win.ActiveConsole, ReadNow: win.ActiveConsoleNow}
	}
	a.Guard.Apps = data.Apps.Apps
	a.Guard.Rules = appRules{a}
	return a, nil
}

// refresh brings a stored configuration in line with this program (P2-194).
// The extension ids always come from the program's own data, so a package
// update that carries a new store id reaches the policies and the API at
// once. Where the Firefox add-on comes from the store (Linux), a file:
// address written by an older package is dropped, unless the person who
// installed asked for the file (a PC without internet).
func (a *Agent) refresh() {
	a.cfg.ExtIDs = a.Data.ExtIDs
	if a.firefoxFromStore() && !a.cfg.FirefoxFromFile && strings.HasPrefix(a.cfg.FirefoxInstallURL, "file:") {
		a.cfg.FirefoxInstallURL = ""
	}
}

func (a *Agent) firefoxFromStore() bool {
	l, ok := a.Sys.(interface{ FirefoxFromStore() bool })
	return ok && l.FirefoxFromStore()
}

// inputs are the policy inputs for a configuration: the system's own list of
// browsers when it has one (Linux adds Yandex Browser) and the Firefox
// add-on's store address where that is the default.
func (a *Agent) inputs(cfg core.Config) policy.Inputs {
	in := policy.Inputs{Cfg: cfg, Data: a.Data}
	if l, ok := a.Sys.(interface{ PolicyBrowsers() []policy.Browser }); ok {
		in.Browsers = l.PolicyBrowsers()
	}
	if a.firefoxFromStore() {
		in.FirefoxURL = a.Data.ExtIDs.FirefoxStoreURL()
	}
	return in
}

// appRules gives the guard each account's PC-app rules (P2-160).
type appRules struct{ a *Agent }

// account finds the protected account of a process owner.
func (r appRules) account(cfg core.Config, sid string) (core.Account, bool) {
	if cfg.Mode == core.ModeAll {
		return cfg.Accounts[0], len(cfg.Accounts) == 1
	}
	for _, acct := range cfg.Accounts {
		if strings.EqualFold(acct.SID, sid) {
			return acct, true
		}
	}
	return core.Account{}, false
}

func (r appRules) State(sid string) (guard.AppState, bool) {
	cfg := r.a.Config()
	acct, ok := r.account(cfg, sid)
	if !ok {
		return guard.AppState{}, false
	}
	if session := r.a.Access.View(cfg, acct, r.a.Local()); session != nil && session.Mode == "parent" {
		return guard.AppState{}, false
	}
	return AppStateFor(acct, r.a.Data, r.a.Store, r.a.Local()), true
}

// AppStateFor works out an account's app rules at a moment (also for tests).
func AppStateFor(acct core.Account, data *core.Data, st *store.Store, now time.Time) guard.AppState {
	s := acct.Settings
	out := guard.AppState{Key: acct.SID, Modes: map[string]string{}}
	for _, app := range data.Apps.Apps {
		out.Modes[app.ID] = s.AppMode(app, &data.Bands)
	}
	used, _ := st.GameToday(acct.SID)
	limit := (s.GameMinutes(&data.Bands) + st.Today(acct.SID).ExtraMin) * 60
	out.LeftSec = limit - used
	paused, _ := s.PausedAt(now)
	switch {
	case paused:
		out.Stop = guard.StopPaused
	case s.BedtimeActiveAt(now):
		out.Stop = guard.StopBedtime
	case s.HomeworkActive(now):
		out.Stop = guard.StopHomework
	case out.LeftSec <= 0:
		out.Stop = guard.StopUsed
	}
	return out
}

func (r appRules) AddGame(key string, sec int) { r.a.Store.AddGame(key, sec) }
func (r appRules) Warn(key string) bool        { return r.a.Store.MarkGameWarned(key) }
func (r appRules) Closed(key, appID string)    { r.a.Store.AddAppClosed(key, appID) }

// Config returns a copy of the configuration.
func (a *Agent) Config() core.Config {
	a.mu.Lock()
	defer a.mu.Unlock()
	return a.cfg.Clone()
}

// SaveConfig validates, writes and applies a new configuration.
func (a *Agent) SaveConfig(c core.Config) error {
	if err := c.Validate(&a.Data.Bands); err != nil {
		return err
	}
	if err := a.writeConfig(c); err != nil {
		return err
	}
	keep := map[string]bool{}
	for _, acct := range c.Accounts {
		keep[acct.SID] = true
	}
	a.Store.Prune(keep)
	r := a.Apply(false)
	a.logf("settings saved (version %d): %d written, %d removed, %d pending, %d errors", c.SettingsVersion, r.Written, r.Removed, r.Pending, len(r.Errors))
	return nil
}

// writeConfig puts c on the disk and into memory, so that both always hold
// the same settings.
func (a *Agent) writeConfig(c core.Config) error {
	a.saveMu.Lock()
	defer a.saveMu.Unlock()
	if err := core.SaveKept(a.Paths.Config, c); err != nil {
		return err
	}
	a.mu.Lock()
	a.cfg = c.Clone()
	a.mu.Unlock()
	return nil
}

// Protected reports whether a process owner's SID is protected.
func (a *Agent) Protected(sid string) bool {
	cfg := a.Config()
	if cfg.SetupPending {
		return false
	}
	if cfg.Mode == core.ModeAll {
		if p, ok := a.Sys.(interface{ IsPerson(sid string) bool }); ok {
			return p.IsPerson(sid) // Linux: a person's uid
		}
		// Every person's account: local, domain and Microsoft Entra users.
		return strings.HasPrefix(sid, "S-1-5-21-") || strings.HasPrefix(sid, "S-1-12-1-")
	}
	for _, acct := range cfg.Accounts {
		if strings.EqualFold(acct.SID, sid) {
			return true
		}
	}
	return false
}

func (a *Agent) lang(sid string) string {
	if l := a.Sys.UserLang(sid); l != "" {
		a.st.Langs[sid] = l
		return l
	}
	if l := a.st.Langs[sid]; l != "" {
		return l
	}
	return "en"
}

// targets lists where to write; it must run under applyMu.
func (a *Agent) targets(cfg core.Config) []policy.Target {
	if cfg.Mode == core.ModeAll {
		l := a.Sys.SystemLang()
		if l == "" {
			l = "en"
		}
		return []policy.Target{{Root: "HKLM", Account: cfg.Accounts[0], Lang: l}}
	}
	var out []policy.Target
	for _, acct := range cfg.Accounts {
		out = append(out, policy.Target{Root: policy.RootForSID(acct.SID), Account: acct, Lang: a.lang(acct.SID)})
	}
	return out
}

// Desired returns the entries for the current configuration (for status and tests).
func (a *Agent) Desired() []policy.Entry {
	a.applyMu.Lock()
	defer a.applyMu.Unlock()
	cfg := a.Config()
	if cfg.SetupPending {
		return nil
	}
	return policy.Build(a.inputs(cfg), a.targets(cfg))
}

// Apply writes the policies. With offline set, the hives of signed-out
// protected users are loaded for a moment (used by install and apply-once,
// never by the service loop, so a sign-in is never blocked).
func (a *Agent) Apply(offline bool) policy.Result {
	a.applyMu.Lock()
	defer a.applyMu.Unlock()
	cfg := a.Config()
	// The package starts the setup page before the installing adult has
	// accepted system-wide changes. Even a flush or an empty reconciliation
	// could change another application's files. Do neither while waiting.
	if cfg.SetupPending {
		// A previous Linux package may already have written managed files.
		// Only undo those writes when the Linux image still records them.
		if files, ok := a.Sys.Reg().(*policy.FileRegistry); ok && len(files.Written()) > 0 {
			return a.applyLocked(nil, offline)
		}
		return policy.Result{}
	}
	a.heal()
	desired := policy.Build(a.inputs(cfg), a.targets(cfg))
	return a.applyLocked(desired, offline)
}

// Remove removes or restores everything the agent wrote.
func (a *Agent) Remove(offline bool) policy.Result {
	a.applyMu.Lock()
	defer a.applyMu.Unlock()
	return a.applyLocked(nil, offline)
}

func (a *Agent) applyLocked(desired []policy.Entry, offline bool) policy.Result {
	reg := a.Sys.Reg()
	alias := policy.Alias{Registry: reg, Map: map[string]string{}}
	mem := a.memory(a.Config(), desired == nil)
	var unseen []string
	if offline {
		roots := map[string]bool{}
		for _, e := range desired {
			roots[e.Root] = true
		}
		for _, r := range a.st.Policy.Records {
			roots[r.Root] = true
		}
		if desired == nil {
			for _, r := range mem.Roots {
				roots[r] = true
			}
		}
		for root := range roots {
			sid, ok := strings.CutPrefix(root, `HKU\`)
			if !ok || reg.RootAvailable(root) || a.Sys.SignedIn(sid) {
				continue
			}
			mounted, unmount, err := a.Sys.MountHive(sid)
			if err != nil {
				if desired == nil && errors.Is(err, core.ErrNoProfile) {
					// The profile was deleted: nothing of ours is left there.
					a.forgetRoot(root)
					continue
				}
				a.logf("could not load the profile of %s: %v", sid, err)
				unseen = append(unseen, fmt.Sprintf("the profile of %s could not be opened: %v", sid, err))
				continue
			}
			alias.Map[root] = mounted
			defer func(sid string) {
				if err := unmount(); err != nil {
					a.logf("could not unload the profile of %s: %v", sid, err)
				}
			}(sid)
		}
	}
	res := policy.ApplyWith(alias, &a.st.Policy, desired, mem)
	res.Notes = slices.Concat(a.notes, res.Notes, unseen)
	a.notes = nil
	// Linux: the registry view is rendered to the browsers' policy files.
	if f, ok := reg.(interface{ Flush() error }); ok {
		if err := f.Flush(); err != nil {
			res.Errors = append(res.Errors, "write policy files: "+err.Error())
		}
	}
	if f, ok := reg.(interface{ Notes() []string }); ok {
		res.Notes = append(res.Notes, f.Notes()...)
	}
	previous := a.st.LastApply
	if len(res.Errors) == 0 && res.Pending == 0 {
		a.st.LastApply = a.now()
	}
	a.st.Problems = res.Errors
	switch err := a.saveState(); {
	case err == nil:
		a.lost = false
	case desired == nil && len(res.Errors) == 0 && a.st.Policy.Left() == 0:
		// Everything is undone: there is nothing left to remember.
	default:
		a.st.LastApply = previous
		if e := "save state: " + err.Error(); !slices.Contains(res.Errors, e) {
			res.Errors = append(res.Errors, e)
		}
	}
	a.last = res
	for _, e := range res.Errors {
		a.logf("policy: %s", e)
	}
	for _, n := range res.Notes {
		a.logf("policy: %s", n)
	}
	return res
}

// forgetRoot drops the records of a root that no longer exists.
func (a *Agent) forgetRoot(root string) {
	var recs []policy.Record
	for _, r := range a.st.Policy.Records {
		if !strings.EqualFold(r.Root, root) {
			recs = append(recs, r)
		}
	}
	a.st.Policy.Records = recs
	var keys []policy.KeyRef
	for _, k := range a.st.Policy.CreatedKeys {
		if !strings.EqualFold(k.Root, root) {
			keys = append(keys, k)
		}
	}
	a.st.Policy.CreatedKeys = keys
	a.st.Policy.Moving = slices.DeleteFunc(a.st.Policy.Moving, func(m policy.Move) bool { return strings.EqualFold(m.Root, root) })
}

// Detect refreshes the list of installed browsers.
func (a *Agent) Detect() []detect.Found {
	var f []detect.Found
	if d, ok := a.Sys.(interface {
		DetectBrowsers(core.UnsupportedList) []detect.Found
	}); ok {
		f = d.DetectBrowsers(a.Data.Unsupported) // Linux
	} else {
		f = detect.Detect(a.Sys.DetectEnv(), a.Data.Unsupported)
	}
	a.foundMu.Lock()
	a.found = f
	a.foundMu.Unlock()
	return f
}

// ActiveWithin is how recent an extension report must be to call a browser active.
const ActiveWithin = 15 * time.Minute

// BrowserStatus is the parent page's list of browsers: for each supported
// browser and protected account, "active" only when that browser's extension
// reported in the last 15 minutes; "set" when the policies are written but no
// report came; "waiting" when the account's hive was not loaded yet. Browsers
// we cannot protect are "closed".
func (a *Agent) BrowserStatus() []api.BrowserStatus {
	a.foundMu.Lock()
	found := append([]detect.Found(nil), a.found...)
	a.foundMu.Unlock()
	cfg := a.Config()
	a.applyMu.Lock()
	applied := map[string]bool{}
	applyFailed := len(a.last.Errors) > 0
	for _, r := range a.st.Policy.Records {
		applied[r.Root] = true
	}
	a.applyMu.Unlock()
	now := a.Local()
	var folders map[string]string
	if fs, ok := a.Sys.(interface{ ClosedFolders() map[string]string }); ok {
		folders = fs.ClosedFolders()
	}
	var supported, closed []api.BrowserStatus
	seen := map[string]bool{}
	for _, f := range found {
		if !f.Supported {
			key := "x|" + strings.ToLower(f.Path)
			if !seen[key] {
				seen[key] = true
				closed = append(closed, api.BrowserStatus{Name: f.Name, Path: f.Path, State: "closed", Flatpak: strings.Contains(f.Path, "/flatpak/app/") && !strings.Contains(f.Path, "org.mozilla.firefox")})
			}
			continue
		}
		for _, acct := range cfg.Accounts {
			key := f.ID + "|" + acct.SID
			if seen[key] {
				continue
			}
			seen[key] = true
			root := policy.RootForSID(acct.SID)
			if cfg.Mode == core.ModeAll {
				root = "HKLM"
			}
			b := api.BrowserStatus{Name: f.Name, Path: f.Path, State: "waiting", SID: acct.SID}
			if len(cfg.Accounts) > 1 {
				b.Account = acct.Name
			}
			if applied[root] {
				b.State = "set"
			}
			if c, ok := a.Store.LastContact(acct.SID, f.ID); ok && !c.At.After(now) {
				age := now.Sub(c.At)
				b.AgoMin = int(age / time.Minute)
				b.LastContact = c.At.In(now.Location()).Format("2006-01-02 15:04 -07:00")
				b.ExtensionVersion = c.ExtensionVersion
				if age <= ActiveWithin {
					b.State = "active"
				}
			}
			// A heartbeat shows contact only. A failed write may affect
			// several browser targets, so don't certify any until retry.
			b.ClosedFolder = folders[f.ID]
			if applyFailed || b.ClosedFolder != "" {
				b.State = "unverified"
			}
			supported = append(supported, b)
		}
	}
	sort.SliceStable(supported, func(i, j int) bool { return supported[i].Name < supported[j].Name })
	sort.SliceStable(closed, func(i, j int) bool { return closed[i].Name < closed[j].Name })
	return append(supported, closed...)
}

// LastResult returns the last apply's counts.
func (a *Agent) LastResult() (policy.Result, time.Time, int) {
	a.applyMu.Lock()
	defer a.applyMu.Unlock()
	return a.last, a.st.LastApply, len(a.st.Policy.Records)
}

// Server returns the HTTP server for the extension and the parent page.
func (a *Agent) Server() *api.Server {
	cfg := a.Config()
	var allowed func(string, int, string) bool
	if sys, ok := a.Sys.(interface {
		SetupAllowed(string, int, string) bool
	}); ok {
		allowed = sys.SetupAllowed
	}
	var locked func() bool
	if sys, ok := a.Sys.(interface{ FirefoxFamilyLock() bool }); ok {
		locked = sys.FirefoxFamilyLock
	}
	var admin func(string, int) bool
	var account func(string, int) string
	if sys, ok := a.Sys.(interface{ ParentAccount(string, int) string }); ok {
		account = sys.ParentAccount
	}
	if fs, ok := a.Sys.(interface{ AdminConnection(string, int) bool }); ok {
		admin = fs.AdminConnection
	}
	return &api.Server{
		ParentAccount:   account,
		AdminConnection: admin, ReviewPolicies: a.ReviewPolicies, DecidePolicy: a.DecidePolicy, RebuiltPolicies: a.RebuiltPolicies,
		PolicyState: func() string {
			r, _, _ := a.LastResult()
			if len(r.Errors) > 0 {
				return "policyFailed"
			}
			if r.Pending > 0 {
				return "policyPending"
			}
			return "policyWritten"
		},
		FirefoxFamilyLock: locked,
		SetupAllowed:      allowed,
		Port:              cfg.Port, Bands: &a.Data.Bands, Store: a.Store, Lock: a.Lock, Now: a.Local, Access: a.Access,
		Config: a.Config, Save: a.SaveConfig, Browsers: a.BrowserStatus,
		Recheck:       func() { a.Detect() }, // P2-416: "Check again" looks, it changes nothing
		News:          a.news(),
		Apps:          a.Data.Apps.Apps,
		WholeComputer: wholeComputer(a.Sys),
		LocalAccounts: func() []api.LocalAccount {
			l, err := a.Sys.LocalAccounts()
			if err != nil {
				a.logf("list accounts: %v", err)
			}
			return l
		},
	}
}

// Intervals of the service loop.
const (
	ApplyEvery = 5 * time.Minute
	GuardEvery = 3 * time.Second
	SaveEvery  = time.Minute
)

// Run is the service loop. A value on logon means a user signed in.
func (a *Agent) Run(ctx context.Context, logon <-chan string) {
	core.ClearTemp(a.Paths.Dir, time.Minute)
	a.Detect()
	r := a.Apply(false)
	a.logf("started: %d written, %d unchanged, %d pending, %d errors", r.Written, r.Unchanged, r.Pending, len(r.Errors))
	applyT := time.NewTicker(ApplyEvery)
	guardT := time.NewTicker(GuardEvery)
	saveT := time.NewTicker(SaveEvery)
	defer applyT.Stop()
	defer guardT.Stop()
	defer saveT.Stop()
	var retry <-chan time.Time
	lastPrune := store.DayKey(a.Local())
	recent := true // what a power cut left just before this start is still too young to clear
	for {
		select {
		case <-ctx.Done():
			_ = a.Store.Save()
			return
		case <-applyT.C:
			if recent {
				core.ClearTemp(a.Paths.Dir, time.Minute)
				recent = false
			}
			a.Detect()
			if r := a.Apply(false); r.Written+r.Removed > 0 || len(r.Errors) > 0 {
				a.logf("loop: %d written, %d removed, %d pending, %d errors", r.Written, r.Removed, r.Pending, len(r.Errors))
			}
		case sid := <-logon:
			if a.Protected(sid) || a.Config().Mode == core.ModeAll {
				r := a.Apply(false)
				a.logf("sign-in: %d written, %d pending", r.Written, r.Pending)
				retry = time.After(20 * time.Second)
			}
		case <-retry:
			retry = nil
			a.Detect()
			a.Apply(false)
		case <-guardT.C:
			if a.Config().SetupPending {
				continue
			}
			if a.Access != nil {
				a.Access.Poll(a.Config(), a.Local())
			}
			if n, err := a.Guard.Tick(); n > 0 {
				a.logf("closed %d browser or app process(es)", n)
			} else if err != nil {
				a.logf("guard: %v", err)
			}
		case <-saveT.C:
			if day := store.DayKey(a.Local()); day != lastPrune {
				a.Store.Prune(nil)
				lastPrune = day
			}
			if err := a.Store.Save(); err != nil {
				a.logf("save usage: %v", err)
			}
		}
	}
}

// wholeComputer reports whether the system has machine-wide browser policies only (Linux).
func wholeComputer(sys System) bool {
	w, ok := sys.(interface{ WholeComputerOnly() bool })
	return ok && w.WholeComputerOnly()
}

// GuardList is the guard-list command's answer.
func (a *Agent) GuardList(all bool) ([]string, error) { return a.Guard.Report(all) }
