// Command raisesteady-guard-agent is the Windows service and command-line tool of
// RaiseSteady Guard (code name RaiseSteady Guard). Run "raisesteady-guard-agent help".
package main

import (
	"bytes"
	"context"
	"encoding/binary"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"time"
	"unicode/utf16"

	"raisesteady-guard/agent/internal/agent"
	"raisesteady-guard/agent/internal/core"
	"raisesteady-guard/agent/internal/policy"
	"raisesteady-guard/agent/internal/update"
)

var version = "dev"

// Exit codes the installer reads.
const (
	exitOK       = 0
	exitError    = 1
	exitUsage    = 2
	exitWrongPin = 3
	exitLocked   = 4
	exitNotAdmin = 5
)

const usage = `raisesteady-guard: the Windows and Linux service of ` + core.AppName + `.

  service                         run as the RaiseSteadyGuard service (the service manager does this)
  install --accounts all|SID,SID --band ID (--pin PIN | --pin-env NAME) [--port N] [--firefox-xpi URL] [--family-dns on|off]
  uninstall (--pin PIN | --pin-env NAME)
  verify-pin (--pin PIN | --pin-env NAME)
  apply-once                      write the policies now (administrators)
  status                          show the state as JSON (no PIN, no tokens)
  list-accounts [--ini PATH]      list this PC's accounts (for the installer)
  setup [--yes --band ID (--pin PIN | --pin-env NAME) --family-dns on|off]
                                  Linux: terms, age, PIN and family filter in the terminal (sudo);
                                  the parent page asks the same after a package install
  package-install                 Linux: what the package runs after install or update (root, asks
                                  nothing): protects the browsers, starts the service, opens the parent page
  update-install                  Windows: what the setup runs on a silent self-update (administrators):
                                  keeps the configuration, moves the service to this program
  package-remove                  Linux: what the package manager runs on removal (root, no PIN)
  open-page [--wait] [--login]    Linux: open the parent page in your browser (the app menu does this)
  guard-list                      what the browser guard sees now and what it would close (administrators)
  policy-check [(--keep|--remove|--undo) --seen ID]
                                  Linux: settings of unknown origin that wait for an administrator (stop
                                  the service first); without a choice it lists them
  reset-pin [--pin-env NAME]
                                  Linux: a new parent PIN when the old one is forgotten (administrators);
                                  accounts and settings stay
  last-input                      Windows: when the keyboard or mouse was last used in this session, as the
                                  exit code (the service asks this while Together or Parent is on)
  version

Exit codes: 0 ok, 1 error, 2 usage, 3 wrong PIN, 4 PIN locked, 5 needs an administrator.
`

func main() { os.Exit(run(os.Args[1:], os.Stdout, os.Stderr)) }

// logger writes to agent.log in the data folder (rotated at 1 MB) and, for
// commands, to stderr. It never receives a PIN or a token.
type logger struct {
	mu   sync.Mutex
	path string
	echo io.Writer
}

func (l *logger) logf(format string, args ...any) {
	line := time.Now().Format(time.RFC3339) + " " + fmt.Sprintf(format, args...) + "\n"
	l.mu.Lock()
	defer l.mu.Unlock()
	if l.echo != nil {
		io.WriteString(l.echo, line)
	}
	if l.path == "" {
		return
	}
	if st, err := os.Stat(l.path); err == nil && st.Size() > 1<<20 {
		_ = os.Rename(l.path, l.path+".1")
	}
	if f, err := os.OpenFile(l.path, os.O_APPEND|os.O_CREATE|os.O_WRONLY, 0o600); err == nil {
		f.WriteString(line)
		f.Close()
	}
}

func readPin(fs *flag.FlagSet, pin, pinEnv *string) (string, error) {
	p := *pin
	if *pinEnv != "" {
		if !strings.HasPrefix(*pinEnv, "KG_") {
			return "", errors.New("--pin-env must name a KG_ variable")
		}
		p = os.Getenv(*pinEnv)
	}
	if !core.ValidPin(p) {
		return "", errors.New("the PIN must be 4 to 8 digits")
	}
	return p, nil
}

