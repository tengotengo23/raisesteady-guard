package agent

import (
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"time"

	"raisesteady-guard/agent/internal/api"
	"raisesteady-guard/agent/internal/core"
	"raisesteady-guard/agent/internal/policy"
)

// Errors with their own exit codes (see main.go).
var (
	ErrWrongPin = errors.New("the PIN is not right")
	ErrUsage    = errors.New("usage")
)

// InstallOptions are the install command's flags.
type InstallOptions struct {
	Accounts   string // "all" or "S-1-5-21-...,S-1-5-21-..."
	Band       string
	Pin        string
	Port       int
	ExePath    string
	FirefoxXPI string // install_url for Firefox; "" = the platform's default
	// FirefoxFromFile records that FirefoxXPI is a file the installing person
	// asked for (Linux, --firefox-xpi): it is kept across updates.
	FirefoxFromFile bool
	// FamilyDNSOff starts new accounts without the AdGuard DNS Family resolver.
	// Accounts kept from an earlier install keep their own choice.
	FamilyDNSOff bool
}

// ParseAccounts turns the --accounts flag into a mode and SIDs.
func ParseAccounts(s string) (mode string, sids []string, err error) {
	s = strings.TrimSpace(s)
	if strings.EqualFold(s, "all") {
		return core.ModeAll, nil, nil
	}
	for _, p := range strings.Split(s, ",") {
		p = strings.TrimSpace(p)
		if p == "" {
			continue
		}
		if !core.ValidSID(p) {
			return "", nil, fmt.Errorf("%w: %q is not a SID", ErrUsage, p)
		}
		dup := false
		for _, x := range sids {
			dup = dup || strings.EqualFold(x, p)
		}
		if !dup {
			sids = append(sids, p)
		}
	}
	if len(sids) == 0 {
		return "", nil, fmt.Errorf("%w: --accounts needs all or SIDs", ErrUsage)
	}
	return core.ModeUsers, sids, nil
}

// NoPin reports that there is no PIN to ask for: setup is not finished, or the
// settings are lost and the PIN with them. Then an administrator decides; the
// child's account can neither get there nor damage the settings.
func NoPin(p Paths) bool {
	cfg, _, err := core.LoadKept[core.Config](p.Config)
	if err == nil {
		return cfg.SetupPending
	}
	return errors.Is(err, os.ErrNotExist) || errors.Is(err, core.ErrDamaged)
}

// VerifyPin checks a PIN against the installed configuration, with the shared lockout.
func VerifyPin(p Paths, pin string, now func() time.Time) error {
	if NoPin(p) {
		return nil
	}
	cfg, _, err := core.LoadKept[core.Config](p.Config)
	if err != nil {
		return fmt.Errorf("read config: %w", err)
	}
	l := &core.Lockout{Path: p.Lockout, Now: now}
	ok, _, _, err := l.Verify(cfg.Pin, pin)
	if err != nil {
		return err
	}
	if !ok {
		return ErrWrongPin
	}
	return nil
}

// settle puts the program that takes over on the disk for good, with its links
// and its unit, where the service manager can do that (Linux). It comes before
// the first change: a disk may keep the records that Guard flushes and lose a
// program copied a moment earlier, and after a power cut the version before
// would run on records made for this one. A full disk shows itself here too,
// while the service that runs still protects.
func settle(svc Services, exePath string) error {
	s, ok := svc.(interface{ Settle(exePath string) error })
	if !ok {
		return nil
	}
	if err := s.Settle(exePath); err != nil {
		return fmt.Errorf("the new program is not safely on the disk, so nothing was changed: %w", err)
	}
	return nil
}

