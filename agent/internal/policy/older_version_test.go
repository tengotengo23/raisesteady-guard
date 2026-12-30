package policy

import (
	"encoding/json"
	"fmt"
	"os"
	"slices"
	"sort"
	"strconv"
	"strings"
	"testing"
)

// When an update of Guard on Windows fails, the setup puts the version from
// before back, and that version goes on with the state.json of this one. The
// rules in this file are those of the released 0.7.3, in fewer lines. It drops
// the fields it does not know when it saves.

type record073 struct {
	Root    string `json:"root"`
	Key     string `json:"key"`
	Name    string `json:"name"`
	Val     Value  `json:"val"`
	Prev    *Value `json:"prev,omitempty"`
	List    bool   `json:"list,omitempty"`
	Adopted bool   `json:"adopted,omitempty"`
}

func (r record073) id() string { return entryID(r.Root, r.Key, r.Name, r.List, r.Val) }

type state073 struct {
	Records     []record073 `json:"records"`
	CreatedKeys []KeyRef    `json:"createdKeys"`
}

func must073(err error) {
	if err != nil {
		panic(err)
	}
}

func (st *state073) apply(reg *Fake, want []Entry) {
	wanted := map[string]bool{}
	for _, e := range want {
		wanted[e.id()] = true
		i := slices.IndexFunc(st.Records, func(r record073) bool { return r.id() == e.id() })
		if e.List {
			st.list(reg, i, e)
		} else {
			st.scalar(reg, i, e)
		}
	}
	st.Records = slices.DeleteFunc(st.Records, func(r record073) bool {
		if !wanted[r.id()] {
			r.remove(reg)
			return true
		}
		return false
	})
	sort.SliceStable(st.CreatedKeys, func(i, j int) bool {
		return strings.Count(st.CreatedKeys[i].Key, `\`) > strings.Count(st.CreatedKeys[j].Key, `\`)
	})
	st.CreatedKeys = slices.DeleteFunc(st.CreatedKeys, func(k KeyRef) bool {
		must073(reg.DeleteKeyIfEmpty(k.Root, k.Key))
		return !reg.KeyExists(k.Root, k.Key)
	})
}

func (st *state073) created(reg *Fake, e Entry) {
	for _, k := range policyKeys(e.Key) {
		if !reg.KeyExists(e.Root, k) && !slices.ContainsFunc(st.CreatedKeys, func(c KeyRef) bool { return c.is(e.Root, k) }) {
			st.CreatedKeys = append(st.CreatedKeys, KeyRef{Root: e.Root, Key: k})
		}
	}
}

func (st *state073) scalar(reg *Fake, i int, e Entry) {
	cur, err := reg.Get(e.Root, e.Key, e.Name)
	if err == nil && cur.Equal(e.Val) {
		if i < 0 {
			st.Records = append(st.Records, record073{Root: e.Root, Key: e.Key, Name: e.Name, Val: e.Val, Prev: &cur})
		}
		return // a record that names another value is not put right
	}
	st.created(reg, e)
	must073(reg.Set(e.Root, e.Key, e.Name, e.Val))
	if i >= 0 {
		st.Records[i].Val = e.Val
		return
	}
	r := record073{Root: e.Root, Key: e.Key, Name: e.Name, Val: e.Val}
	if err == nil {
		r.Prev = &cur
	}
	st.Records = append(st.Records, r)
}

func (st *state073) list(reg *Fake, i int, e Entry) {
	if name := find073(reg, e.Root, e.Key, e.Val); name != "" {
		if i >= 0 {
			st.Records[i].Name = name
		} else {
			st.Records = append(st.Records, record073{Root: e.Root, Key: e.Key, Name: name, Val: e.Val, List: true, Adopted: true})
		}
		return
	}
	st.created(reg, e)
	compact073(reg, e.Root, e.Key)
	items, err := numbered(reg, e.Root, e.Key)
	must073(err)
	name := strconv.Itoa(firstFree(items))
	must073(reg.Set(e.Root, e.Key, name, e.Val))
	if i >= 0 {
		st.Records[i].Name, st.Records[i].Adopted = name, false
		return
	}
	st.Records = append(st.Records, record073{Root: e.Root, Key: e.Key, Name: name, Val: e.Val, List: true})
}

// remove takes a value out, or puts the earlier one back, only when it still
// is what the record names.
func (r record073) remove(reg *Fake) {
	if r.List {
		if name := find073(reg, r.Root, r.Key, r.Val); name != "" && !r.Adopted {
			must073(reg.DeleteValue(r.Root, r.Key, name))
			compact073(reg, r.Root, r.Key)
		}
		return
	}
	cur, err := reg.Get(r.Root, r.Key, r.Name)
	switch {
	case err != nil || !cur.Equal(r.Val):
	case r.Prev == nil:
		must073(reg.DeleteValue(r.Root, r.Key, r.Name))
	case !r.Prev.Equal(r.Val):
		must073(reg.Set(r.Root, r.Key, r.Name, *r.Prev))
	}
}

func find073(reg *Fake, root, key string, v Value) string {
	names, _ := reg.ValueNames(root, key)
	for _, n := range names {
		if cur, err := reg.Get(root, key, n); err == nil && cur.Equal(v) {
			return n
		}
	}
	return ""
}

func compact073(reg *Fake, root, key string) {
	items, err := numbered(reg, root, key)
	must073(err)
	for i, it := range items {
		if it.n != i+1 {
			must073(reg.Set(root, key, strconv.Itoa(i+1), it.v))
			must073(reg.DeleteValue(root, key, strconv.Itoa(it.n)))
		}
	}
}

// older lets 0.7.3 work with the same registry and the same state.json.
func (s *sim) older(want []Entry) {
	var st state073
	must073(json.Unmarshal(s.saved, &st))
	st.apply(s.reg.Fake, want)
	s.saved, _ = json.Marshal(&st)
	s.reg.disk = s.reg.Fake.clone()
}

// rollback is a computer with 0.7.3 and settings of somebody else, and the
// check that an update that failed leaves no trace on it.
type rollback struct {
	*sim
	want, next []Entry // what 0.7.3 and this version set
	other      []Entry // what this version sets after a change of settings
	before     map[string]string
	keys       int
}

// updates calls f for updates between any two settings of a family.
func updates(t *testing.T, f func(t *testing.T, r *rollback)) {
	mem, all := steps(t)
	for _, p := range [][3]int{{0, 1, 2}, {1, 0, 2}, {0, 2, 1}, {2, 0, 1}} {
		t.Run(fmt.Sprint(p), func(t *testing.T) {
			t.Parallel()
			f(t, newRollback(t, mem, all[p[0]], all[p[1]], all[p[2]]))
		})
	}
}

func newRollback(t *testing.T, mem Memory, want, next, other []Entry) *rollback {
	r := &rollback{want: want, next: next, other: other}
	r.sim = newSim(mem, func(f *Fake) {
		others(want)(f)
		// Without a gap in the list of somebody else.
		compact073(f, RootForSID(sidA), chromeKey+`\ExtensionInstallAllowlist`)
	})
	r.before, r.keys = content(r.reg.Fake), r.reg.KeyCount()
	r.older(r.want)
	if s := r.copy(); s.stands(r.want) != "" {
		t.Fatal("0.7.3 did not set its values: ", s.stands(r.want))
	} else if s.older(nil); r.trace(s) != "" {
		t.Fatal("0.7.3 without an update leaves:\n\t", r.trace(s))
	}
	return r
}

// trace says what differs from the computer before Guard.
func (r *rollback) trace(s *sim) string {
	d := diff(content(s.reg.Fake), r.before)
	if d == "" && s.reg.KeyCount() != r.keys {
		return "keys are left or missing"
	}
	return d
}

// check goes on after a failed update: 0.7.3 comes back, and then it is
// removed, or the update is tried again and this version is removed.
func (r *rollback) check(s *sim) string {
	s.older(r.want)
	if m := s.stands(r.want); m != "" {
		return "0.7.3 is back without its value " + m
	}
	again := s.copy()
	s.older(nil)
	if d := r.trace(s); d != "" {
		return "after the removal of 0.7.3:\n\t" + d
	}
	again.apply(r.next)
	if m := again.stands(r.next); m != "" {
		return "the second update did not set " + m
	}
	again.apply(nil)
	if d := r.trace(again); d != "" {
		return "after a second update and the removal:\n\t" + d
	}
	return ""
}

// news counts the values that the update changes.
func (r *rollback) news() (n int) {
	for _, e := range r.next {
		if (&sim{reg: r.reg}).stands([]Entry{e}) != "" {
			n++
		}
	}
	return n
}

func TestOlderVersionAfterAnUpdateThatWasBrokenOff(t *testing.T) {
	updates(t, func(t *testing.T, r *rollback) {
		n, bad, first := 0, 0, ""
		for failed := true; failed; n++ {
			s := r.copy()
			failed = s.cut(r.next, n, false)
			if d := r.check(s); d != "" {
				if bad++; bad == 1 {
					first = fmt.Sprintf("ended before change %d, %s", n, d)
				}
			}
		}
		if news := r.news(); news < 5 || n <= news {
			t.Fatalf("%d moments for %d new values: the update did not do its work", n, news)
		}
		if bad > 0 {
			t.Fatalf("%d of %d cases leave a trace; the first: %s", bad, n, first)
		}
	})
}

func TestOlderVersionAfterAValueThatCouldNotBeSet(t *testing.T) {
	updates(t, func(t *testing.T, r *rollback) {
		refused, bad, first := 0, 0, ""
		for _, e := range slices.Concat(r.next, r.other) {
			if e.List {
				continue
			}
			place := e.Root + `\` + e.Key + `\` + e.Name
			for _, wishes := range [][][]Entry{{r.next}, {r.next, r.next}, {r.next, r.other}, {r.other, r.next}} {
				s := r.copy()
				s.reg.Fail = map[string]error{place: os.ErrPermission}
				for _, w := range wishes {
					refused += len(s.apply(w).Errors)
				}
				s.reg.Fail = nil
				if d := r.check(s); d != "" {
					if bad++; bad == 1 {
						first = place + ": " + d
					}
				}
			}
		}
		if news := r.news(); refused < news {
			t.Fatalf("%d refusals for %d new values", refused, news)
		}
		if bad > 0 {
			t.Fatalf("%d cases leave a trace; the first: %s", bad, first)
		}
	})
}