// removed reports a removal: what was undone, what stays and why, and after a
// failure what stood in the way.
func removed(res policy.Result, err error, stdout, stderr io.Writer) int {
	if err == nil {
		fmt.Fprintf(stdout, "Removed. %d policy values removed or put back.\n", res.Removed)
	}
	for _, e := range res.Errors {
		fmt.Fprintln(stderr, "  "+e)
	}
	for _, n := range res.Notes {
		fmt.Fprintln(stdout, "  "+n)
	}
	return codeFor(err, stderr)
}

func codeFor(err error, stderr io.Writer) int {
	switch {
	case err == nil:
		return exitOK
	case errors.Is(err, core.ErrLocked):
		fmt.Fprintln(stderr, "PIN checks are locked for a while after five wrong tries.")
		return exitLocked
	case errors.Is(err, agent.ErrWrongPin):
		fmt.Fprintln(stderr, "The PIN is not right.")
		return exitWrongPin
	case errors.Is(err, agent.ErrUsage):
		fmt.Fprintln(stderr, err)
		return exitUsage
	}
	fmt.Fprintln(stderr, "error:", err)
	return exitError
}

func run(args []string, stdout, stderr io.Writer) int {
	if len(args) == 0 {
		fmt.Fprint(stderr, usage)
		return exitUsage
	}
	cmd, rest := args[0], args[1:]
	fs := flag.NewFlagSet(cmd, flag.ContinueOnError)
	fs.SetOutput(stderr)
	accounts := fs.String("accounts", "", "all or SIDs")
	band := fs.String("band", "", "age band id")
	pin := fs.String("pin", "", "parent PIN")
	pinEnv := fs.String("pin-env", "", "environment variable holding the PIN")
	port := fs.Int("port", core.DefaultPort, "localhost port")
	xpi := fs.String("firefox-xpi", "", "Firefox install_url")
	familyDNS := fs.String("family-dns", "on", "on or off: the AdGuard DNS Family resolver for new accounts")
	ini := fs.String("ini", "", "write an INI file")
	yes := fs.Bool("yes", false, "setup: ask nothing (give --band and the PIN)")
	wait := fs.Bool("wait", false, "open-page: wait until the service answers")
	login := fs.Bool("login", false, "open-page: at sign-in, only while the first-run setup waits")
	all := fs.Bool("all", false, "guard-list: every process, not only browsers")
	keep := fs.Bool("keep", false, "retain the reviewed policy")
	remove := fs.Bool("remove", false, "remove the reviewed setting when no longer required")
	undo := fs.Bool("undo", false, "restore a reviewed setting")
	seen := fs.String("seen", "", "review identifier printed by policy-check")
	if err := fs.Parse(rest); err != nil {
		return exitUsage
	}
	if cmd == "reset-pin" {
		// Arguments can be recorded in process listings, shell history and system logs.
		unexpected := fs.NArg() != 0
		fs.Visit(func(f *flag.Flag) {
			if f.Name != "pin-env" || *pinEnv == "" {
				unexpected = true
			}
		})
		if unexpected {
			fmt.Fprintln(stderr, "Use reset-pin at a terminal or supply --pin-env NAME.")
			return exitUsage
		}
	}
	switch cmd {
	case "help", "-h", "--help":
		fmt.Fprint(stdout, usage)
		return exitOK
	case "version":
		fmt.Fprintln(stdout, core.AppName, version)
		return exitOK
	case "last-input":
		return lastInput(stderr)
	}
	if !supported() {
		fmt.Fprintln(stderr, "This command works on Windows and Linux only.")
		return exitError
	}
	data, err := core.LoadData()
	if err != nil {
		fmt.Fprintln(stderr, "error:", err)
		return exitError
	}
	paths := agent.PathsIn(dataDir())
	sys, svcs := platform(data)
	// Linux: Firefox takes the add-on from addons.mozilla.org unless
	// --firefox-xpi names a file (a PC without internet).
	fromStore := false
	if l, ok := sys.(interface{ FirefoxFromStore() bool }); ok {
		fromStore = l.FirefoxFromStore()
	}
	xpiFromFile := fromStore && strings.HasPrefix(*xpi, "file:")
	needAdmin := func() bool {
		if isAdmin() {
			return true
		}
		fmt.Fprintln(stderr, adminHint)
		return false
	}
	switch cmd {
	case "service":
		if !isService() {
			fmt.Fprintln(stderr, "The service manager starts this command.")
			return exitUsage
		}
		lg := &logger{path: paths.Log}
		err := runService(func(ctx context.Context, logon <-chan string) error {
			return serve(ctx, logon, sys, data, paths, lg)
		})
		if err != nil {
			lg.logf("service ended: %v", err)
			return exitError
		}
		return exitOK
	case "install":
		if !needAdmin() {
			return exitNotAdmin
		}
		p, err := readPin(fs, pin, pinEnv)
		if err != nil {
			fmt.Fprintln(stderr, err)
			return exitUsage
		}
		if *familyDNS != "on" && *familyDNS != "off" {
			fmt.Fprintln(stderr, "--family-dns must be on or off")
			return exitUsage
		}
		exe, err := os.Executable()
		if err != nil {
			return codeFor(err, stderr)
		}
		if *xpi == "" && !fromStore {
			*xpi = defaultXPIURL(exe)
		}
		acc, err := checkAccounts(*accounts)
		if err != nil {
			fmt.Fprintln(stderr, err)
			return exitUsage
		}
		res, err := agent.Install(sys, svcs, data, paths, agent.InstallOptions{
			Accounts: acc, Band: *band, Pin: p, Port: *port, ExePath: exe, FirefoxXPI: *xpi,
			FirefoxFromFile: xpiFromFile, FamilyDNSOff: *familyDNS == "off",
		}, nil)
		lg := &logger{path: paths.Log}
		if err == nil {
			lg.logf("installed %s: %d policy values written, %d waiting for a sign-in, %d errors", version, res.Written, res.Pending, len(res.Errors))
			fmt.Fprintf(stdout, "Installed. %d policy values written, %d waiting for the child's first sign-in.\n", res.Written, res.Pending)
			if len(data.Missing) > 0 {
				fmt.Fprintf(stdout, "Built without: %s\n", strings.Join(data.Missing, ", "))
			}
		}
		return codeFor(err, stderr)
	case "setup":
		if !needAdmin() {
			return exitNotAdmin
		}
		if setupRefused(svcs, paths) {
			fmt.Fprintln(stderr, "Use the parent page while the Guard service is running.")
			return exitError
		}
		f := setupFlags{yes: *yes, band: *band, port: *port, xpi: *xpi, xpiFromFile: xpiFromFile}
		fs.Visit(func(fl *flag.Flag) {
			if fl.Name == "family-dns" {
				f.familyDNS = *familyDNS
			}
		})
		if *pin != "" || *pinEnv != "" {
			p, err := readPin(fs, pin, pinEnv)
			if err != nil {
				fmt.Fprintln(stderr, err)
				return exitUsage
			}
			f.pin = p
		}
		if f.xpi == "" && !fromStore {
			// the add-on next to the program first: the .tar.gz puts both in /opt/raisesteady-guard
			// (P2-159; setup used only the packages' /usr/lib path)
			exe, _ := os.Executable()
			f.xpi = defaultXPIURL(exe)
		}
		sio := newSetupIO(stdout)
		sio.lang = langFromEnv()
		code := runSetup(sio, f, sys, svcs, data, paths)
		if code == exitOK {
			(&logger{path: paths.Log}).logf("setup %s done", version)
		}
		return code
	case "reset-pin":
		// Linux only: an administrator can remove Guard there without the PIN
		// anyway. On Windows the PIN also holds against an administrator, because
		// a child may have such an account.
		if !canResetPin {
			fmt.Fprintln(stderr, "This command works on Linux only.")
			return exitError
		}
		if !needAdmin() {
			return exitNotAdmin
		}
		given := ""
		if *pinEnv != "" {
			p, err := readPin(fs, pin, pinEnv)
			if err != nil {
				fmt.Fprintln(stderr, err)
				return exitUsage
			}
			given = p
		}
		sio := newSetupIO(stdout)
		sio.lang = langFromEnv()
		code := runResetPin(sio, given, svcs, paths, stderr)
		if code == exitOK {
			(&logger{path: paths.Log}).logf("an administrator set a new parent PIN (reset-pin)")
		}
		return code
	case "guard-list":
		// What the guard sees now: each person's browser process and what it would do.
		if !needAdmin() {
			return exitNotAdmin
		}
		a, err := agent.Load(sys, data, paths, nil)
		if err != nil {
			return codeFor(err, stderr)
		}
		lines, err := a.GuardList(*all)
		if err != nil {
			return codeFor(err, stderr)
		}
		for _, l := range lines {
			fmt.Fprintln(stdout, l)
		}
		return exitOK
	case "update-install":
		// The Windows setup runs this on a silent self-update (P2-260): the
		// account, age, PIN and settings stay exactly as they are; only the
		// service moves to the new program. Without a configuration there is
		// nothing to update and it refuses.
		if !needAdmin() {
			return exitNotAdmin
		}
		if _, err := os.Stat(paths.Config); err != nil {
			fmt.Fprintln(stderr, "update-install: no installed configuration; run install instead")
			return exitUsage
		}
		exe, err := os.Executable()
		if err != nil {
			return codeFor(err, stderr)
		}
		res, _, err := agent.PackageInstall(sys, svcs, data, paths, exe, nil)
		lg := &logger{path: paths.Log}
		if err != nil {
			lg.logf("update install %s: %v", version, err)
			return codeFor(err, stderr)
		}
		lg.logf("update install %s: %d policy values written, %d errors", version, res.Written, len(res.Errors))
		// The setup deletes the old program only after this returns 0, so
		// the new service must be up and still up a few seconds later;
		// otherwise the setup puts the old program back and starts it.
		if !confirmRunning(svcs, 20*time.Second, 5*time.Second, time.Sleep) {
			lg.logf("update install %s: the service is not running; the setup restores the old version", version)
			fmt.Fprintln(stderr, "update-install: the service did not stay running")
			return exitError
		}
		return exitOK
	case "package-install":
		if !needAdmin() {
			return exitNotAdmin
		}
		exe, err := os.Executable()
		if err != nil {
			return codeFor(err, stderr)
		}
		res, fresh, err := agent.PackageInstall(sys, svcs, data, paths, exe, nil)
		lg := &logger{path: paths.Log}
		if err != nil {
			lg.logf("package install %s: %v", version, err)
			return codeFor(err, stderr)
		}
		lg.logf("package install %s (new: %v): %d policy values written, %d errors", version, fresh, res.Written, len(res.Errors))
		if fresh {
			// A new installation: the parent page with the first-run setup
			// opens in the browser of the person at the screen.
			n := openForDesktopUsers(sys, exe)
			lg.logf("parent page opened for %d signed-in person(s)", n)
			fmt.Fprintln(stdout, "RaiseSteady Guard is installed. Protection starts after setup. Open RaiseSteady Guard in the app menu to finish.")
		}
		return exitOK
	case "open-page":
		return openPage(sys, *wait, *login, stderr)
	case "package-remove":
		if !needAdmin() {
			return exitNotAdmin
		}
		res, err := agent.PackageRemove(sys, svcs, data, paths, nil)
		return removed(res, err, stdout, stderr)
	case "uninstall":
		if !needAdmin() {
			return exitNotAdmin
		}
		p, err := readPin(fs, pin, pinEnv)
		if err != nil && !agent.NoPin(paths) {
			fmt.Fprintln(stderr, err)
			return exitUsage
		}
		res, err := agent.Uninstall(sys, svcs, data, paths, p, nil)
		return removed(res, err, stdout, stderr)
	case "verify-pin":
		if !needAdmin() {
			return exitNotAdmin
		}
		p, err := readPin(fs, pin, pinEnv)
		if err != nil && !agent.NoPin(paths) {
			fmt.Fprintln(stderr, err)
			return exitWrongPin
		}
		return codeFor(agent.VerifyPin(paths, p, nil), stderr)
	case "policy-check":
		if !needAdmin() {
			return exitNotAdmin
		}
		if svcs.Running() {
			fmt.Fprintln(stderr, "Stop the Guard service first. Start it again after the review.")
			return exitError
		}
		a, e := agent.Load(sys, data, paths, nil)
		if e != nil {
			return codeFor(e, stderr)
		}
		actions := []string{}
		if *keep {
			actions = append(actions, policy.Keep)
		}
		if *remove {
			actions = append(actions, policy.Remove)
		}
		if *undo {
			actions = append(actions, policy.Undo)
		}
		if fs.NArg() != 0 || len(actions) > 1 || (*seen == "") != (len(actions) == 0) {
			return exitUsage
		}
		if len(actions) == 1 {
			return codeFor(a.DecidePolicy(actions[0], *seen), stderr)
		}
		for _, row := range a.ReviewPolicies() {
			flag := "--keep or --remove"
			if row.Undo {
				flag = "--undo"
			}
			fmt.Fprintf(stdout, "%s %s\n%s with --seen %s\n", row.Path, row.Value, flag, row.Seen)
		}
		return exitOK
	case "apply-once":
		if !needAdmin() {
			return exitNotAdmin
		}
		if svcs.Running() {
			fmt.Fprintln(stderr, "Use the parent page while the Guard service is running.")
			return exitError
		}
		a, err := agent.Load(sys, data, paths, nil)
		if err != nil {
			return codeFor(err, stderr)
		}
		r := a.Apply(true)
		fmt.Fprintf(stdout, "%d written, %d unchanged, %d removed, %d waiting for a sign-in, %d errors\n", r.Written, r.Unchanged, r.Removed, r.Pending, len(r.Errors))
		if len(r.Errors) > 0 {
			return exitError
		}
		return exitOK
	case "status":
		if !needAdmin() {
			return exitNotAdmin
		}
		if svcs.Running() {
			fmt.Fprintln(stderr, "Use the parent page while the Guard service is running.")
			return exitError
		}
		b, _ := json.MarshalIndent(agent.GetStatus(sys, svcs, data, paths, nil), "", "  ")
		fmt.Fprintln(stdout, string(b))
		return exitOK
	case "list-accounts":
		list, err := sys.LocalAccounts()
		if err != nil {
			return codeFor(err, stderr)
		}
		if *ini != "" {
			// On an update the installer ticks the accounts already protected.
			protected, mode := map[string]bool{}, ""
			if cfg, _, err := core.LoadKept[core.Config](paths.Config); err == nil {
				mode = cfg.Mode
				for _, a := range cfg.Accounts {
					protected[strings.ToUpper(a.SID)] = true
				}
			}
			if err := writeAccountsINI(*ini, list, protected, mode); err != nil {
				return codeFor(err, stderr)
			}
			return exitOK
		}
		for _, a := range list {
			kind := "standard"
			if a.Admin {
				kind = "administrator"
			}
			fmt.Fprintf(stdout, "%s\t%s\t%s\n", a.SID, kind, a.Name)
		}
		return exitOK
	}
	fmt.Fprint(stderr, usage)
	return exitUsage
}

