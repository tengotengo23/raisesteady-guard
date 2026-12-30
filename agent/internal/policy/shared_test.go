//go:build !windows

package policy

import (
	"bytes"
	"fmt"
	"os"
	"path/filepath"
	"reflect"
	"strings"
	"testing"
)

// The tests below follow one Firefox policies.json through the things that
// happen to it on a family computer: another program's settings in it, a
// power cut, a refused write, a lost record, removal. Every value is made up.

const ffKey = `Software\Policies\Mozilla\Firefox`

// ffEntries is a small Guard set: two switches, and the family filter's DNS
// lock when dns is true.
func ffEntries(dns bool) []Entry {
	e := []Entry{
		{Root: "HKLM", Key: ffKey, Name: "DisablePrivateBrowsing", Val: Bool(true)},
		{Root: "HKLM", Key: ffKey, Name: "BlockAboutConfig", Val: Bool(true)},
	}
	if dns {
		k := ffKey + `\DNSOverHTTPS`
		e = append(e,
			Entry{Root: "HKLM", Key: k, Name: "Enabled", Val: Bool(true)},
			Entry{Root: "HKLM", Key: k, Name: "ProviderURL", Val: Str(guardDoH)},
			Entry{Root: "HKLM", Key: k, Name: "Locked", Val: Bool(true)},
			Entry{Root: "HKLM", Key: k, Name: "Fallback", Val: Bool(false)})
	}
	return e
}

const guardDoH = "https://family.adguard-dns.com/dns-query"

func guardDNS() map[string]any {
	return map[string]any{"Enabled": true, "ProviderURL": guardDoH, "Locked": true, "Fallback": false}
}