// Install writes the configuration, applies the policies once and starts the service.
func Install(sys System, svc Services, data *core.Data, p Paths, o InstallOptions, now func() time.Time) (res policy.Result, err error) {
	var none policy.Result
	if !core.ValidPin(o.Pin) {
		return none, fmt.Errorf("%w: the PIN must be 4 to 8 digits", ErrUsage)
	}
	band, ok := data.Bands.Get(o.Band)
	if !ok {
		return none, fmt.Errorf("%w: unknown age band %q", ErrUsage, o.Band)
	}
	mode, sids, err := ParseAccounts(o.Accounts)
	if err != nil {
		return none, err
	}
	if o.Port == 0 {
		o.Port = core.DefaultPort
	}
	// Reinstall or update: only with the PIN already set.
	if err := VerifyPin(p, o.Pin, now); err != nil {
		return none, err
	}
	old, _, err := core.LoadKept[core.Config](p.Config)
	haveOld := err == nil
	names := map[string]string{}
	if mode == core.ModeUsers {
		local, err := sys.LocalAccounts()
		if err != nil {
			return none, fmt.Errorf("list accounts: %w", err)
		}
		for _, la := range local {
			names[strings.ToUpper(la.SID)] = la.Name
		}
		for _, s := range sids {
			if _, ok := names[strings.ToUpper(s)]; !ok {
				return none, fmt.Errorf("%w: %s is not an account on this PC", ErrUsage, s)
			}
		}
	}
	hash, err := core.HashPin(o.Pin)
	if err != nil {
		return none, err
	}
	if err := settle(svc, o.ExePath); err != nil {
		return none, err
	}
	if haveOld || svc.Running() {
		_ = svc.Stop()
		defer func() {
			if err != nil {
				_ = svc.Start() // what ran before runs on
			}
		}()
		// What the service saved until it stopped is what counts now. If it
		// brought back lost settings, their PIN has not been asked for yet.
		if last, _, e := core.LoadKept[core.Config](p.Config); e == nil {
			if !haveOld {
				if err = VerifyPin(p, o.Pin, now); err != nil {
					return none, err
				}
			}
			old, haveOld = last, true
		}
	}
	clock := now
	if clock == nil {
		clock = time.Now
	}
	cfg := core.Config{
		Version: 1, InstallID: core.RandomHex(16), Port: o.Port, Mode: mode, Pin: hash,
		ExtIDs: data.ExtIDs, FirefoxInstallURL: o.FirefoxXPI, FirefoxFromFile: o.FirefoxFromFile, SettingsVersion: 1,
		UTCOffsetMin: core.SystemOffsetMin(clock()),
	}
	// On a reinstall or update every account that stays keeps its settings,
	// lists, switches and token; new accounts start from the chosen band.
	kept := map[string]core.Account{}
	if haveOld {
		if old.InstallID != "" {
			cfg.InstallID = old.InstallID
			cfg.TutorPass = old.TutorPass
		}
		if core.ValidOffset(old.UTCOffsetMin) {
			cfg.UTCOffsetMin = old.UTCOffsetMin
		}
		if cfg.FirefoxInstallURL == "" {
			cfg.FirefoxInstallURL, cfg.FirefoxFromFile = old.FirefoxInstallURL, old.FirefoxFromFile
		}
		cfg.SettingsVersion = old.SettingsVersion + 1
		cfg.News, cfg.NewsHidden = old.News, old.NewsHidden
		for _, a := range old.Accounts {
			if core.ValidToken(a.Token) {
				kept[strings.ToUpper(a.SID)] = a
			}
		}
	}
	st := core.SettingsForBand(band)
	st.FamilyDNSOff = o.FamilyDNSOff
	account := func(sid, name string) core.Account {
		if a, ok := kept[strings.ToUpper(sid)]; ok && a.Settings.Validate(&data.Bands) == nil {
			if name != "" {
				a.Name = name
			}
			if old.SetupPending {
				// The waiting settings were never the parent's choice: the
				// account keeps its token (the browsers already have it) and
				// takes the chosen age band.
				a.Settings = st
			}
			return a
		}
		return core.Account{SID: sid, Name: name, Token: core.NewToken(), Settings: st}
	}
	if mode == core.ModeAll {
		cfg.Accounts = []core.Account{account(core.AllSID, "*")}
	} else {
		for _, s := range sids {
			cfg.Accounts = append(cfg.Accounts, account(s, names[strings.ToUpper(s)]))
		}
	}
	if err := cfg.Validate(&data.Bands); err != nil {
		return none, err
	}
	if err := os.MkdirAll(p.Dir, 0o700); err != nil {
		return none, err
	}
	if err := sys.SecureDir(p.Dir); err != nil {
		return none, fmt.Errorf("protect %s: %w", p.Dir, err)
	}
	if _, err := os.Stat(p.Config); err == nil && !haveOld {
		_ = core.SetAside(p.Config) // damaged beyond use; the new one starts afresh
	}
	if err := core.SaveKept(p.Config, cfg); err != nil {
		return none, err
	}
	a, err := Load(sys, data, p, now)
	if err != nil {
		return none, err
	}
	res = a.Apply(true)
	if err := svc.Install(o.ExePath); err != nil {
		return res, fmt.Errorf("install service: %w", err)
	}
	if err := svc.Start(); err != nil {
		return res, fmt.Errorf("start service: %w", err)
	}
	return res, nil
}

