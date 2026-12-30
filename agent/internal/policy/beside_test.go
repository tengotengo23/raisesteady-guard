//go:build !windows

package policy

import (
	"encoding/json"
	"errors"
	"maps"
	"os"
	"path/filepath"
	"reflect"
	"slices"
	"strings"
	"testing"
)

const (
	chromeDir   = "etc/opt/chrome/policies/managed"
	guardAddOn  = "abcdefghijklmnopabcdefghijklmnop;https://example.com/guard.xml"
	officeAddOn = "ponmlkjihgfedcbaponmlkjihgfedcba;https://example.org/office.xml"
	ffInstall   = "usr/lib/firefox/distribution/policies.json"
)

func chromeEntries() []Entry {
	k := `Software\Policies\Google\Chrome`
	id, _, _ := strings.Cut(guardAddOn, ";")
	return []Entry{
		{Root: "HKLM", Key: k + `\ExtensionInstallForcelist`, Val: Str(guardAddOn), List: true},
		{Root: "HKLM", Key: k + `\ExtensionInstallBlocklist`, Val: Str("*"), List: true},
		{Root: "HKLM", Key: k + `\ExtensionInstallAllowlist`, Val: Str(id), List: true},
		{Root: "HKLM", Key: k, Name: "SafeBrowsingProtectionLevel", Val: DW(2)},
	}
}