func putShared(t *testing.T, root, content string, mode os.FileMode) string {
	t.Helper()
	p := filepath.Join(root, FirefoxMainFile)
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

// reopen opens the record from disk the way the service does after a restart.
func reopen(t *testing.T, r *FileRegistry) *FileRegistry {
	t.Helper()
	n, err := OpenFileRegistry(r.Root, r.Image)
	if err != nil {
		// linuxsys.Reg does the same with a record it cannot read.
		_ = os.Rename(r.Image, r.Image+".damaged")
		n, err = OpenFileRegistry(r.Root, r.Image)
	}
	if err != nil {
		t.Fatal(err)
	}
	return n
}

type powerCut struct{}

// cutPower makes the n-th step that changes the disk (a policy file or the
// record) the last one this process does: done says whether that step still
// reached the disk.
func cutPower(r *FileRegistry, n int, done bool) {
	count := 0
	step := func(op func() error) error {
		count++
		if count != n {
			return op()
		}
		if done {
			_ = op()
		}
		panic(powerCut{})
	}
	r.rename = func(a, b string) error { return step(func() error { return os.Rename(a, b) }) }
	r.remove = func(p string) error { return step(func() error { return os.Remove(p) }) }
	store := r.store
	r.store = func(p string, b []byte) error { return step(func() error { return store(p, b) }) }
}

// flushUntilCut runs one apply and reports whether the power was cut in it.
func flushUntilCut(t *testing.T, r *FileRegistry, st *State, desired []Entry) (cut bool) {
	t.Helper()
	defer func() {
		if x := recover(); x != nil {
			if _, ok := x.(powerCut); !ok {
				panic(x)
			}
			cut = true
		}
	}()
	Apply(r, st, desired)
	if err := r.Flush(); err != nil {
		t.Fatalf("flush: %v", err)
	}
	return false
}

// A power cut at any step of turning the filter on, turning it off or
// removing Guard must not make Guard forget which settings are its own.
func TestPowerCutNeverLeavesTheDNSLock(t *testing.T) {
	t.Parallel()
	const other = `{"policies":{"DisablePocket":true}}`
	for _, tc := range []struct {
		name          string
		file          string // "" = there was no file before Guard
		before, after []Entry
	}{
		{"first install, no file", "", nil, ffEntries(true)},
		{"first install, another program's file", other, nil, ffEntries(true)},
		{"filter on", other, ffEntries(false), ffEntries(true)},
		{"filter off", other, ffEntries(true), ffEntries(false)},
		{"removal", other, ffEntries(true), nil},
		{"removal, own file", "", ffEntries(true), nil},
	} {
		for _, done := range []bool{false, true} {
			t.Run(fmt.Sprintf("%s, step done %v", tc.name, done), func(t *testing.T) {
				t.Parallel() // each case has its own folder; most of the time goes into the disk
				for n := 1; ; n++ {
					if n > 40 {
						t.Fatal("the power cut never stopped the work")
					}
					r, root := newFiles(t)
					path := filepath.Join(root, FirefoxMainFile)
					if tc.file != "" {
						putShared(t, root, tc.file, 0o644)
					}
					var st State
					applyFlush(t, r, &st, tc.before)
					saved := st // state.json still holds the state before this apply
					saved.Records = append([]Record(nil), st.Records...)
					saved.CreatedKeys = append([]KeyRef(nil), st.CreatedKeys...)
					cutPower(r, n, done)
					if !flushUntilCut(t, r, &st, tc.after) {
						if n < 3 {
							t.Errorf("only %d steps were cut", n-1)
						}
						break
					}

					// The computer starts again, and the service with it.
					r, st = reopen(t, r), saved
					applyFlush(t, r, &st, tc.after)
					if tc.after != nil {
						// The parent turns the filter off, then removes Guard.
						applyFlush(t, r, &st, ffEntries(false))
						if p, _ := readJSON(t, path)["policies"].(map[string]any); p["DNSOverHTTPS"] != nil {
							t.Errorf("cut at step %d: the DNS lock stayed after the filter was turned off: %v", n, p["DNSOverHTTPS"])
						}
						applyFlush(t, r, &st, nil)
					}
					got, err := os.ReadFile(path)
					if tc.file == "" {
						if !os.IsNotExist(err) {
							t.Errorf("cut at step %d: a Firefox file was left after removal: %s", n, got)
						}
					} else if string(got) != tc.file {
						t.Errorf("cut at step %d: after removal the file is %s, want %s", n, got, tc.file)
					}
				}
			})
		}
	}
}

// Guard's record cannot be read any more (a power cut in an old version, a
// disk fault). Guard still knows what it wrote and takes all of it out again.
func TestDamagedRecordNeverKeepsGuardsPolicies(t *testing.T) {
	t.Parallel()
	for name, damage := range map[string]string{"empty": "", "cut short": `{"keys":{"HKLM\\Soft`, "not an object": "[]"} {
		t.Run(name, func(t *testing.T) {
			r, root := newFiles(t)
			path := putShared(t, root, `{"policies":{"DisablePocket":true}}`, 0o644)
			var st State
			applyFlush(t, r, &st, ffEntries(true))
			if err := os.WriteFile(r.Image, []byte(damage), 0o600); err != nil {
				t.Fatal(err)
			}
			r = reopen(t, r)
			applyFlush(t, r, &st, ffEntries(true))
			applyFlush(t, r, &st, nil)
			if got := readJSON(t, path); !reflect.DeepEqual(got, map[string]any{"policies": map[string]any{"DisablePocket": true}}) {
				t.Errorf("Guard's policies were put back as someone else's: %v", got)
			}
		})
	}
}

// Files Firefox itself ignores: Guard's own must still work, nothing may
// crash, and removal leaves the file exactly as it was.
func TestOddFirefoxFilesComeBackExactly(t *testing.T) {
	t.Parallel()
	for _, content := range []string{
		"", "null", "[]", `"text"`, "7", "{not json", `{"policies":null}`, `{"policies":[1,2]}`, `{"policies":"off"}`,
		"\ufeff{\"policies\":{\"DisablePocket\":true}}", `{"policies":{"DisablePocket":true}} trailing`,
	} {
		t.Run(content, func(t *testing.T) {
			r, root := newFiles(t)
			path := putShared(t, root, content, 0o644)
			before := listFiles(t, filepath.Join(root, "etc"))
			var st State
			applyFlush(t, r, &st, ffEntries(true))
			if p, _ := readJSON(t, path)["policies"].(map[string]any); p["DisablePrivateBrowsing"] != true {
				t.Fatalf("Guard's policies are missing: %v", p)
			}
			r = reopen(t, r)
			applyFlush(t, r, &st, ffEntries(false))
			applyFlush(t, r, &st, nil)
			if got, err := os.ReadFile(path); err != nil || string(got) != content {
				t.Errorf("after removal: %q, %v; want %q", got, err, content)
			}
			if after := listFiles(t, filepath.Join(root, "etc")); !reflect.DeepEqual(after, before) {
				t.Errorf("files after removal: %v, want %v", after, before)
			}
		})
	}
}

// The person or program that had the file first gets it back to the last
// byte: the layout, a number JSON tools round, the file mode, a link.
func TestOriginalFirefoxFileComesBackExactly(t *testing.T) {
	t.Parallel()
	const content = "{\n\t\"policies\" : { \"Zeta\":12345678901234567890, \"DisablePocket\": true,\r\n \"DNSOverHTTPS\":{\"Enabled\":false} },\n \"note\":\"kept & <safe>\"}\n\n"
	t.Run("file", func(t *testing.T) {
		r, root := newFiles(t)
		path := putShared(t, root, content, 0o644)
		var st State
		applyFlush(t, r, &st, ffEntries(true))
		if b, _ := os.ReadFile(path); !bytes.Contains(b, []byte("12345678901234567890")) {
			t.Errorf("another program's number was rounded: %s", b)
		}
		r = reopen(t, r)
		applyFlush(t, r, &st, ffEntries(false))
		applyFlush(t, r, &st, ffEntries(true))
		applyFlush(t, r, &st, nil)
		if got, _ := os.ReadFile(path); string(got) != content {
			t.Errorf("after removal: %q", got)
		}
	})
	t.Run("file closed to other accounts", func(t *testing.T) {
		r, root := newFiles(t)
		path := putShared(t, root, content, 0o640)
		var st State
		applyFlush(t, r, &st, ffEntries(true))
		b, _ := os.ReadFile(path)
		if fi, err := os.Stat(path); err != nil || fi.Mode().Perm() != 0o644 || !bytes.Contains(b, []byte("BlockAboutConfig")) {
			t.Errorf("the child's Firefox cannot read Guard's policies: %v, %v", fi, err)
		}
		if !bytes.Contains(b, []byte("DisablePocket")) {
			t.Errorf("another program's setting stopped working: %s", b)
		}
		if n := strings.Join(r.Notes(), "\n"); !strings.Contains(n, "was closed to other accounts") {
			t.Errorf("nothing tells an administrator that the file can be read by every account now: %q", n)
		}
		r = reopen(t, r)
		applyFlush(t, r, &st, ffEntries(false))
		if n := r.Notes(); len(n) != 0 {
			t.Errorf("said twice: %q", n)
		}
		applyFlush(t, r, &st, nil)
		if got, _ := os.ReadFile(path); string(got) != content {
			t.Errorf("after removal: %q", got)
		}
		if fi, err := os.Stat(path); err != nil || fi.Mode().Perm() != 0o640 {
			t.Errorf("mode after removal: %v, %v", fi, err)
		}
	})
	t.Run("link", func(t *testing.T) {
		r, root := newFiles(t)
		target := filepath.Join(root, "etc/managed/firefox.json")
		if err := os.MkdirAll(filepath.Dir(target), 0o755); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(target, []byte(content), 0o644); err != nil {
			t.Fatal(err)
		}
		path := filepath.Join(root, FirefoxMainFile)
		if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
			t.Fatal(err)
		}
		if err := os.Symlink("../../managed/firefox.json", path); err != nil {
			t.Fatal(err)
		}
		var st State
		applyFlush(t, r, &st, ffEntries(true))
		if b, _ := os.ReadFile(target); string(b) != content {
			t.Errorf("Guard wrote through the link: %s", b)
		}
		applyFlush(t, r, &st, nil)
		if l, err := os.Readlink(path); err != nil || l != "../../managed/firefox.json" {
			t.Errorf("the link was not put back: %q, %v", l, err)
		}
	})
}