// PackageInstall is what a Linux package runs after its files are in place
// (root, no question asked, P2-194). It returns fresh = true when this is a
// new installation.
//
// Without a configuration it writes one that waits for the parent's first-run
// setup. The service runs the setup page only until confirmation. No
// policies, extension, DNS filter or app limits are applied in the meantime.
// With a configuration (a package update) nothing in it changes; the policies
// are written again so that new extension ids and addresses reach the
// browsers. Either way the service is installed, enabled and started.
func PackageInstall(sys System, svc Services, data *core.Data, p Paths, exePath string, now func() time.Time) (res policy.Result, fresh bool, err error) {
	switch _, _, err := core.LoadKept[core.Config](p.Config); {
	case err == nil:
	case errors.Is(err, os.ErrNotExist):
		fresh = true
	default:
		// A configuration we cannot read is the parent's: never replace it.
		return res, false, fmt.Errorf("read config: %w", err)
	}
	if err := settle(svc, exePath); err != nil {
		return res, fresh, err
	}
	if fresh {
		cfg, err := PendingConfig(data, now)
		if err != nil {
			return res, true, err
		}
		cfg.SetupOwner = setupOwner(sys)
		if err := os.MkdirAll(p.Dir, 0o700); err != nil {
			return res, true, err
		}
		if err := sys.SecureDir(p.Dir); err != nil {
			return res, true, fmt.Errorf("protect %s: %w", p.Dir, err)
		}
		if err := core.SaveKept(p.Config, cfg); err != nil {
			return res, true, err
		}
	}
	// Read the configuration before the service is stopped: when an update
	// cannot use it, the service that runs now keeps running and protecting.
	a, err := Load(sys, data, p, now)
	if err != nil {
		return res, fresh, err
	}
	if !fresh {
		_ = svc.Stop() // the new program writes the policies, then starts again
		// What the service noted until it stopped is what counts now.
		if a, err = Load(sys, data, p, now); err == nil {
			err = nameSetupOwner(sys, a)
		}
		if err != nil {
			_ = svc.Start()
			return res, fresh, err
		}
	}
	res = a.Apply(true)
	if err := svc.Install(exePath); err != nil {
		if !fresh {
			_ = svc.Start()
		}
		return res, fresh, fmt.Errorf("install service: %w", err)
	}
	if err := svc.Start(); err != nil {
		return res, fresh, fmt.Errorf("start service: %w", err)
	}
	return res, fresh, nil
}

// setupOwner is the person who installs Guard, where the system can tell: only
// that account may finish the setup on the page. "" leaves it to an
// administrator in a terminal.
func setupOwner(sys System) string {
	if s, ok := sys.(interface{ SetupOwner() string }); ok {
		return s.SetupOwner()
	}
	return ""
}

// nameSetupOwner does the same for a setup that has been waiting since 0.7.3,
// which kept no note of that person: the page would let nobody finish it.
func nameSetupOwner(sys System, a *Agent) error {
	cfg := a.Config()
	if !cfg.SetupPending || cfg.SetupOwner != "" {
		return nil
	}
	if cfg.SetupOwner = setupOwner(sys); cfg.SetupOwner == "" {
		return nil
	}
	return a.writeConfig(cfg)
}

// PendingConfig is the configuration between the package install and the
// first-run setup: every person's account, the oldest age band's content
// rules (the child's age is not known yet), no limits, no PIN.
func PendingConfig(data *core.Data, now func() time.Time) (core.Config, error) {
	if len(data.Bands.List) == 0 {
		return core.Config{}, errors.New("no age bands in this build")
	}
	oldest := data.Bands.List[0]
	for _, b := range data.Bands.List {
		if b.MinAge > oldest.MinAge {
			oldest = b
		}
	}
	clock := now
	if clock == nil {
		clock = time.Now
	}
	cfg := core.Config{
		Version: 1, InstallID: core.RandomHex(16), Port: core.DefaultPort, Mode: core.ModeAll,
		ExtIDs: data.ExtIDs, SettingsVersion: 1, UTCOffsetMin: core.SystemOffsetMin(clock()),
		SetupPending: true,
		Accounts:     []core.Account{{SID: core.AllSID, Name: "*", Token: core.NewToken(), Settings: core.PendingSettings(oldest)}},
	}
	return cfg, cfg.Validate(&data.Bands)
}

