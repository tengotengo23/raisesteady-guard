package policy

import (
	"encoding/json"
	"errors"
	"fmt"
	"maps"
	"math/rand"
	"slices"
	"strconv"
	"strings"
	"testing"

	"raisesteady-guard/agent/internal/core"
)

// winReg is a registry like the one of Windows: programs see a change at
// once, the disk sees it with Sync or some time later. The power can fail
// before any change.
type winReg struct {
	*Fake
	disk   *Fake // what is on the disk for certain
	left   int   // changes until the power fails; negative = it does not
	noSync error
}

type powerOff struct{}

func (f *Fake) clone() *Fake {
	c := NewFake()
	maps.Copy(c.Roots, f.Roots)
	maps.Copy(c.names, f.names)
	for k, vals := range f.keys {
		c.keys[k] = maps.Clone(vals)
	}
	return c
}

func (r *winReg) step() {
	if r.left == 0 {
		panic(powerOff{})
	}
	r.left--
}

func (r *winReg) Set(root, key, name string, v Value) error {
	r.step()
	return r.Fake.Set(root, key, name, v)
}

func (r *winReg) DeleteValue(root, key, name string) error {
	r.step()
	return r.Fake.DeleteValue(root, key, name)
}

func (r *winReg) DeleteKeyIfEmpty(root, key string) error {
	r.step()
	return r.Fake.DeleteKeyIfEmpty(root, key)
}

func (r *winReg) Sync(string) error {
	r.step()
	if r.noSync != nil {
		return r.noSync
	}
	r.disk = r.Fake.clone()
	return nil
}

// sim is a computer with that registry and with state.json.
type sim struct {
	reg   *winReg
	saved []byte
	mem   Memory
}

func newSim(mem Memory, others func(*Fake)) *sim {
	reg := &winReg{Fake: NewFake(RootForSID(sidA)), left: -1}
	others(reg.Fake)
	reg.disk = reg.Fake.clone()
	return &sim{reg: reg, saved: []byte("{}"), mem: mem}
}

func (s *sim) copy() *sim {
	c := &sim{saved: s.saved, mem: s.mem}
	c.reg = &winReg{Fake: s.reg.Fake.clone(), disk: s.reg.disk.clone(), left: -1}
	return c
}

func (s *sim) state() (st State) {
	if err := json.Unmarshal(s.saved, &st); err != nil {
		panic(err)
	}
	return st
}

func (s *sim) apply(want []Entry) Result {
	st := s.state()
	save := func() error {
		s.reg.step()
		s.saved, _ = json.Marshal(&st)
		return nil
	}
	mem := s.mem
	mem.Save = save
	res := ApplyWith(s.reg, &st, want, mem)
	_ = save()
	return res
}

// cut lets the power fail before change n and starts the computer again. What
// was not on the disk for certain is lost or not. It answers false when the
// work was done before.
func (s *sim) cut(want []Entry, n int, lose bool) (failed bool) {
	defer func() {
		if e := recover(); e != nil {
			if _, ok := e.(powerOff); !ok {
				panic(e)
			}
			failed = true
		}
		s.reg.left = -1
		if failed && lose {
			s.reg.Fake = s.reg.disk.clone()
		} else if failed {
			s.reg.disk = s.reg.Fake.clone()
		}
	}()
	s.reg.left = n
	s.apply(want)
	return false
}