// An administrator or another program edits the file while Guard is there.
// Guard keeps protecting, and removal leaves the later edit in place.
func TestLaterEditsByOthersStay(t *testing.T) {
	t.Parallel()
	r, root := newFiles(t)
	path := putShared(t, root, `{"policies":{"DisablePocket":true,"BlockAboutConfig":false}}`, 0o644)
	var st State
	applyFlush(t, r, &st, ffEntries(true))

	// Changed: Pocket, and three of the settings Guard sets as well.
	edited := `{"policies":{"DisablePocket":false,"Homepage":{"URL":"https://school.example/"},` +
		`"DisablePrivateBrowsing":false,"DNSOverHTTPS":{"Enabled":true,"ProviderURL":"https://dns.school.example/q","Locked":true}}}`
	if err := os.WriteFile(path, []byte(edited), 0o644); err != nil {
		t.Fatal(err)
	}
	applyFlush(t, r, &st, ffEntries(true))
	p, _ := readJSON(t, path)["policies"].(map[string]any)
	if p["DisablePrivateBrowsing"] != true || p["BlockAboutConfig"] != true || !reflect.DeepEqual(p["DNSOverHTTPS"], guardDNS()) {
		t.Errorf("Guard's policies were not put right after the edit: %v", p)
	}
	if p["DisablePocket"] != false || p["Homepage"] == nil {
		t.Errorf("the edit was lost: %v", p)
	}
	applyFlush(t, r, &st, nil)
	if got, _ := os.ReadFile(path); string(got) != edited {
		t.Errorf("after removal: %s\nwant the later edit: %s", got, edited)
	}

	// Edited and removed at once: no apply in between saw the edit.
	r, root = newFiles(t)
	path = putShared(t, root, `{"policies":{"DisablePocket":true}}`, 0o644)
	st = State{}
	applyFlush(t, r, &st, ffEntries(true))
	if err := os.WriteFile(path, []byte(edited), 0o644); err != nil {
		t.Fatal(err)
	}
	applyFlush(t, r, &st, nil)
	if got, _ := os.ReadFile(path); string(got) != edited {
		t.Errorf("after an edit and removal: %s\nwant: %s", got, edited)
	}

	// Added to the file as Guard wrote it. Guard's value stands there for a
	// setting they had made before, so they cannot see theirs; it still counts.
	r, root = newFiles(t)
	path = putShared(t, root, `{"policies":{"DisablePocket":true,"BlockAboutConfig":false}}`, 0o644)
	st = State{}
	applyFlush(t, r, &st, ffEntries(true))
	doc := readJSON(t, path)
	doc["policies"].(map[string]any)["Homepage"] = "x"
	if err := os.WriteFile(path, marshal(doc), 0o644); err != nil {
		t.Fatal(err)
	}
	applyFlush(t, r, &st, ffEntries(true))
	applyFlush(t, r, &st, nil)
	want := map[string]any{"DisablePocket": true, "BlockAboutConfig": false, "Homepage": "x"}
	if got := readJSON(t, path)["policies"]; !reflect.DeepEqual(got, want) {
		t.Errorf("after an addition and removal: %v, want %v", got, want)
	}
}