// Uninstall checks the PIN, stops the service, removes every policy the agent
// wrote, deletes the service and the data folder.
func Uninstall(sys System, svc Services, data *core.Data, p Paths, pin string, now func() time.Time) (policy.Result, error) {
	if err := VerifyPin(p, pin, now); err != nil {
		return policy.Result{}, err
	}
	return removeAll(sys, svc, data, p, now)
}

// PackageRemove is Uninstall for a Linux package manager: only root can run
// it, and root is the parent's administrator account, so no PIN is asked.
func PackageRemove(sys System, svc Services, data *core.Data, p Paths, now func() time.Time) (policy.Result, error) {
	return removeAll(sys, svc, data, p, now)
}

// removeAll undoes everything. It does not depend on Guard's own files: with
// a damaged or missing record the policies recognise Guard's values by what
// they contain. Until the policies are gone nothing else is deleted, and after
// a failure protection starts again, so that a second run can finish.
func removeAll(sys System, svc Services, data *core.Data, p Paths, now func() time.Time) (policy.Result, error) {
	var none policy.Result
	if err := svc.Stop(); err != nil {
		return none, fmt.Errorf("stop service: %w", err)
	}
	if _, err := os.Stat(p.Dir); errors.Is(err, os.ErrNotExist) {
		// Linux keeps its working copy of the policy files here.
		if err := os.MkdirAll(p.Dir, 0o700); err == nil {
			_ = sys.SecureDir(p.Dir)
		}
	}
	a := &Agent{Sys: sys, Data: data, Paths: p, Now: now}
	if cfg, _, err := core.LoadKept[core.Config](p.Config); err == nil {
		a.cfg = cfg
	}
	if err := a.loadState(); err != nil {
		_ = svc.Start()
		return none, err
	}
	res := a.Remove(true)
	if left := a.st.Policy.Left(); len(res.Errors) > 0 || left > 0 {
		_ = svc.Start()
		return res, fmt.Errorf("could not remove %d policy value(s); nothing else was changed", left)
	}
	if err := svc.Delete(); err != nil {
		return res, fmt.Errorf("delete service: %w", err)
	}
	if err := os.RemoveAll(p.Dir); err != nil {
		return res, fmt.Errorf("delete %s: %w", p.Dir, err)
	}
	// Until the deletion is on the disk, a power cut could bring the folder
	// back, and Guard with it. All is removed by now, so a folder that cannot
	// be flushed is no reason to report a failure.
	_ = core.SyncDir(filepath.Dir(p.Dir))
	return res, nil
}

// Status is the status command's answer (no tokens, no PIN).
type Status struct {
	App             string              `json:"app"`
	Installed       bool                `json:"installed"`
	ServiceRunning  bool                `json:"serviceRunning"`
	Mode            string              `json:"mode,omitempty"`
	Port            int                 `json:"port,omitempty"`
	Accounts        []StatusAccount     `json:"accounts,omitempty"`
	ExtIDs          core.ExtIDs         `json:"extIds"`
	Policies        int                 `json:"policiesWritten"`
	LastApply       time.Time           `json:"lastApply,omitempty"`
	Browsers        []api.BrowserStatus `json:"browsers,omitempty"`
	MissingData     []string            `json:"missingData,omitempty"`
	SettingsVersion int                 `json:"settingsVersion,omitempty"`
	// SetupPending: the package is installed but setup is unfinished.
	SetupPending bool `json:"setupPending,omitempty"`
}

// StatusAccount is one protected account in the status.
type StatusAccount struct {
	SID  string `json:"sid"`
	Name string `json:"name"`
	Band string `json:"band"`
}

// GetStatus builds the status from disk.
func GetStatus(sys System, svc Services, data *core.Data, p Paths, now func() time.Time) Status {
	s := Status{App: core.AppName, ServiceRunning: svc.Running(), ExtIDs: data.ExtIDs, MissingData: data.Missing}
	a, err := Load(sys, data, p, now)
	if err != nil {
		return s
	}
	cfg := a.Config()
	s.Installed, s.Mode, s.Port, s.SettingsVersion = true, cfg.Mode, cfg.Port, cfg.SettingsVersion
	s.SetupPending = cfg.SetupPending
	for _, acct := range cfg.Accounts {
		s.Accounts = append(s.Accounts, StatusAccount{SID: acct.SID, Name: acct.Name, Band: acct.Band})
	}
	_, s.LastApply, s.Policies = a.LastResult()
	a.Detect()
	s.Browsers = a.BrowserStatus()
	return s
}