// content is what the browsers see: lists by the order of their items.
func content(f *Fake) map[string]string {
	out := map[string]string{}
	lists := map[string][]string{}
	for k, v := range f.Dump() {
		key, name := k[:strings.LastIndex(k, `\`)], k[strings.LastIndex(k, `\`)+1:]
		if n, err := strconv.Atoi(name); err == nil && slices.Contains(listKeys, lastPart(key)) {
			lists[strings.ToLower(key)] = append(lists[strings.ToLower(key)], fmt.Sprintf("%06d %s", n, v.S))
			continue
		}
		out[strings.ToLower(k)] = fmt.Sprintf("%d %s %d", v.Kind, v.S, v.D)
	}
	for key, items := range lists {
		slices.Sort(items)
		for i := range items {
			items[i] = items[i][7:]
		}
		out[key] = strings.Join(items, " | ")
	}
	return out
}

func diff(got, want map[string]string) string {
	var out []string
	for k, v := range want {
		if got[k] != v {
			out = append(out, fmt.Sprintf("%s = %.60q, want %.60q", k, got[k], v))
		}
	}
	for k, v := range got {
		if _, ok := want[k]; !ok {
			out = append(out, fmt.Sprintf("%s = %.60q is left", k, v))
		}
	}
	slices.Sort(out)
	return strings.Join(out[:min(len(out), 4)], "\n\t")
}

// stands checks that every wanted value is in the registry.
func (s *sim) stands(want []Entry) string {
	for _, e := range want {
		if e.List {
			items, err := numbered(s.reg, e.Root, e.Key)
			if at := position(items, e.Val, ""); err != nil || at < 0 || firstFree(items) <= len(items) {
				return fmt.Sprintf("%s: %v without %.40q", e.Key, items, e.Val.S)
			}
		} else if v, err := s.reg.Get(e.Root, e.Key, e.Name); err != nil || !v.Equal(e.Val) {
			return fmt.Sprintf(`%s\%s = %.40v (%v)`, e.Key, e.Name, v, err)
		}
	}
	return ""
}

// steps are the settings a family goes through: an age, the next age, without
// the family DNS filter, removal.
func steps(t *testing.T) (mem Memory, all [][]Entry) {
	d := testData(t)
	two := []Browser{Browsers[0], Browsers[3]}
	for _, s := range []struct {
		band  string
		noDNS bool
	}{{"9-12", false}, {"13-15", false}, {"13-15", true}} {
		cfg := testCfg(d, s.band)
		cfg.Accounts[0].Settings.FamilyDNSOff = s.noDNS
		all = append(all, Build(Inputs{Cfg: cfg, Data: d, Browsers: two}, targetsFor(cfg)))
	}
	cfg := testCfg(d, "9-12")
	mem.IDs = []string{cfg.ExtIDs.ChromiumDevID, cfg.ExtIDs.FirefoxID}
	mem.Could = func() []Entry {
		var ts []Target
		for _, b := range d.Bands.List {
			for _, l := range []string{"en", "ka", "ru"} {
				ts = append(ts, Target{Root: "HKLM", Account: core.Account{SID: core.AllSID, Settings: core.SettingsForBand(b)}, Lang: l})
			}
		}
		return Build(Inputs{Cfg: cfg, Data: d, Browsers: two}, ts)
	}
	return mem, append(all, nil)
}

// others is what somebody else had set before Guard came.
func others(want []Entry) func(*Fake) {
	return func(f *Fake) {
		root := RootForSID(sidA)
		allow, pass := chromeKey+`\ExtensionInstallAllowlist`, firefoxKey+`\PasswordManagerExceptions`
		for _, v := range []Entry{
			{Key: chromeKey, Name: "HomepageLocation", Val: Str("https://school.example")},
			{Key: chromeKey, Name: "IncognitoModeAvailability", Val: DW(0)},
			{Key: chromeKey, Name: "DnsOverHttpsMode", Val: Str("automatic")},
			{Key: chromeKey, Name: "DnsOverHttpsTemplates", Val: Str("https://dns.example/dns-query")},
			{Key: forceList, Name: "1", Val: Str("other;https://one.example")},
			{Key: forceList, Name: "2", Val: Str("more;https://two.example")},
			{Key: allow, Name: "1", Val: Str("twice")}, // a repeated item and a gap
			{Key: allow, Name: "2", Val: Str("twice")},
			{Key: allow, Name: "5", Val: Str("late")},
			{Key: firefoxKey, Name: "DisablePocket", Val: DW(1)},
			{Key: firefoxKey + `\DNSOverHTTPS`, Name: "ProviderURL", Val: Str("https://dns.example/dns-query")},
			{Key: firefoxKey + `\DNSOverHTTPS`, Name: "Locked", Val: DW(0)},
			{Key: pass, Name: "1", Val: Str("https://bank.example")},
		} {
			_ = f.Set(root, v.Key, v.Name, v.Val)
		}
		// Two values that somebody else set exactly as Guard would.
		n := 0
		for _, e := range want {
			if _, err := f.Get(e.Root, e.Key, e.Name); !e.List && err != nil && e.Val.Kind == DWord && n < 2 {
				_ = f.Set(e.Root, e.Key, e.Name, e.Val)
				n++
			}
		}
	}
}

// The power fails once, before any change of any step. Whatever happens next
// (the same settings again, the next ones, or removal at once), the wanted
// values stand, and after removal everything is as it was before Guard.
func TestRegistryAfterAPowerCut(t *testing.T) {
	t.Parallel()
	mem, all := steps(t)
	start := newSim(mem, others(all[0]))
	before, keys := content(start.reg.Fake), start.reg.KeyCount()
	cuts := 0
	for i, want := range all {
		for _, lose := range []bool{false, true} {
			for n := 0; ; n++ {
				hit := start.copy()
				failed := hit.cut(want, n, lose)
				for _, next := range []int{i, i + 1, len(all) - 1} {
					if next >= len(all) {
						continue
					}
					s := hit.copy()
					for _, w := range all[next:] {
						if r := s.apply(w); len(r.Errors) > 0 {
							t.Fatalf("step %d, cut before change %d (lost: %v): %v", i, n, lose, r.Errors)
						}
						if bad := s.stands(w); bad != "" {
							t.Fatalf("step %d, cut before change %d (lost: %v): %s", i, n, lose, bad)
						}
					}
					if d := diff(content(s.reg.Fake), before); d != "" {
						t.Fatalf("step %d, cut before change %d (lost: %v), went on with step %d: after removal\n\t%s", i, n, lose, next, d)
					}
					if st := s.state(); len(st.Records)+len(st.CreatedKeys)+len(st.Moving) > 0 || s.reg.KeyCount() != keys {
						t.Fatalf("step %d, cut before change %d (lost: %v): records %d, keys %d, was %d", i, n, lose, len(st.Records), s.reg.KeyCount(), keys)
					}
				}
				if !failed {
					break
				}
				cuts++
			}
		}
		if r := start.apply(want); len(r.Errors) > 0 {
			t.Fatal(r.Errors)
		}
	}
	t.Logf("%d power cuts", cuts)
}

// Many power cuts in a row, any order of settings, and an administrator who
// changes things in between: what somebody else did last is there at the end.
func TestRegistryAfterManyPowerCuts(t *testing.T) {
	t.Parallel()
	const groups = 8
	for g := range int64(groups) {
		t.Run(strconv.Itoa(int(g)), func(t *testing.T) {
			t.Parallel()
			for seed := g; seed < 400; seed += groups {
				manyPowerCuts(t, seed)
			}
		})
	}
}

func manyPowerCuts(t *testing.T, seed int64) {
	mem, all := steps(t)
	first := newSim(mem, others(all[0]))
	allow := chromeKey + `\ExtensionInstallAllowlist`
	root := RootForSID(sidA)
	rnd := rand.New(rand.NewSource(seed))
	s := first.copy()
	theirs := first.reg.Fake.clone()
	var story []string
	tell := func(f string, a ...any) { story = append(story, fmt.Sprintf(f, a...)) }
	for range 12 {
		i := rnd.Intn(len(all))
		n, lose := rnd.Intn(120), rnd.Intn(2) == 0
		if s.cut(all[i], n, lose) {
			tell("step %d cut before %d (lost: %v)", i, n, lose)
		} else {
			tell("step %d", i)
		}
		if rnd.Intn(3) > 0 {
			continue
		}
		// The administrator: a value of any kind that Guard writes too.
		// Settings of Guard's own extension are nobody else's.
		e := all[0][rnd.Intn(len(all[0]))]
		if strings.Contains(e.Key, `\3rdparty\`) {
			continue
		}
		if e.List {
			item := Str(fmt.Sprintf("admin%d", len(story)))
			for _, f := range []*Fake{s.reg.Fake, theirs} {
				items, _ := numbered(f, root, allow)
				_ = f.Set(root, allow, strconv.Itoa(items[len(items)-1].n+1), item)
			}
			tell("list item %s", item.S)
		} else if v := Str(fmt.Sprintf("admin%d", len(story))); rnd.Intn(2) == 0 {
			_ = s.reg.Fake.Set(root, e.Key, e.Name, v)
			_ = theirs.Set(root, e.Key, e.Name, v)
			tell("%s = %s", e.Name, v.S)
		} else if cur, err := s.reg.Fake.Get(root, e.Key, e.Name); err == nil {
			// Taken out, but only seen as such where Guard has its value.
			if !cur.Equal(e.Val) {
				continue
			}
			_ = s.reg.Fake.DeleteValue(root, e.Key, e.Name)
			_ = theirs.DeleteValue(root, e.Key, e.Name)
			tell("%s taken out", e.Name)
			s.reg.disk = s.reg.Fake.clone()
			s.apply(all[0]) // Guard looks once while it is gone
		}
		s.reg.disk = s.reg.Fake.clone()
	}
	if r := s.apply(all[1]); len(r.Errors) > 0 || s.stands(all[1]) != "" {
		t.Fatalf("seed %d: %v %s\n%s", seed, r.Errors, s.stands(all[1]), strings.Join(story, "\n"))
	}
	s.apply(nil)
	if d := diff(content(s.reg.Fake), content(theirs)); d != "" {
		t.Fatalf("seed %d: after removal\n\t%s\n%s", seed, d, strings.Join(story, "\n"))
	}
	if st := s.state(); len(st.Records)+len(st.Moving) > 0 {
		t.Fatalf("seed %d: records left: %+v", seed, st)
	}
}

// Without a saved plan nothing new may be written: after a power cut nobody
// would know that it is Guard's.
func TestNothingNewWithoutASavedPlan(t *testing.T) {
	t.Parallel()
	mem, all := steps(t)
	s := newSim(mem, others(all[0]))
	before := content(s.reg.Fake)
	st := State{}
	full := errors.New("no space left on device")
	mem.Save = func() error { return full }
	r := ApplyWith(s.reg, &st, all[0], mem)
	if len(r.Errors) != 1 || !strings.Contains(r.Errors[0], "save state") || r.Written > 0 {
		t.Errorf("%+v", r)
	}
	if d := diff(content(s.reg.Fake), before); d != "" {
		t.Errorf("written without a record:\n\t%s", d)
	}
	mem.Save = func() error { return nil }
	if r = ApplyWith(s.reg, &st, all[0], mem); len(r.Errors) > 0 || s.stands(all[0]) != "" {
		t.Errorf("with space again: %+v %s", r, s.stands(all[0]))
	}
	// Removal goes on even when the state cannot be saved.
	mem.Save = func() error { return full }
	if r = ApplyWith(s.reg, &st, nil, mem); len(r.Errors) > 0 || diff(content(s.reg.Fake), before) != "" {
		t.Errorf("removal on a full disk: %+v\n\t%s", r, diff(content(s.reg.Fake), before))
	}
}

// While the registry does not reach the disk, the records stay. Removal never
// waits for that.
func TestRecordsWaitForTheDisk(t *testing.T) {
	t.Parallel()
	mem, all := steps(t)
	s := newSim(mem, others(all[0]))
	before := content(s.reg.Fake)
	s.apply(all[0])
	records := len(s.state().Records)
	s.reg.noSync = errors.New("the disk is not ready")
	if r := s.apply(all[2]); len(r.Errors) > 0 || len(r.Notes) == 0 || s.stands(all[2]) != "" {
		t.Errorf("%+v %s", r, s.stands(all[2]))
	}
	if n := len(s.state().Records); n < records {
		t.Errorf("%d records of %d are left although the disk may still hold the old values", n, records)
	}
	s.reg.Fake = s.reg.disk.clone() // power cut: the disk has the first settings
	if r := s.apply(nil); len(r.Errors) > 0 || len(s.state().Records) > 0 {
		t.Errorf("removal: %+v, records %d", r, len(s.state().Records))
	}
	if d := diff(content(s.reg.Fake), before); d != "" {
		t.Errorf("after removal\n\t%s", d)
	}
}

// Older versions remembered an earlier value of an unusual type only by the
// number of its type. It cannot come back, but Guard's value has to go.
func TestEarlierValueThatWasNotSaved(t *testing.T) {
	t.Parallel()
	reg := NewFake()
	_ = reg.Set("HKLM", chromeKey, "HomepageLocation", Str("guard"))
	st := State{Records: []Record{{Root: "HKLM", Key: chromeKey, Name: "HomepageLocation", Val: Str("guard"), Prev: &Value{Kind: Raw + 2}}}}
	r := RemoveAll(reg, &st)
	if len(r.Errors) > 0 || len(r.Notes) != 1 || !strings.Contains(r.Notes[0], "HomepageLocation") || len(st.Records) > 0 || len(reg.Dump()) > 0 {
		t.Errorf("%+v, left %v, records %v", r, reg.Dump(), st.Records)
	}
}

// Without its record, a DNS setting equal to Guard's may be anybody's. All of
// it together waits for an administrator; a part of it is somebody else's.
func TestDNSWithoutARecord(t *testing.T) {
	t.Parallel()
	mem, all := steps(t)
	mem.Roots = []string{RootForSID(sidA)}
	for _, part := range []bool{false, true} {
		s := newSim(mem, func(*Fake) {})
		s.apply(all[0])
		if part {
			_ = s.reg.Fake.DeleteValue(RootForSID(sidA), firefoxKey+`\DNSOverHTTPS`, "Locked")
			_ = s.reg.Fake.DeleteValue(RootForSID(sidA), chromeKey, "DnsOverHttpsTemplates")
		}
		dns := map[string]string{}
		for k, v := range content(s.reg.Fake) {
			if strings.Contains(k, "dnsoverhttps") {
				dns[k] = v
			}
		}
		s.saved = []byte("{}")
		r := s.apply(all[2]) // without the filter
		if len(r.Errors) > 0 || s.stands(all[2]) != "" {
			t.Fatalf("%+v %s", r, s.stands(all[2]))
		}
		unsure := 0
		for _, rec := range s.state().Records {
			if rec.Unsure {
				unsure++
			}
		}
		if want := map[bool]int{false: len(dns)}[part]; unsure != want {
			t.Errorf("part %v: %d values wait for an administrator, want %d", part, unsure, want)
		}
		r = s.apply(nil)
		if d := diff(content(s.reg.Fake), dns); d != "" || len(r.Errors) > 0 {
			t.Errorf("part %v: after removal %+v\n\t%s", part, r, d)
		}
		if named := len(r.Notes) > 0 && strings.Contains(strings.Join(r.Notes, "\n"), "stays: it may have been set by somebody else"); named == part {
			t.Errorf("part %v: notes %q", part, r.Notes)
		}
	}
}