// With nothing of Guard's to add or take out, the file is not Guard's to touch.
func TestFirefoxFileIsLeftAloneWithoutGuardPolicies(t *testing.T) {
	t.Parallel()
	for _, content := range []string{"{}", `{"policies":{}}`, `{ "policies" : {"DisablePocket":true} }`} {
		r, root := newFiles(t)
		path := putShared(t, root, content, 0o640)
		before, _ := os.Stat(path)
		var st State
		applyFlush(t, r, &st, nil)
		after, err := os.Stat(path)
		if err != nil {
			t.Errorf("%s: the file was removed", content)
			continue
		}
		if got, _ := os.ReadFile(path); string(got) != content || after.Mode() != before.Mode() || !after.ModTime().Equal(before.ModTime()) {
			t.Errorf("%s: the file was rewritten: %s, %v", content, got, after.Mode())
		}
	}
}

// The record is saved whole or not at all, and only when it changed: it is
// written on every apply, and a family computer is switched off at any time.
func TestRecordIsReplacedWholeAndOnlyWhenChanged(t *testing.T) {
	t.Parallel()
	r, _ := newFiles(t)
	var st State
	applyFlush(t, r, &st, ffEntries(true))
	before, err := os.Stat(r.Image)
	if err != nil {
		t.Fatal(err)
	}
	// Held open, so that its number stays in use: ext4 gives a freed number
	// to the next file, and a replaced record would look like the same one.
	held, err := os.Open(r.Image)
	if err != nil {
		t.Fatal(err)
	}
	defer held.Close()
	applyFlush(t, r, &st, ffEntries(true))
	same, _ := os.Stat(r.Image)
	if !os.SameFile(before, same) || !same.ModTime().Equal(before.ModTime()) {
		t.Error("an apply that changed nothing wrote the record again")
	}
	applyFlush(t, r, &st, ffEntries(false))
	changed, _ := os.Stat(r.Image)
	if os.SameFile(before, changed) {
		t.Error("the record was changed in place: a power cut would leave half of it")
	}
	if changed.Mode().Perm() != 0o600 {
		t.Errorf("record mode %v", changed.Mode())
	}
	for _, p := range listFiles(t, filepath.Dir(r.Image)) {
		if strings.Contains(p, "tmp") {
			t.Errorf("temporary file left: %s", p)
		}
	}
}

