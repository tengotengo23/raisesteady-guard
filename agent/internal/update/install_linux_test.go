//go:build linux

package update

import (
	"slices"
	"strings"
	"testing"
)

// The commands an update runs, without a person who could help. RPM keeps both
// versions in its list when a power cut breaks an update off, and then refuses
// the same package as already installed: every later try would fail.
func TestPackageCommand(t *testing.T) {
	first := func(paths ...string) string { return paths[0] }
	silent := func(string, ...string) string { return "" }
	for kind, want := range map[string][]string{
		"deb": {"--setenv=DEBIAN_FRONTEND=noninteractive", "/usr/bin/dpkg", "--force-confold", "-i", "/x/new"},
		"rpm": {"/usr/bin/rpm", "-U", "--replacepkgs", "/x/new"},
		"tar": {"/bin/sh", "/x/new"},
	} {
		got, err := packageCommand(kind, "/x/new", first, silent)
		if err != nil || !slices.Equal(got, want) {
			t.Errorf("%s: %q, %v; want %q", kind, got, err, want)
		}
	}
	none := func(...string) string { return "" }
	for _, kind := range []string{"deb", "rpm", "zip", ""} {
		if got, err := packageCommand(kind, "/x/new", none, silent); err == nil {
			t.Errorf("%q without its tool gave %q", kind, got)
		}
	}
}

// Since Fedora 45 rpm itself refuses a package that no key of the system signed,
// so an update by rpm would never arrive. dnf takes the file as it takes one from
// a person who follows the README, and no signature rule is changed for it.
func TestPackageCommandWhereRpmWantsSignatures(t *testing.T) {
	const listed = "raisesteady-guard"
	rpm := []string{"/usr/bin/rpm", "-U", "--replacepkgs", "/x/new"}
	dnf := func(do string) []string { return []string{"/usr/bin/dnf", "-y", "--disablerepo=*", do, "/x/new"} }
	for name, c := range map[string]struct {
		level, inFile, inList string
		noDnf                 bool
		want                  []string
	}{
		"Fedora 45":                     {"all", "0.9.1-1", "0.9.0-1", false, dnf("install")},
		"signature only":                {"signature", "0.9.1-1", "0.9.0-1", false, dnf("install")},
		"cut short, both listed":        {"all", "0.9.1-1", "0.9.0-1 0.9.1-1", false, dnf("reinstall")},
		"cut short, the new one listed": {"all", "0.9.1-1", "0.9.1-1", false, dnf("reinstall")},
		"a longer version is another":   {"all", "0.9.1-1", "0.9.1-10", false, dnf("install")},
		"the list cannot be read":       {"all", "0.9.1-1", "", false, dnf("install")},
		"the file cannot be read":       {"all", "", "0.9.0-1", false, dnf("install")},
		"without dnf":                   {"all", "0.9.1-1", "0.9.0-1", true, rpm},
		"Fedora 43":                     {"digest", "0.9.1-1", "0.9.0-1", false, rpm},
		"an rpm that does not say":      {"", "0.9.1-1", "0.9.0-1", false, rpm},
	} {
		find := func(paths ...string) string {
			if c.noDnf && strings.HasSuffix(paths[0], "/dnf") {
				return ""
			}
			return paths[0]
		}
		ask := func(tool string, args ...string) string {
			if tool != "/usr/bin/rpm" {
				t.Errorf("%s: asked %s", name, tool)
			}
			switch {
			case slices.Contains(args, "--eval"):
				return c.level
			case slices.Contains(args, "-qp") && args[len(args)-1] == "/x/new":
				return c.inFile
			case slices.Contains(args, "-q") && args[len(args)-1] == listed:
				return c.inList
			}
			t.Errorf("%s: asked for %q", name, args)
			return ""
		}
		if got, err := packageCommand("rpm", "/x/new", find, ask); err != nil || !slices.Equal(got, c.want) {
			t.Errorf("%s: %q, %v; want %q", name, got, err, c.want)
		}
	}
}

// What dpkg-query and rpm answer, and when an installation has to run again.
func TestListedWhole(t *testing.T) {
	for out, want := range map[string]bool{
		"ok installed 0.9.0-1\n":                   true,
		"ok installed 0.9.0\n":                     true,
		"ok installed 0.9.0~rc1-1\n":               true,
		"reinstreq half-installed 0.7.3-1\n":       false, // apt refuses everything
		"reinstreq half-installed 0.9.0-1\n":       false,
		"ok unpacked 0.9.0-1\n":                    false,
		"ok half-configured 0.9.0-1\n":             false,
		"ok installed 0.7.3-1\n":                   false, // the files are new, the entry is not
		"ok installed 0.7.3\nok installed 0.9.0\n": false,
		"ok installed 0.9.0\nok installed 0.9.0\n": false,
		"": false,
	} {
		if got := listedWhole(out, "0.9.0"); got != want {
			t.Errorf("%q: %v", out, got)
		}
	}
	if !listedWhole("ok installed 0.9.0-1\n", "0.9.0+abc1234") {
		t.Error("a build with its commit is the same version")
	}
	if !platformListed("tar", "0.9.0") || !platformListed("", "0.9.0") {
		t.Error("an archive has no package list")
	}
}