// defaultXPIURL is where Firefox installs the signed add-on from: the file next to the
// program (Windows installer, Linux packages and .tar.gz), else the platform's default path.
func defaultXPIURL(exe string) string {
	if exe != "" {
		if x := filepath.Join(filepath.Dir(exe), "raisesteady-guard.xpi"); fileExists(x) {
			return fileURL(x)
		}
	}
	if defaultXPIPath != "" {
		return fileURL(defaultXPIPath)
	}
	return ""
}

func fileExists(p string) bool {
	st, err := os.Stat(p)
	return err == nil && !st.IsDir()
}

// fileURL turns C:\Program Files\RaiseSteadyGuard\raisesteady-guard.xpi
// (or /usr/lib/raisesteady-guard/raisesteady-guard.xpi) into a file:/// URL.
func fileURL(p string) string {
	p = strings.ReplaceAll(p, `\`, "/")
	if !strings.HasPrefix(p, "/") {
		p = "/" + p
	}
	u := url.URL{Scheme: "file", Path: p}
	return u.String()
}

// writeAccountsINI writes the accounts as a UTF-16 INI file for NSIS:
// [accounts] count=N installed=0|1 mode=users|all, then [a1] sid= name=
// admin=0|1 protected=0|1 (protected: in the current installation).
func writeAccountsINI(path string, list []accountLine, protected map[string]bool, mode string) error {
	var b strings.Builder
	installed := 0
	if mode != "" {
		installed = 1
	}
	fmt.Fprintf(&b, "[accounts]\r\ncount=%d\r\ninstalled=%d\r\nmode=%s\r\n", len(list), installed, mode)
	for i, a := range list {
		admin, prot := 0, 0
		if a.Admin {
			admin = 1
		}
		if protected[strings.ToUpper(a.SID)] {
			prot = 1
		}
		name := strings.NewReplacer("\r", " ", "\n", " ", "[", "(", "]", ")").Replace(a.Name)
		fmt.Fprintf(&b, "[a%d]\r\nsid=%s\r\nname=%s\r\nadmin=%d\r\nprotected=%d\r\n", i+1, a.SID, name, admin, prot)
	}
	u := utf16.Encode([]rune(b.String()))
	var buf bytes.Buffer
	buf.Write([]byte{0xFF, 0xFE})
	_ = binary.Write(&buf, binary.LittleEndian, u)
	return os.WriteFile(path, buf.Bytes(), 0o600)
}

// serve is the service body: the loop and the localhost server.
func serve(ctx context.Context, logon <-chan string, sys agent.System, data *core.Data, paths agent.Paths, lg *logger) error {
	a, err := agent.Load(sys, data, paths, nil)
	if err != nil {
		lg.logf("cannot start: %v", err)
		return err
	}
	a.Log = lg.logf
	cfg := a.Config()
	ln, err := net.Listen("tcp", fmt.Sprintf("127.0.0.1:%d", cfg.Port))
	if err != nil {
		lg.logf("cannot listen on 127.0.0.1:%d: %v", cfg.Port, err)
		return err
	}
	// The self-updater (P2-260): checks the signed manifest on GitHub
	// every six hours; a "dev" build never updates.
	upd := update.New(paths.Dir, version, lg.logf)
	go upd.Run(ctx)
	hs := a.Server()
	hs.Update = upd.Status
	srv := hs.HTTPServer()
	go func() {
		if err := srv.Serve(ln); err != nil && !errors.Is(err, http.ErrServerClosed) {
			lg.logf("server: %v", err)
		}
	}()
	lg.logf("%s %s listening on 127.0.0.1:%d", core.AppName, version, cfg.Port)
	a.Run(ctx, logon)
	sctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	_ = srv.Shutdown(sctx)
	lg.logf("stopped")
	return nil
}

// confirmRunning waits up to wait for the service to run, then checks that it
// is still running after hold.
func confirmRunning(svcs interface{ Running() bool }, wait, hold time.Duration, sleep func(time.Duration)) bool {
	const step = 500 * time.Millisecond
	for waited := time.Duration(0); !svcs.Running(); waited += step {
		if waited >= wait {
			return false
		}
		sleep(step)
	}
	sleep(hold)
	return svcs.Running()
}
