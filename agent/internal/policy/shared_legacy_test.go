//go:build !windows

package policy

import (
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"reflect"
	"slices"
	"strings"
	"sync"
	"testing"

	"raisesteady-guard/agent/internal/core"
)

// What versions up to 0.9.0 left behind, the administrator's decision about
// it, and what others do to the files while Guard runs. Every value is made up.

const pocket = `{"policies":{"DisablePocket":true}}`

// policiesOf returns the policies in the shared file, nil when there is no file.
func policiesOf(t *testing.T, root string) map[string]any {
	t.Helper()
	if _, err := os.Stat(filepath.Join(root, FirefoxMainFile)); os.IsNotExist(err) {
		return nil
	}
	p, _ := readJSON(t, filepath.Join(root, FirefoxMainFile))["policies"].(map[string]any)
	return p
}

// older is a computer as a version up to 0.9.0 left it: its Firefox file and
// its record, which has no "shared" part.
type older struct {
	keys   []Entry        // what Guard wanted at the end
	file   map[string]any // the policies that stand in the file
	ours   []string       // what the record calls Guard's
	theirs policies       // what the record calls somebody else's
	exact  bool           // the file is as Guard wrote it last
	folder bool           // Guard made the folder
}

func (o older) open(t *testing.T) (*FileRegistry, string) {
	t.Helper()
	r, root := newFiles(t)
	b := marshal(map[string]any{"policies": o.file})
	putShared(t, root, string(b), 0o644)
	var st State
	Apply(r, &st, o.keys)
	img := map[string]any{"keys": r.snapshot(), "written": map[string]string{}}
	if o.exact {
		img["written"] = map[string]string{FirefoxMainFile: sum(b)}
	}
	if o.ours != nil {
		img["ours"] = map[string]any{FirefoxMainFile: o.ours}
	}
	if o.theirs != nil {
		img["theirs"] = map[string]any{FirefoxMainFile: o.theirs}
	}
	if o.folder {
		img["dirs"] = []string{"etc/firefox/policies", "etc/firefox", "etc"}
	}
	if err := os.MkdirAll(filepath.Dir(r.Image), 0o700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(r.Image, marshal(img), 0o600); err != nil {
		t.Fatal(err)
	}
	return reopen(t, r), root
}

// guards are the policies of ffEntries(dns) with what others have.
func guards(dns bool, others map[string]any) map[string]any {
	m := map[string]any{"DisablePrivateBrowsing": true, "BlockAboutConfig": true}
	if dns {
		m["DNSOverHTTPS"] = guardDNS()
	}
	for k, v := range others {
		m[k] = v
	}
	return m
}

// An update from an older version on a computer where all went well: Guard
// goes on with its record, asks nothing and leaves nothing.
func TestUpdateGoesOnWithAnOlderRecord(t *testing.T) {
	t.Parallel()
	school := json.RawMessage(`{"Enabled":true,"ProviderURL":"https://dns.school.example/q"}`)
	names := []string{"BlockAboutConfig", "DNSOverHTTPS", "DisablePrivateBrowsing"}
	for name, tc := range map[string]struct {
		o    older
		left string // the policies after removal
	}{
		"nobody else": {older{file: guards(true, nil), exact: true, folder: true}, ``},
		"another program's setting": {older{file: guards(true, map[string]any{"DisablePocket": true}), exact: true},
			`{"DisablePocket":true}`},
		"another DNS choice before Guard": {older{file: guards(true, nil), theirs: policies{"DNSOverHTTPS": school}, exact: true},
			`{"DNSOverHTTPS":` + string(school) + `}`},
		"edited since": {older{file: guards(true, map[string]any{"DisablePocket": true, "Homepage": "x"})},
			`{"DisablePocket":true,"Homepage":"x"}`},
	} {
		t.Run(name, func(t *testing.T) {
			tc.o.keys, tc.o.ours = ffEntries(true), names
			r, root := tc.o.open(t)
			var st State
			applyFlush(t, r, &st, ffEntries(true))
			if got := policiesOf(t, root); !reflect.DeepEqual(got["DNSOverHTTPS"], guardDNS()) {
				t.Errorf("the filter stopped with the update: %v", got)
			}
			if q := r.Review(); len(q) != 0 {
				t.Errorf("a question without a doubt: %+v", q)
			}
			applyFlush(t, r, &st, ffEntries(false))
			if got := policiesOf(t, root); reflect.DeepEqual(got["DNSOverHTTPS"], guardDNS()) || got["BlockAboutConfig"] != true {
				t.Errorf("after the filter was turned off: %v", got)
			}
			applyFlush(t, r, &st, nil)
			if got := policiesOf(t, root); tc.left == "" && got != nil || tc.left != "" && !sameJSON(raw(got), []byte(tc.left)) {
				t.Errorf("after removal: %v, want %s", got, tc.left)
			}
		})
	}
}

// The releases for Fedora wrote the DNS lock while the package was installed.
// Later the system refused their service every change of the file, but the
// record said the change was made: first "the lock is gone", then, with the
// filter on again, "the lock is somebody else's".
var refused = map[string]older{
	"turned off": {keys: ffEntries(false), ours: []string{"BlockAboutConfig", "DisablePrivateBrowsing"}},
	"turned off and on again": {keys: ffEntries(true), ours: []string{"BlockAboutConfig", "DNSOverHTTPS", "DisablePrivateBrowsing"},
		theirs: policies{"DNSOverHTTPS": raw(guardDNS())}},
	"a lost record": {keys: ffEntries(true)},
}

// Where Guard made the folder and the file holds nothing but its settings, as
// it wrote them, there is nobody else the lock could belong to.
func TestOwnLockOfAnOlderVersionGoes(t *testing.T) {
	t.Parallel()
	for name, o := range refused {
		if o.ours == nil {
			continue // without a record nothing shows who made the folder
		}
		t.Run(name, func(t *testing.T) {
			o.file, o.exact, o.folder = guards(true, nil), true, true
			r, root := o.open(t)
			var st State
			applyFlush(t, r, &st, ffEntries(false))
			if got := policiesOf(t, root); got["DNSOverHTTPS"] != nil || got["BlockAboutConfig"] != true {
				t.Errorf("after the update with the filter off: %v", got)
			}
			if q := r.Review(); len(q) != 0 {
				t.Errorf("a question without a doubt: %+v", q)
			}
			if n := strings.Join(r.Notes(), "\n"); !strings.Contains(n, "Guard's own") {
				t.Errorf("the log does not say why Guard took the lock out: %q", n)
			}
			applyFlush(t, r, &st, nil)
			if l := listFiles(t, filepath.Join(root, "etc")); len(l) != 0 {
				t.Errorf("left after removal: %v", l)
			}
		})
	}
}

// markedFile is guards(true, others) with Guard's add-on: it stays readable as
// Guard's file when the record is lost.
func markedFile(others map[string]any) map[string]any {
	m := guards(true, others)
	m["ExtensionSettings"] = map[string]any{core.PlaceholderFirefoxID: map[string]any{"installation_mode": "force_installed"}}
	return m
}

// Somebody else has settings in the file: the lock can be Guard's or theirs.
// Guard says so, changes nothing on its own, and does what the administrator
// decides. The other settings stay in every case.
func TestLockOfUnknownOriginWaitsForTheAdministrator(t *testing.T) {
	t.Parallel()
	for name, o := range refused {
		start := func(t *testing.T) (*FileRegistry, string, *State, Unsure) {
			o.file, o.exact = markedFile(map[string]any{"DisablePocket": true}), o.ours != nil
			if o.ours != nil {
				o.ours = append(slices.Clone(o.ours), "ExtensionSettings")
			}
			r, root := o.open(t)
			st := &State{}
			applyFlush(t, r, st, ffEntries(false))
			got := policiesOf(t, root)
			if !reflect.DeepEqual(got["DNSOverHTTPS"], guardDNS()) || got["DisablePocket"] != true || got["BlockAboutConfig"] != true {
				t.Fatalf("before the decision: %v", got)
			}
			if got["ExtensionSettings"] != nil {
				t.Errorf("Guard did not know its own add-on: %v", got["ExtensionSettings"])
			}
			q := r.Review()
			if len(q) != 1 || q[0].File != FirefoxMainFile || len(q[0].Values) != 1 || !sameJSON(q[0].Values[FirefoxDNS], raw(guardDNS())) ||
				!slices.Equal(q[0].Others, []string{"DisablePocket"}) || q[0].Undo {
				t.Fatalf("the question: %+v", q)
			}
			return r, root, st, q[0]
		}
		t.Run(name+", removed", func(t *testing.T) {
			r, root, st, q := start(t)
			if err := r.Decide(q.File, Remove, q.Values); err != nil {
				t.Fatal(err)
			}
			if got := policiesOf(t, root); got["DNSOverHTTPS"] != nil || got["DisablePocket"] != true || got["BlockAboutConfig"] != true {
				t.Errorf("after the decision: %v", got)
			}
			r = reopen(t, r) // a restart keeps the decision and the way back
			applyFlush(t, r, st, ffEntries(false))
			if got := policiesOf(t, root); got["DNSOverHTTPS"] != nil {
				t.Errorf("the lock came back by itself: %v", got)
			}
			if q := r.Review(); len(q) != 1 || !q[0].Undo || len(q[0].Values) != 0 {
				t.Fatalf("no way back: %+v", q)
			}
			applyFlush(t, r, st, nil)
			if got := policiesOf(t, root); !reflect.DeepEqual(got, map[string]any{"DisablePocket": true}) {
				t.Errorf("after removal: %v", got)
			}
		})
		t.Run(name+", put back", func(t *testing.T) {
			r, root, st, q := start(t)
			if err := r.Decide(q.File, Remove, q.Values); err != nil {
				t.Fatal(err)
			}
			if err := r.Decide(q.File, Undo, nil); err != nil {
				t.Fatal(err)
			}
			if got := policiesOf(t, root); !reflect.DeepEqual(got["DNSOverHTTPS"], guardDNS()) || got["DisablePocket"] != true {
				t.Errorf("after undo: %v", got)
			}
			if again := r.Review(); len(again) != 1 || len(again[0].Values) != 1 || again[0].Undo {
				t.Errorf("the question did not come back: %+v", again)
			}
			if err := r.Decide(q.File, Undo, nil); !errors.Is(err, ErrChanged) {
				t.Errorf("undo with nothing to undo: %v", err)
			}
			applyFlush(t, r, st, nil)
			if got := policiesOf(t, root); !reflect.DeepEqual(got, map[string]any{"DisablePocket": true, "DNSOverHTTPS": guardDNS()}) {
				t.Errorf("after removal: %v", got)
			}
		})
		t.Run(name+", kept", func(t *testing.T) {
			r, root, st, q := start(t)
			if err := r.Decide(q.File, Keep, q.Values); err != nil {
				t.Fatal(err)
			}
			r = reopen(t, r)
			applyFlush(t, r, st, ffEntries(true))
			applyFlush(t, r, st, ffEntries(false))
			if q := r.Review(); len(q) != 0 {
				t.Errorf("asked again: %+v", q)
			}
			applyFlush(t, r, st, nil)
			if got := policiesOf(t, root); !reflect.DeepEqual(got, map[string]any{"DisablePocket": true, "DNSOverHTTPS": guardDNS()}) {
				t.Errorf("after removal: %v", got)
			}
		})
	}
}

// Another program locked the same DNS service before Guard came. That it is
// the same is no proof: the lock is there again, to the byte, when the filter
// is off and after removal.
func TestSameLockOfAnotherProgramStays(t *testing.T) {
	t.Parallel()
	content := `{ "policies" : {"DNSOverHTTPS":{"Fallback":false,"Locked":true,"ProviderURL":"` + guardDoH + `","Enabled":true}} }`
	r, root := newFiles(t)
	path := putShared(t, root, content, 0o644)
	var st State
	applyFlush(t, r, &st, ffEntries(true))
	r = reopen(t, r)
	applyFlush(t, r, &st, ffEntries(false))
	if got := policiesOf(t, root); !reflect.DeepEqual(got["DNSOverHTTPS"], guardDNS()) {
		t.Errorf("another program's lock went with Guard's filter: %v", got)
	}
	applyFlush(t, r, &st, nil)
	if got, _ := os.ReadFile(path); string(got) != content {
		t.Errorf("after removal: %s", got)
	}
}

// A decision is about what the administrator saw, not about what is there by
// the time the button is pressed.
func TestDecisionIsAboutWhatWasShown(t *testing.T) {
	t.Parallel()
	o := refused["turned off"]
	o.file, o.exact = guards(true, map[string]any{"DisablePocket": true}), true
	r, root := o.open(t)
	var st State
	applyFlush(t, r, &st, ffEntries(false))
	q := r.Review()[0]

	edited := guards(false, map[string]any{"DisablePocket": true, "DNSOverHTTPS": map[string]any{"Enabled": false}})
	putShared(t, root, string(marshal(map[string]any{"policies": edited})), 0o644)
	files := listFiles(t, root)
	if err := r.Decide(q.File, Remove, q.Values); !errors.Is(err, ErrChanged) {
		t.Errorf("decided about a value nobody saw: %v", err)
	}
	if got := policiesOf(t, root); !reflect.DeepEqual(got["DNSOverHTTPS"], map[string]any{"Enabled": false}) {
		t.Errorf("the newer setting went: %v", got)
	}
	for _, file := range []string{"etc/firefox/other.json", "../outside", ""} {
		if err := r.Decide(file, Remove, q.Values); !errors.Is(err, ErrChanged) {
			t.Errorf("%q: %v", file, err)
		}
	}
	if l := listFiles(t, root); !reflect.DeepEqual(l, files) {
		t.Errorf("files: %v, want %v", l, files)
	}
}

// A power cut during the decision: afterwards it is carried out or it is
// still open, never half done.
func TestPowerCutDuringTheDecision(t *testing.T) {
	t.Parallel()
	for _, done := range []bool{false, true} {
		t.Run(fmt.Sprintf("step done %v", done), func(t *testing.T) {
			t.Parallel()
			for n := 1; ; n++ {
				o := refused["turned off"]
				o.file, o.exact = guards(true, map[string]any{"DisablePocket": true}), true
				r, root := o.open(t)
				var st State
				applyFlush(t, r, &st, ffEntries(false))
				q := r.Review()[0]
				cutPower(r, n, done)
				cut := false
				func() {
					defer func() {
						if x := recover(); x != nil {
							if _, ok := x.(powerCut); !ok {
								panic(x)
							}
							cut = true
						}
					}()
					if err := r.Decide(q.File, Remove, q.Values); err != nil {
						t.Error(err)
					}
				}()
				if !cut {
					if n < 3 {
						t.Errorf("only %d steps were cut", n-1)
					}
					break
				}
				r = reopen(t, r)
				applyFlush(t, r, &st, ffEntries(false))
				q = r.Review()[0]
				locked := policiesOf(t, root)["DNSOverHTTPS"] != nil
				if locked != (len(q.Values) == 1) || locked == q.Undo {
					t.Errorf("cut at step %d: locked %v, question %+v", n, locked, q)
				}
				if locked {
					if err := r.Decide(q.File, Remove, q.Values); err != nil {
						t.Fatal(err)
					}
				}
				applyFlush(t, r, &st, nil)
				if got := policiesOf(t, root); !reflect.DeepEqual(got, map[string]any{"DisablePocket": true}) {
					t.Errorf("cut at step %d: after removal %v", n, got)
				}
			}
		})
	}
}

// Somebody deletes the file with another program's settings in it. Guard
// writes its own part again and keeps a copy of what was theirs.
func TestDeletedFileIsNotForgotten(t *testing.T) {
	t.Parallel()
	r, root := newFiles(t)
	path := putShared(t, root, pocket, 0o644)
	var st State
	applyFlush(t, r, &st, ffEntries(true))
	if err := os.Remove(path); err != nil {
		t.Fatal(err)
	}
	applyFlush(t, r, &st, ffEntries(true))
	if got := policiesOf(t, root); got["BlockAboutConfig"] != true || got["DisablePocket"] != nil {
		t.Errorf("after the file was deleted: %v", got)
	}
	kept, _ := filepath.Glob(path + ".kept-*")
	if len(kept) != 1 {
		t.Fatalf("copies: %v", kept)
	}
	if b, _ := os.ReadFile(kept[0]); string(b) != pocket {
		t.Errorf("the copy: %s", b)
	}
	if fi, _ := os.Stat(kept[0]); fi.Mode().Perm() != 0o600 {
		t.Errorf("the copy's mode: %v", fi.Mode())
	}
	if n := strings.Join(r.Notes(), "\n"); !strings.Contains(n, kept[0]) {
		t.Errorf("the log does not name the copy: %q", n)
	}
	applyFlush(t, r, &st, nil)
	if _, err := os.Stat(path); !os.IsNotExist(err) {
		t.Errorf("a file came back that somebody had deleted: %v", err)
	}
}

// An administrator edits the merged file and leaves a comma out. Firefox then
// ignores the whole file: Guard puts it right and keeps the attempt.
func TestMistakeInTheMergedFileIsPutRight(t *testing.T) {
	t.Parallel()
	r, root := newFiles(t)
	path := putShared(t, root, pocket, 0o644)
	var st State
	d := testData(t)
	cfg := allCfg(d, "9-12", false)
	full := Build(Inputs{Cfg: cfg, Data: d}, targetsFor(cfg))
	applyFlush(t, r, &st, full)
	b, _ := os.ReadFile(path)
	broken := strings.Replace(string(b), ",", "", 1)
	if err := os.WriteFile(path, []byte(broken), 0o644); err != nil {
		t.Fatal(err)
	}
	applyFlush(t, r, &st, full)
	if got := policiesOf(t, root); got["BlockAboutConfig"] != true || got["DisablePocket"] != true {
		t.Errorf("not put right: %v", got)
	}
	kept, _ := filepath.Glob(path + ".kept-*")
	if len(kept) != 1 {
		t.Fatalf("copies: %v", kept)
	}
	if fi, _ := os.Stat(kept[0]); fi.Mode().Perm() != 0o600 {
		t.Errorf("the copy holds this computer's key and its mode is %v", fi.Mode())
	}
	applyFlush(t, r, &st, nil)
	if got, _ := os.ReadFile(path); string(got) != pocket {
		t.Errorf("after removal: %s", got)
	}
}

// Guard never changes a file of somebody else before the change is on record.
func TestNoChangeWithoutARecord(t *testing.T) {
	t.Parallel()
	r, root := newFiles(t)
	path := putShared(t, root, pocket, 0o644)
	store := r.store
	r.store = func(string, []byte) error { return os.ErrPermission }
	var st State
	Apply(r, &st, ffEntries(true))
	if err := r.Flush(); err == nil || !strings.Contains(err.Error(), os.ErrPermission.Error()) {
		t.Errorf("flush: %v", err)
	}
	if got, _ := os.ReadFile(path); string(got) != pocket {
		t.Errorf("changed without a record: %s", got)
	}
	r.store = store
	applyFlush(t, r, &st, ffEntries(true))
	applyFlush(t, r, &st, nil)
	if got, _ := os.ReadFile(path); string(got) != pocket {
		t.Errorf("after removal: %s", got)
	}
}

// The record is there but cannot be read (a disk fault, a refusal). That is
// no reason to start from nothing: Guard waits until it can.
func TestUnreadableRecordStopsEveryChange(t *testing.T) {
	t.Parallel()
	r, root := newFiles(t)
	path := putShared(t, root, pocket, 0o644)
	var st State
	applyFlush(t, r, &st, ffEntries(true))
	was, _ := os.ReadFile(path)
	if err := os.Rename(r.Image, r.Image+".away"); err != nil {
		t.Fatal(err)
	}
	if err := os.Mkdir(r.Image, 0o700); err != nil { // reading it fails now
		t.Fatal(err)
	}
	r, err := OpenFileRegistry(root, r.Image)
	if err == nil || r == nil {
		t.Fatalf("opened: %v, %v", r, err)
	}
	Apply(r, &st, nil)
	if err := r.Flush(); err == nil {
		t.Error("no word about the record")
	}
	if got, _ := os.ReadFile(path); string(got) != string(was) {
		t.Errorf("changed without the record: %s", got)
	}
	if err := os.Remove(r.Image); err != nil {
		t.Fatal(err)
	}
	if err := os.Rename(r.Image+".away", r.Image); err != nil {
		t.Fatal(err)
	}
	applyFlush(t, r, &st, nil)
	if got, _ := os.ReadFile(path); string(got) != pocket {
		t.Errorf("after removal: %s", got)
	}
}

// Both copies of the record are gone. Guard still finds everything that only
// it can have written; what others set in the same way stays for the
// administrator.
func TestBothCopiesOfTheRecordLost(t *testing.T) {
	t.Parallel()
	d := testData(t)
	build := func(dnsOff bool) []Entry {
		cfg := allCfg(d, "9-12", dnsOff)
		return Build(Inputs{Cfg: cfg, Data: d}, targetsFor(cfg))
	}
	r, root := newFiles(t)
	path := putShared(t, root, pocket, 0o644)
	var st State
	applyFlush(t, r, &st, build(false))
	for _, p := range []string{r.Image, r.Image + ".copy"} {
		if err := os.WriteFile(p, []byte(`{"keys":`), 0o600); err != nil {
			t.Fatal(err)
		}
	}
	merged, _ := os.ReadFile(path)
	r = reopen(t, r)
	applyFlush(t, r, &st, build(true))
	kept, _ := filepath.Glob(path + ".kept-*")
	if len(kept) != 1 {
		t.Fatalf("the file as Guard found it: %v", kept)
	}
	if b, _ := os.ReadFile(kept[0]); string(b) != string(merged) {
		t.Error("the copy is not the file as Guard found it")
	}
	if n := strings.Join(r.Notes(), "\n"); !strings.Contains(n, "BlockAboutConfig") || !strings.Contains(n, kept[0]) {
		t.Errorf("the log does not say what Guard took for its own: %q", n)
	}
	q := r.Review()
	if len(q) != 1 || len(q[0].Values) != 2 || q[0].Values[FirefoxDNS] == nil || q[0].Values["DisableDeveloperTools"] == nil {
		t.Fatalf("the question: %+v", q)
	}
	if err := r.Decide(q[0].File, Remove, q[0].Values); err != nil {
		t.Fatal(err)
	}
	applyFlush(t, r, &st, nil)
	if got := policiesOf(t, root); !reflect.DeepEqual(got, map[string]any{"DisablePocket": true}) {
		t.Errorf("after removal: %v", got)
	}
	if b, _ := os.ReadFile(path); !json.Valid(b) {
		t.Errorf("the file: %s", b)
	}
}

// A package update or "apply-once" runs beside the service, and each has its
// own picture of the files.
func TestTwoGuardProcesses(t *testing.T) {
	t.Parallel()
	service, root := newFiles(t)
	path := putShared(t, root, pocket, 0o644)
	var st State
	applyFlush(t, service, &st, ffEntries(false))
	command := reopen(t, service)
	other := st
	applyFlush(t, command, &other, ffEntries(true))
	if got := policiesOf(t, root); got["DNSOverHTTPS"] == nil {
		t.Fatalf("the command changed nothing: %v", got)
	}
	applyFlush(t, service, &st, ffEntries(false))
	if got := policiesOf(t, root); got["DNSOverHTTPS"] != nil {
		t.Errorf("the service took the command's lock for somebody else's: %v", got)
	}
	applyFlush(t, command, &other, nil)
	if got, _ := os.ReadFile(path); string(got) != pocket {
		t.Errorf("after removal: %s", got)
	}

	// Both at the same time: one waits for the other.
	var wg sync.WaitGroup
	for _, r := range []*FileRegistry{service, command} {
		wg.Go(func() {
			for i := range 5 {
				var st State
				Apply(r, &st, ffEntries(i%2 == 0))
				if err := r.Flush(); err != nil {
					t.Error(err)
				}
			}
		})
	}
	wg.Wait()
	st = State{}
	applyFlush(t, service, &st, nil)
	if got, _ := os.ReadFile(path); string(got) != pocket {
		t.Errorf("after both: %s", got)
	}
}

// Another program saves the file in the moment between Guard's look and its
// write. The settings it saved are in the result.
func TestEditWhileGuardWrites(t *testing.T) {
	t.Parallel()
	r, root := newFiles(t)
	path := putShared(t, root, pocket, 0o644)
	store, edits := r.store, 0
	r.store = func(p string, b []byte) error {
		if edits++; edits == 4 { // the plan for this file is on record now
			putShared(t, root, `{"policies":{"DisablePocket":false,"Homepage":"x"}}`, 0o644)
		}
		return store(p, b)
	}
	var st State
	applyFlush(t, r, &st, ffEntries(true))
	if edits < 4 {
		t.Fatalf("the edit never happened: %d", edits)
	}
	if got := policiesOf(t, root); got["DisablePocket"] != false || got["Homepage"] != "x" || got["BlockAboutConfig"] != true {
		t.Errorf("the other program's save was lost: %v", got)
	}
	applyFlush(t, r, &st, nil)
	if got, _ := os.ReadFile(path); string(got) != `{"policies":{"DisablePocket":false,"Homepage":"x"}}` {
		t.Errorf("after removal: %s", got)
	}
}

// Somebody adds settings inside a policy Guard sets as well. They cannot work
// while Guard is on, and they are there when it goes.
func TestSettingsInsideGuardsPoliciesStay(t *testing.T) {
	t.Parallel()
	d := testData(t)
	cfg := allCfg(d, "9-12", false)
	full := Build(Inputs{Cfg: cfg, Data: d}, targetsFor(cfg))
	r, root := newFiles(t)
	path := filepath.Join(root, FirefoxMainFile)
	var st State
	applyFlush(t, r, &st, full)
	doc := readJSON(t, path)
	p := doc["policies"].(map[string]any)
	mine := map[string]any{"installation_mode": "normal_installed", "install_url": "https://addons.example/a.xpi"}
	p["ExtensionSettings"].(map[string]any)["other@addon.example"] = mine
	p["3rdparty"].(map[string]any)["Extensions"].(map[string]any)["other@addon.example"] = map[string]any{"level": 3}
	p["PasswordManagerExceptions"] = append(p["PasswordManagerExceptions"].([]any), "https://bank.example")
	putShared(t, root, string(marshal(doc)), 0o644)
	applyFlush(t, r, &st, full)
	if got := policiesOf(t, root)["ExtensionSettings"].(map[string]any); got["other@addon.example"] != nil {
		t.Errorf("another add-on works beside Guard's rules: %v", got)
	}
	applyFlush(t, r, &st, nil)
	want := map[string]any{
		"ExtensionSettings":         map[string]any{"other@addon.example": mine},
		"3rdparty":                  map[string]any{"Extensions": map[string]any{"other@addon.example": map[string]any{"level": 3}}},
		"PasswordManagerExceptions": []any{"https://bank.example"},
	}
	if got := policiesOf(t, root); !sameJSON(raw(got), raw(want)) {
		t.Errorf("after removal: %s\nwant %s", raw(got), raw(want))
	}
}

// Two names can lead to one file (a folder that is a link). Guard must not
// take its own settings, seen through the second name, for somebody else's.
func TestTwoNamesForOneFirefoxFile(t *testing.T) {
	t.Parallel()
	r, root := newFiles(t)
	path := putShared(t, root, pocket, 0o644)
	for _, d := range []string{"usr/lib/firefox-esr", "etc/firefox-esr"} {
		if err := os.MkdirAll(filepath.Join(root, d), 0o755); err != nil {
			t.Fatal(err)
		}
	}
	if err := os.Symlink("../firefox/policies", filepath.Join(root, "etc/firefox-esr/policies")); err != nil {
		t.Fatal(err)
	}
	var st State
	applyFlush(t, r, &st, ffEntries(true))
	r = reopen(t, r)
	applyFlush(t, r, &st, ffEntries(true))
	applyFlush(t, r, &st, ffEntries(false))
	if got := policiesOf(t, root); got["DNSOverHTTPS"] != nil || got["BlockAboutConfig"] != true {
		t.Errorf("after the filter was turned off: %v", got)
	}
	if q := r.Review(); len(q) != 0 {
		t.Errorf("a question about Guard's own setting: %+v", q)
	}
	applyFlush(t, r, &st, nil)
	if got, _ := os.ReadFile(path); string(got) != pocket {
		t.Errorf("after removal: %s", got)
	}
}

// The right text is not enough: every account must be able to read it, and
// nobody but the service may write it.
func TestWrongModeIsPutRight(t *testing.T) {
	t.Parallel()
	r, root := newFiles(t)
	putShared(t, root, pocket, 0o644)
	entries := append(ffEntries(true), Entry{Root: "HKLM", Key: `Software\Policies\Google\Chrome`, Name: "ForceGoogleSafeSearch", Val: Bool(true)})
	var st State
	applyFlush(t, r, &st, entries)
	files := r.Paths()
	if len(files) != 4 {
		t.Fatalf("files: %v", files)
	}
	for _, mode := range []os.FileMode{0o600, 0o666} {
		for _, p := range files {
			if err := os.Chmod(filepath.Join(root, p), mode); err != nil {
				t.Fatal(err)
			}
		}
		applyFlush(t, r, &st, entries)
		for _, p := range files {
			if fi, err := os.Stat(filepath.Join(root, p)); err != nil || fi.Mode().Perm() != 0o644 {
				t.Errorf("%s stayed at %v: %v, %v", p, mode, fi.Mode(), err)
			}
		}
	}
}

// A folder that is closed to other accounts makes the best policy file
// useless. Guard opens its own again and names the others.
func TestClosedFolderIsNamed(t *testing.T) {
	t.Parallel()
	r, root := newFiles(t)
	putShared(t, root, pocket, 0o644)
	for _, d := range []string{"etc", "etc/firefox", "etc/firefox/policies"} {
		if err := os.Chmod(filepath.Join(root, d), 0o755); err != nil {
			t.Fatal(err)
		}
	}
	entries := append(ffEntries(true), Entry{Root: "HKLM", Key: `Software\Policies\Google\Chrome`, Name: "ForceGoogleSafeSearch", Val: Bool(true)})
	var st State
	applyFlush(t, r, &st, entries)
	if c := r.Closed(); len(c) != 0 {
		t.Fatalf("closed: %v", c)
	}
	for _, d := range []string{"etc/firefox", "etc/opt/chrome", "etc/chromium/policies/managed"} {
		if err := os.Chmod(filepath.Join(root, d), 0o711&^0o011); err != nil {
			t.Fatal(err)
		}
	}
	chrome := func(dir string) string { return filepath.Join(dir, "policies/managed", OurFile) }
	if got, want := r.Closed(), map[string]string{
		FirefoxMainFile: "etc/firefox", chrome("etc/opt/chrome"): "etc/opt/chrome", chrome("etc/chromium"): "etc/chromium/policies/managed",
	}; !reflect.DeepEqual(got, want) {
		t.Errorf("closed: %v, want %v", got, want)
	}
	applyFlush(t, r, &st, entries) // no error: the files themselves are right
	if got, want := r.Closed(), map[string]string{FirefoxMainFile: "etc/firefox"}; !reflect.DeepEqual(got, want) {
		t.Errorf("after an apply: %v, want %v", got, want)
	}
	// Chromium must be able to list its folder, not only to pass through it.
	if err := os.Chmod(filepath.Join(root, "etc/chromium/policies/managed"), 0o711); err != nil {
		t.Fatal(err)
	}
	if got := r.Closed()[chrome("etc/chromium")]; got != "etc/chromium/policies/managed" {
		t.Errorf("a folder nobody can list: %q", got)
	}
}

// What a power cut left of an earlier write goes with the next start. Chromium
// would read such a file in its folder as a policy file.
func TestLeftoversOfAPowerCutGo(t *testing.T) {
	t.Parallel()
	r, root := newFiles(t)
	entries := append(ffEntries(true), Entry{Root: "HKLM", Key: `Software\Policies\Google\Chrome`, Name: "ForceGoogleSafeSearch", Val: Bool(true)})
	var st State
	applyFlush(t, r, &st, entries)
	before := listFiles(t, filepath.Join(root, "etc"))
	for _, d := range []string{"etc/firefox/policies", "etc/opt/chrome/policies", "etc/opt/chrome/policies/managed"} {
		if err := os.WriteFile(filepath.Join(root, d, tempPrefix+"12345"), []byte("{"), 0o600); err != nil {
			t.Fatal(err)
		}
	}
	r = reopen(t, r)
	applyFlush(t, r, &st, entries)
	if got := listFiles(t, filepath.Join(root, "etc")); !reflect.DeepEqual(got, before) {
		t.Errorf("files: %v, want %v", got, before)
	}
	applyFlush(t, r, &st, nil)
	if got := listFiles(t, filepath.Join(root, "etc")); len(got) != 0 {
		t.Errorf("after removal: %v", got)
	}
}

// Guard knows its own settings by these tables when its record is lost, so
// they must say exactly what Build writes, for every age band.
func TestTablesSayWhatGuardWrites(t *testing.T) {
	t.Parallel()
	d := testData(t)
	seen := policies{}
	for _, b := range d.Bands.List {
		for _, off := range []bool{false, true} {
			cfg := allCfg(d, b.ID, off)
			r, _ := newFiles(t)
			var st State
			Apply(r, &st, Build(Inputs{Cfg: cfg, Data: d}, targetsFor(cfg)))
			doc, err := Document(r.snapshot(), ffKey, true)
			if err != nil {
				t.Fatal(err)
			}
			pol := policies{}
			for n, v := range doc {
				pol[n] = raw(v)
				seen[n] = pol[n]
			}
			for n, v := range always {
				if !sameJSON(pol[n], v) {
					t.Errorf("band %s, filter off %v: %s is %s, the table says %s", b.ID, off, n, pol[n], v)
				}
			}
			for n, v := range sometimes {
				if pol[n] != nil && !sameJSON(pol[n], v) {
					t.Errorf("band %s, filter off %v: %s is %s, the table says %s", b.ID, off, n, pol[n], v)
				}
			}
			// Without a record: only what the family's settings decide is open.
			own, rest, marked := split(pol, func(string, json.RawMessage) bool { return false })
			if !marked || len(own)+len(rest) != len(pol) {
				t.Errorf("band %s, filter off %v: marked %v, %d and %d of %d", b.ID, off, marked, len(own), len(rest), len(pol))
			}
			for n := range rest {
				if sometimes[n] == nil {
					t.Errorf("band %s, filter off %v: Guard would not know its own %s", b.ID, off, n)
				}
			}
		}
	}
	for n := range sometimes {
		if seen[n] == nil {
			t.Errorf("Guard never writes %s", n)
		}
	}
}

// The process guard compares browsers with Written at any moment, also while
// the files change (run with -race).
func TestWrittenWhileFilesChange(t *testing.T) {
	t.Parallel()
	r, _ := newFiles(t)
	stop := make(chan struct{})
	var wg sync.WaitGroup
	for range 3 {
		wg.Go(func() {
			for {
				select {
				case <-stop:
					return
				default:
					_ = r.Written()
					_ = r.Closed()
				}
			}
		})
	}
	var st State
	for i := range 6 {
		applyFlush(t, r, &st, ffEntries(i%2 == 0))
	}
	applyFlush(t, r, &st, nil)
	close(stop)
	wg.Wait()
}
