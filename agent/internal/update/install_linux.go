//go:build linux

package update

import (
	"context"
	"errors"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"slices"
	"strings"
	"time"
)

// platformTarget finds how Guard was installed: the tar install lives in
// /opt/raisesteady-guard; otherwise dpkg or rpm owns the package.
func platformTarget() (key, kind string, err error) {
	if runtime.GOARCH != "amd64" && runtime.GOARCH != "arm64" {
		return "", "", fmt.Errorf("no updates for %s", runtime.GOARCH)
	}
	exe, err := os.Executable()
	if err != nil {
		return "", "", err
	}
	if r, err := filepath.EvalSymlinks(exe); err == nil {
		exe = r
	}
	switch {
	case strings.HasPrefix(exe, "/opt/raisesteady-guard/"):
		kind = "tar"
	case exists("/var/lib/dpkg/info/raisesteady-guard.list"):
		kind = "deb"
	case rpmOwns():
		kind = "rpm"
	default:
		return "", "", errors.New("cannot tell how Guard was installed")
	}
	return "linux-" + runtime.GOARCH + "-" + kind, kind, nil
}

func exists(p string) bool { _, err := os.Stat(p); return err == nil }

func rpmOwns() bool {
	rpm := firstExisting("/usr/bin/rpm", "/bin/rpm")
	if rpm == "" {
		return false
	}
	ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
	defer cancel()
	return exec.CommandContext(ctx, rpm, "-q", "--quiet", "raisesteady-guard").Run() == nil
}

// platformListed reports whether the package list has Guard once, whole and in
// this version. After a power cut in an update a DEB can be half installed, and
// RPM can list both versions. When the list cannot be read, nothing is wrong
// that a second installation could mend.
func platformListed(kind, version string) bool {
	var ask []string
	switch kind {
	case "deb":
		ask = []string{firstExisting("/usr/bin/dpkg-query", "/bin/dpkg-query"), "-W", "-f=${db:Status-Eflag} ${db:Status-Status} ${Version}\n"}
	case "rpm":
		ask = []string{firstExisting("/usr/bin/rpm", "/bin/rpm"), "-q", "--qf", "ok installed %{VERSION}\n"}
	}
	if ask == nil || ask[0] == "" {
		return true
	}
	ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
	defer cancel()
	out, err := exec.CommandContext(ctx, ask[0], append(ask[1:], "raisesteady-guard")...).Output()
	return err != nil || listedWhole(string(out), version)
}

// listedWhole reads "ok installed 0.9.0-1", one line for each entry.
func listedWhole(out, version string) bool {
	numbers := func(v string) string { // "0.9.0" of 0.9.0-1, 0.9.0~rc1-1 and 0.9.0+abc1234
		if i := strings.IndexAny(v, "-~+"); i >= 0 {
			return v[:i]
		}
		return v
	}
	f := strings.Fields(out)
	return len(f) == 3 && f[0] == "ok" && f[1] == "installed" && numbers(f[2]) == numbers(version)
}

func firstExisting(paths ...string) string {
	for _, p := range paths {
		if exists(p) {
			return p
		}
	}
	return ""
}

// platformInstall runs the package manager in its own transient systemd unit,
// so it is not stopped with this service when the package restarts it.
func platformInstall(ctx context.Context, kind, file string) error {
	run := firstExisting("/usr/bin/systemd-run", "/bin/systemd-run")
	if run == "" {
		return errors.New("systemd-run not found")
	}
	args := []string{"--unit=raisesteady-guard-update-" + fmt.Sprint(time.Now().Unix()), "--collect", "--quiet",
		"--property=KillMode=process"}
	command, err := packageCommand(kind, file, firstExisting, answer)
	if err != nil {
		return err
	}
	args = append(args, command...)
	ctx, cancel := context.WithTimeout(ctx, smallTimeout)
	defer cancel()
	if out, err := exec.CommandContext(ctx, run, args...).CombinedOutput(); err != nil {
		return fmt.Errorf("%v: %s", err, strings.TrimSpace(string(out)))
	}
	return nil
}

// answer is what a tool prints, without the line end; "" when it fails.
func answer(tool string, args ...string) string {
	ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
	defer cancel()
	out, err := exec.CommandContext(ctx, tool, args...).Output()
	if err != nil {
		return ""
	}
	return strings.TrimSpace(string(out))
}

// packageCommand is what the unit runs, by the way Guard was installed.
func packageCommand(kind, file string, find func(paths ...string) string, ask func(tool string, args ...string) string) ([]string, error) {
	switch kind {
	case "deb":
		dpkg := find("/usr/bin/dpkg", "/bin/dpkg")
		if dpkg == "" {
			return nil, errors.New("dpkg not found")
		}
		return []string{"--setenv=DEBIAN_FRONTEND=noninteractive", dpkg, "--force-confold", "-i", file}, nil
	case "rpm":
		rpm := find("/usr/bin/rpm", "/bin/rpm")
		if rpm == "" {
			return nil, errors.New("rpm not found")
		}
		// Since Fedora 45 rpm itself refuses every package that no key of the
		// system signed. dnf goes by its own rule for a file it is handed, as it
		// does for a person who follows the README. No signature rule is changed,
		// and where an administrator wants signatures there too, dnf refuses.
		if level := ask(rpm, "--eval", "%{_pkgverify_level}"); level == "all" || level == "signature" {
			if dnf := find("/usr/bin/dnf", "/bin/dnf"); dnf != "" {
				const version = "%{VERSION}-%{RELEASE} "
				do, inFile := "install", ask(rpm, "-qp", "--qf", version, file)
				if inFile != "" && slices.Contains(strings.Fields(ask(rpm, "-q", "--qf", version, "raisesteady-guard")), inFile) {
					do = "reinstall" // a power cut left it in the list, see below
				}
				return []string{dnf, "-y", "--disablerepo=*", do, file}, nil
			}
		}
		// A power cut in an update can leave both versions in RPM's list. RPM
		// then calls the new one installed already and would refuse it for ever.
		return []string{rpm, "-U", "--replacepkgs", file}, nil
	case "tar":
		return []string{"/bin/sh", file}, nil
	}
	return nil, fmt.Errorf("unknown install kind %q", kind)
}