func putFile(t *testing.T, root, rel, content string, mode os.FileMode) string {
	t.Helper()
	p := filepath.Join(root, rel)
	if err := os.MkdirAll(filepath.Dir(p), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(p, []byte(content), mode); err != nil {
		t.Fatal(err)
	}
	if err := os.Chmod(p, mode); err != nil {
		t.Fatal(err)
	}
	return p
}

// chromiumReads is what Chromium takes from a managed folder. Every file
// counts; of two files that set the same policy the last one by name wins,
// and a list is one policy (config_dir_policy_loader.cc).
func chromiumReads(t *testing.T, root string) map[string]any {
	t.Helper()
	out := map[string]any{}
	list, _ := os.ReadDir(filepath.Join(root, chromeDir)) // sorted by name
	for _, e := range list {
		b, err := os.ReadFile(filepath.Join(root, chromeDir, e.Name()))
		if err != nil {
			t.Fatal(err)
		}
		var doc map[string]any
		if err := json.Unmarshal(plainJSON(b), &doc); err != nil {
			t.Fatalf("%s: %v", e.Name(), err)
		}
		maps.Copy(out, doc)
	}
	return out
}

func guardFiles(t *testing.T, root string) (out []string) {
	t.Helper()
	list, _ := os.ReadDir(filepath.Join(root, chromeDir))
	for _, e := range list {
		if strings.HasSuffix(e.Name(), OurFile) {
			out = append(out, e.Name())
		}
	}
	return out
}

func has(list any, item string) bool {
	l, _ := list.([]any)
	return slices.Contains(l, any(item))
}

// Another program's file can stand beside Guard's, before or after it in the
// order of the names. Both add-ons must be installed, Guard's other policies
// must hold, and the other file is never touched.
func TestAnotherPolicyFileInAChromiumFolder(t *testing.T) {
	t.Parallel()
	const office = "{\n // office settings\n \"ExtensionInstallForcelist\": [\"" + officeAddOn + "\",],\n" +
		` "ExtensionInstallAllowlist": ["ponmlkjihgfedcbaponmlkjihgfedcba"], /* and */ "SafeBrowsingProtectionLevel": 1,` +
		"\n \"AuthServerAllowlist\": \"*.example.org // , ]\",\n}\n"
	for _, name := range []string{"00-office.json", "test_policy.json", "zz_office.json", "office"} {
		t.Run(name, func(t *testing.T) {
			t.Parallel()
			r, root := newFiles(t)
			theirs := putFile(t, root, filepath.Join(chromeDir, name), office, 0o644)
			before := chromiumReads(t, root)
			var st State
			applyFlush(t, r, &st, chromeEntries())
			check := func(when string) {
				t.Helper()
				got := chromiumReads(t, root)
				force := got["ExtensionInstallForcelist"]
				if !has(force, guardAddOn) || !has(force, officeAddOn) {
					t.Errorf("%s: add-ons to install: %v", when, force)
				}
				if a := got["ExtensionInstallAllowlist"]; !has(a, "abcdefghijklmnopabcdefghijklmnop") || !has(a, "ponmlkjihgfedcbaponmlkjihgfedcba") {
					t.Errorf("%s: allowed add-ons: %v", when, a)
				}
				if got["SafeBrowsingProtectionLevel"] != 2.0 || !has(got["ExtensionInstallBlocklist"], "*") {
					t.Errorf("%s: Guard's policies do not hold: %v", when, got)
				}
				if got["AuthServerAllowlist"] != before["AuthServerAllowlist"] {
					t.Errorf("%s: the other program's own policy: %v", when, got["AuthServerAllowlist"])
				}
				if f := guardFiles(t, root); len(f) != 1 {
					t.Errorf("%s: Guard's files: %v", when, f)
				}
			}
			check("on")
			r = reopen(t, r)
			writes := r.Written()
			applyFlush(t, r, &st, chromeEntries())
			check("after a restart")
			if !maps.Equal(writes, r.Written()) {
				t.Errorf("written again without a change: %v, then %v", writes, r.Written())
			}

			// The other program goes, and comes back.
			if err := os.Remove(theirs); err != nil {
				t.Fatal(err)
			}
			applyFlush(t, r, &st, chromeEntries())
			if f, got := guardFiles(t, root), chromiumReads(t, root); !slices.Equal(f, []string{OurFile}) || has(got["ExtensionInstallForcelist"], officeAddOn) {
				t.Errorf("without the other file: %v, %v", f, got["ExtensionInstallForcelist"])
			}
			putFile(t, root, filepath.Join(chromeDir, name), office, 0o644)
			applyFlush(t, r, &st, chromeEntries())
			check("again")

			applyFlush(t, r, &st, nil)
			if f := guardFiles(t, root); len(f) != 0 || !reflect.DeepEqual(chromiumReads(t, root), before) {
				t.Errorf("after the removal: %v, %v", f, chromiumReads(t, root))
			}
			if b, _ := os.ReadFile(theirs); string(b) != office {
				t.Errorf("the other program's file changed: %s", b)
			}
		})
	}
}

// Guard's file moves behind another one. When the new file cannot be written,
// the old one must stay: some protection is better than none.
func TestTheOldPolicyFileStaysUntilTheNewOneIsThere(t *testing.T) {
	t.Parallel()
	r, root := newFiles(t)
	var st State
	applyFlush(t, r, &st, chromeEntries())
	putFile(t, root, filepath.Join(chromeDir, "test_policy.json"), `{"SafeBrowsingProtectionLevel":0}`, 0o644)
	rename := r.rename
	r.rename = func(a, b string) error {
		if filepath.Base(b) == lastFile {
			return errors.New("no space left")
		}
		return rename(a, b)
	}
	Apply(r, &st, chromeEntries())
	if err := r.Flush(); err == nil {
		t.Error("the failed write was not reported")
	}
	if f := guardFiles(t, root); !slices.Equal(f, []string{OurFile}) {
		t.Errorf("Guard's files: %v", f)
	}
	r.rename = rename
	applyFlush(t, r, &st, chromeEntries())
	if got := chromiumReads(t, root); len(guardFiles(t, root)) != 1 || got["SafeBrowsingProtectionLevel"] != 2.0 {
		t.Errorf("later: %v, %v", guardFiles(t, root), got)
	}
}

// What an ordinary account can write is no administrator's decision, and a
// file closed to the browser says nothing.
func TestAddOnsFromFilesOthersCanWriteAreNotTakenOver(t *testing.T) {
	t.Parallel()
	for name, mode := range map[string]os.FileMode{"written by anyone": 0o666, "closed": 0o600} {
		t.Run(name, func(t *testing.T) {
			t.Parallel()
			r, root := newFiles(t)
			putFile(t, root, filepath.Join(chromeDir, "00-x.json"), `{"ExtensionInstallForcelist":["`+officeAddOn+`"]}`, mode)
			var st State
			applyFlush(t, r, &st, chromeEntries())
			if got := chromiumReads(t, root)["ExtensionInstallForcelist"]; has(got, officeAddOn) || !has(got, guardAddOn) {
				t.Errorf("add-ons to install: %v", got)
			}
		})
	}
}

// firefoxReads is what Firefox takes: the file in /etc when there is one, else
// the one in its install folder (EnterprisePoliciesParent.sys.mjs).
func firefoxReads(t *testing.T, root string) map[string]any {
	t.Helper()
	b, err := os.ReadFile(filepath.Join(root, FirefoxMainFile))
	if errors.Is(err, os.ErrNotExist) {
		b, err = os.ReadFile(filepath.Join(root, ffInstall))
	}
	if errors.Is(err, os.ErrNotExist) {
		return map[string]any{}
	}
	var doc struct{ Policies map[string]any }
	if err != nil || json.Unmarshal(b, &doc) != nil {
		t.Fatalf("%v: %s", err, b)
	}
	return doc.Policies
}

// An administrator's policies.json in Firefox's install folder counts only
// while there is no file in /etc. Guard makes that file, so it has to carry
// the same settings, and they must be as before when Guard goes.
func TestFirefoxInstallFolderPoliciesStayInForce(t *testing.T) {
	t.Parallel()
	const office = `{"policies":{"DisablePocket":true,"BlockAboutConfig":false,"DNSOverHTTPS":{"Enabled":false,"Locked":true},"WebsiteFilter":{"Block":["*://*.example.net/*"]}}}`
	const later = `{"policies":{"DisablePocket":false,"Homepage":{"URL":"https://example.org/"}}}`
	r, root := newFiles(t)
	inst := putFile(t, root, ffInstall, office, 0o644)
	before := firefoxReads(t, root)
	etc := filepath.Join(root, FirefoxMainFile)
	gone := func(when string, r *FileRegistry, st State) {
		t.Helper()
		applyFlush(t, r, &st, nil)
		if _, err := os.Lstat(etc); !errors.Is(err, os.ErrNotExist) {
			b, _ := os.ReadFile(etc)
			t.Errorf("%s: a file is left in /etc: %s", when, b)
		}
	}
	var st State

	applyFlush(t, r, &st, ffEntries(false))
	got := firefoxReads(t, root)
	if got["DisablePocket"] != true || !reflect.DeepEqual(got["WebsiteFilter"], before["WebsiteFilter"]) || !reflect.DeepEqual(got["DNSOverHTTPS"], before["DNSOverHTTPS"]) {
		t.Errorf("the administrator's policies do not hold: %v", got)
	}
	if got["BlockAboutConfig"] != true || got["DisablePrivateBrowsing"] != true {
		t.Errorf("Guard's policies do not hold: %v", got)
	}
	applyFlush(t, r, &st, ffEntries(true))
	if got := firefoxReads(t, root); !reflect.DeepEqual(got["DNSOverHTTPS"], guardDNS()) || got["DisablePocket"] != true {
		t.Errorf("with the filter on: %v", got)
	}
	gone("removal", r, st)
	if !reflect.DeepEqual(firefoxReads(t, root), before) {
		t.Errorf("after the removal: %v", firefoxReads(t, root))
	}

	// The install folder's file changes while Guard is on.
	st = State{}
	applyFlush(t, r, &st, ffEntries(true))
	putFile(t, root, ffInstall, later, 0o644)
	r = reopen(t, r)
	applyFlush(t, r, &st, ffEntries(true))
	if got := firefoxReads(t, root); got["Homepage"] == nil || got["WebsiteFilter"] != nil || got["DisablePocket"] != false {
		t.Errorf("after a change in the install folder: %v", got)
	}
	gone("removal after the change", r, st)

	// Guard's record is lost. What it cannot tell from somebody else's stays,
	// and so does what the file hides; one command brings the rest back.
	d := testData(t)
	cfg := allCfg(d, "9-12", false)
	applyFlush(t, r, &State{}, Build(linuxInputs(cfg, d), targetsFor(cfg)))
	if err := errors.Join(os.Remove(r.Image), os.Remove(r.Image+".copy")); err != nil {
		t.Fatal(err)
	}
	r = reopen(t, r)
	applyFlush(t, r, &State{}, nil)
	if got := firefoxReads(t, root); got["Homepage"] == nil || got["DisablePocket"] != false || got["BlockAboutConfig"] != nil || got["ExtensionSettings"] != nil {
		t.Errorf("removal without the record: %v", got)
	}
	if n := strings.Join(r.Notes(), "\n"); !strings.Contains(n, "sudo rm "+etc) {
		t.Errorf("no way out is named: %s", n)
	}
	if err := os.Remove(etc); err != nil {
		t.Fatal(err)
	}

	// Somebody adds a setting to Guard's file: from then on the file is
	// theirs too, and what it hides has to stay in it.
	r = reopen(t, r)
	st = State{}
	applyFlush(t, r, &st, ffEntries(true))
	var doc map[string]map[string]any
	if err := json.Unmarshal(must(os.ReadFile(etc)), &doc); err != nil {
		t.Fatal(err)
	}
	doc["policies"]["DisableFirefoxAccounts"] = true
	putFile(t, root, FirefoxMainFile, string(must(json.Marshal(doc))), 0o644)
	applyFlush(t, r, &st, nil)
	want := map[string]any{"DisableFirefoxAccounts": true, "DisablePocket": false, "Homepage": map[string]any{"URL": "https://example.org/"}}
	if got := firefoxReads(t, root); !reflect.DeepEqual(got, want) {
		t.Errorf("with an addition by somebody else: %v", got)
	}
	if b, _ := os.ReadFile(inst); string(b) != later {
		t.Errorf("the file in the install folder changed: %s", b)
	}
}

func must[T any](v T, err error) T {
	if err != nil {
		panic(err)
	}
	return v
}

// With a file in /etc Firefox never read the one in its install folder, so
// Guard does not bring that back to life. Nor does it take settings from a
// file that others can write.
func TestFirefoxInstallFolderPoliciesNobodyRead(t *testing.T) {
	t.Parallel()
	for name, set := range map[string]func(t *testing.T, root string){
		"a file in /etc": func(t *testing.T, root string) {
			putFile(t, root, ffInstall, `{"policies":{"DisablePocket":true}}`, 0o644)
			putFile(t, root, FirefoxMainFile, `{"policies":{"Homepage":{"URL":"https://example.org/"}}}`, 0o644)
		},
		"written by anyone": func(t *testing.T, root string) {
			putFile(t, root, ffInstall, `{"policies":{"DisablePocket":true}}`, 0o666)
		},
		"a folder open to anyone": func(t *testing.T, root string) {
			p := putFile(t, root, ffInstall, `{"policies":{"DisablePocket":true}}`, 0o644)
			if err := os.Chmod(filepath.Dir(p), 0o777); err != nil {
				t.Fatal(err)
			}
		},
		"a mistake in it": func(t *testing.T, root string) {
			putFile(t, root, ffInstall, `{"policies":{"DisablePocket":true}`, 0o644)
		},
	} {
		t.Run(name, func(t *testing.T) {
			t.Parallel()
			r, root := newFiles(t)
			set(t, root)
			var st State
			applyFlush(t, r, &st, ffEntries(true))
			if got := firefoxReads(t, root); got["DisablePocket"] != nil || got["BlockAboutConfig"] != true {
				t.Errorf("Firefox reads %v", got)
			}
		})
	}
}

func TestPlainJSON(t *testing.T) {
	for in, want := range map[string]string{
		`{"a":"// no comment, ]","b":[1,2,],}`:   `{"a":"// no comment, ]","b":[1,2]}`,
		"// first\n{/* x, */\"a\":1,// end\n}\n": `{"a":1}`,
		`{"a":"\"/*","b":2}`:                     `{"a":"\"/*","b":2}`,
		"\ufeff{\"a\":[ {} , ] }":                `{"a":[{}]}`,
	} {
		if got := plainJSON([]byte(in)); !sameJSON(got, []byte(want)) {
			t.Errorf("%q became %q", in, got)
		}
	}
	for _, bad := range []string{`{"a":1`, `{"a":"x`, `{"a":"x\`, `/* {"a":1}`, `[,]`, `{,"a":1}`, "/", ""} {
		if json.Valid(plainJSON([]byte(bad))) {
			t.Errorf("%q became valid", bad)
		}
	}
}
