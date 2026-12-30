package policy

import (
	"errors"
	"strings"
	"testing"
)

// The tests in this file use only Apply and RemoveAll, so they also run
// against the versions before 0.9.0's repair.

const (
	chromeKey  = `Software\Policies\Google\Chrome`
	firefoxKey = `Software\Policies\Mozilla\Firefox`
	forceList  = chromeKey + `\ExtensionInstallForcelist`
)

// oddReg is a registry in which some things cannot be read, or in which an
// account signs out after a number of calls.
type oddReg struct {
	*Fake
	unreadable string // part of a key or name that gives an error
	leaves     string // root that goes away ...
	after      int    // ... after this many calls
}

var errDenied = errors.New("access is denied")

func (r *oddReg) call(root string) {
	if root == r.leaves && r.leaves != "" {
		if r.after == 0 {
			r.Fake.mu.Lock()
			r.Fake.Roots[root] = false
			r.Fake.mu.Unlock()
		}
		r.after--
	}
}

func (r *oddReg) gone(root string) bool { return root == r.leaves && !r.Fake.RootAvailable(root) }

func (r *oddReg) Get(root, key, name string) (Value, error) {
	r.call(root)
	if r.unreadable != "" && strings.Contains(key+`\`+name, r.unreadable) {
		return Value{}, errDenied
	}
	if r.gone(root) {
		return Value{}, ErrNotFound
	}
	return r.Fake.Get(root, key, name)
}

func (r *oddReg) ValueNames(root, key string) ([]string, error) {
	r.call(root)
	if r.unreadable != "" && strings.Contains(key, r.unreadable) {
		return nil, errDenied
	}
	if r.gone(root) {
		return nil, ErrNotFound
	}
	return r.Fake.ValueNames(root, key)
}

func (r *oddReg) Set(root, key, name string, v Value) error {
	r.call(root)
	if r.gone(root) {
		return ErrNotFound
	}
	return r.Fake.Set(root, key, name, v)
}

func (r *oddReg) KeyExists(root, key string) bool {
	return !r.gone(root) && r.Fake.KeyExists(root, key)
}

func at(reg Registry, root, key, name string) string {
	v, err := reg.Get(root, key, name)
	if err != nil {
		return err.Error()
	}
	return v.S
}

// Somebody took a value out, or set another one, after Guard had replaced it.
// Their last word counts, not the value from before that.
func TestRemovalLeavesWhatOthersSetLast(t *testing.T) {
	t.Parallel()
	want := []Entry{{Root: "HKLM", Key: chromeKey, Name: "HomepageLocation", Val: Str("guard")}}
	for name, c := range map[string]struct {
		change func(*Fake)
		left   string
	}{
		"nothing changed": {func(*Fake) {}, "first"},
		"taken out":       {func(f *Fake) { _ = f.DeleteValue("HKLM", chromeKey, "HomepageLocation") }, "not found"},
		"set again":       {func(f *Fake) { _ = f.Set("HKLM", chromeKey, "HomepageLocation", Str("second")) }, "second"},
	} {
		reg, st := NewFake(), State{}
		_ = reg.Set("HKLM", chromeKey, "HomepageLocation", Str("first"))
		Apply(reg, &st, want)
		c.change(reg)
		if r := Apply(reg, &st, want); len(r.Errors) > 0 || at(reg, "HKLM", chromeKey, "HomepageLocation") != "guard" {
			t.Errorf("%s: Guard's value is not back: %+v", name, r)
		}
		RemoveAll(reg, &st)
		if got := at(reg, "HKLM", chromeKey, "HomepageLocation"); got != c.left {
			t.Errorf("%s: after removal %q, want %q", name, got, c.left)
		}
	}
}

// Firefox takes a key for a list only when its first item is called 1. An
// administrator who removes item 1 must not switch Guard's item off unnoticed.
func TestListStartsWithOneAgain(t *testing.T) {
	t.Parallel()
	k := firefoxKey + `\PasswordManagerExceptions`
	want := []Entry{{Root: "HKLM", Key: k, Val: Str("http://127.0.0.1:47615"), List: true}}
	reg, st := NewFake(), State{}
	_ = reg.Set("HKLM", k, "1", Str("https://bank.example"))
	Apply(reg, &st, want)
	_ = reg.DeleteValue("HKLM", k, "1")
	if r := Apply(reg, &st, want); len(r.Errors) > 0 || at(reg, "HKLM", k, "1") != "http://127.0.0.1:47615" {
		t.Errorf("the list still starts with %v: %+v", reg.Dump(), r)
	}
	if RemoveAll(reg, &st); len(reg.Dump()) > 0 || len(st.Records) > 0 {
		t.Errorf("left: %v %v", reg.Dump(), st.Records)
	}
}

// What cannot be read is not empty: writing over it would lose it.
func TestNothingIsWrittenOverWhatCannotBeRead(t *testing.T) {
	t.Parallel()
	want := []Entry{
		{Root: "HKLM", Key: forceList, Val: Str("guard;url"), List: true},
		{Root: "HKLM", Key: chromeKey, Name: "HomepageLocation", Val: Str("guard")},
	}
	for _, part := range []string{"Forcelist", "Homepage"} {
		fake, st := NewFake(), State{}
		_ = fake.Set("HKLM", forceList, "1", Str("other;url"))
		_ = fake.Set("HKLM", chromeKey, "HomepageLocation", Str("theirs"))
		before := fake.Dump()
		if r := Apply(&oddReg{Fake: fake, unreadable: part}, &st, want); len(r.Errors) == 0 || r.Written != 1 {
			t.Errorf("%s cannot be read, but the result is %+v", part, r)
		}
		if at(fake, "HKLM", forceList, "1") != "other;url" || part == "Homepage" && at(fake, "HKLM", chromeKey, "HomepageLocation") != "theirs" {
			t.Errorf("%s cannot be read and was overwritten: %v", part, fake.Dump())
		}
		if r := Apply(fake, &st, want); len(r.Errors) > 0 || at(fake, "HKLM", forceList, "2") != "guard;url" {
			t.Errorf("%s can be read again: %+v", part, r)
		}
		RemoveAll(fake, &st)
		if d := fake.Dump(); !sameDump(d, before) {
			t.Errorf("%s: after removal: %v", part, d)
		}
	}
}

// A child can sign out at any moment. That is no failure, and nothing may be
// forgotten: the rest follows at the next sign-in.
func TestAccountSignsOutDuringApply(t *testing.T) {
	t.Parallel()
	root := RootForSID(sidA)
	cfg := testCfg(testData(t), "9-12")
	want := Build(Inputs{Cfg: cfg, Data: testData(t), Browsers: []Browser{Browsers[0]}}, targetsFor(cfg))
	for _, removing := range []bool{false, true} {
		for after := 0; ; after += 3 {
			fake, st := NewFake(root), State{}
			_ = fake.Set(root, forceList, "1", Str("other;url"))
			_ = fake.Set(root, chromeKey, "IncognitoModeAvailability", DW(0))
			before := fake.Dump()
			next := want
			if removing {
				Apply(fake, &st, want)
				next = nil
			}
			reg := &oddReg{Fake: fake, leaves: root, after: after}
			r := Apply(reg, &st, next)
			if len(r.Errors) > 0 {
				t.Fatalf("removing %v, signed out after %d calls: %v", removing, after, r.Errors[0])
			}
			stayed := fake.RootAvailable(root)
			fake.Roots[root] = true
			if r := Apply(fake, &st, next); r.Pending > 0 || len(r.Errors) > 0 {
				t.Fatalf("removing %v, signed in again after %d calls: %+v", removing, after, r)
			}
			for _, e := range next {
				if cur, err := fake.Get(e.Root, e.Key, e.Name); !e.List && (err != nil || !cur.Equal(e.Val)) {
					t.Fatalf("signed out after %d calls: %s is missing", after, e.Name)
				}
			}
			RemoveAll(fake, &st)
			if d := fake.Dump(); !sameDump(d, before) || len(st.Records) > 0 {
				t.Fatalf("removing %v, signed out after %d calls, left: %v %v", removing, after, d, st.Records)
			}
			if stayed {
				break
			}
		}
	}
}

func sameDump(a, b map[string]Value) bool {
	if len(a) != len(b) {
		return false
	}
	for k, v := range a {
		if w, ok := b[k]; !ok || !v.Equal(w) {
			return false
		}
	}
	return true
}