// Guard keeps two files: this record, and the agent's own list of what it
// wrote (state.json, saved after it). When the power goes between the two,
// the list is older than the record. On Linux nobody but Guard writes to the
// record, so nothing in it may be taken for another program's value and left
// behind on removal.
func TestGuardsValuesStayItsOwnWhenItsListIsOlder(t *testing.T) {
	t.Parallel()
	d := testData(t)
	build := func(dnsOff bool) []Entry {
		cfg := allCfg(d, "9-12", dnsOff)
		return Build(Inputs{Cfg: cfg, Data: d}, targetsFor(cfg))
	}
	for name, first := range map[string][]Entry{"first install": nil, "filter switched on": build(true)} {
		t.Run(name, func(t *testing.T) {
			r, root := newFiles(t)
			const other = `{"policies":{"DisablePocket":true}}`
			path := putShared(t, root, other, 0o644)
			before := listFiles(t, filepath.Join(root, "etc"))
			var st State
			applyFlush(t, r, &st, first)
			older := State{Records: append([]Record(nil), st.Records...), CreatedKeys: append([]KeyRef(nil), st.CreatedKeys...)}
			applyFlush(t, r, &st, build(false))

			// The power goes here: the list on disk is still the older one.
			r, st = reopen(t, r), older
			applyFlush(t, r, &st, build(false))
			applyFlush(t, r, &st, nil)
			if got, _ := os.ReadFile(path); string(got) != other {
				t.Errorf("after removal the Firefox file is %.300s", got)
			}
			if after := listFiles(t, filepath.Join(root, "etc")); !reflect.DeepEqual(after, before) {
				t.Errorf("policy files left after removal: %v, want %v", after, before)
			}
		})
	}
}
