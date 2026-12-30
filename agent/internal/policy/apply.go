package policy

import (
	"errors"
	"fmt"
	"maps"
	"slices"
	"strconv"
	"strings"
)

// Entry is one desired registry value. For a list policy (List true), Key is
// the list key, the value name is chosen at apply time ("1", "2", ...) and Val
// is the item; other items in the same list are kept.
type Entry struct {
	Root string
	Key  string
	Name string
	Val  Value
	List bool
}

// Record is one value the agent wrote or is about to write (kept in
// state.json). It is saved before the registry changes, so that a power cut
// never leaves a value of ours behind that nobody remembers.
type Record struct {
	Root string `json:"root"`
	Key  string `json:"key"`
	Name string `json:"name"`
	// Val is what we set last. When an update fails and the version from
	// before comes back, that version takes a value out only when it equals
	// Val: a value that is only planned must not stand here.
	Val Value `json:"val"`
	// Next is what we are about to set in place of Val.
	Next *Value `json:"next,omitempty"`
	// Old holds our own earlier values: after a power cut one of them can
	// come back, until Val is on the disk for certain.
	Old []Value `json:"old,omitempty"`
	// Prev is what somebody else set last under this name; removal puts it
	// back. When it equals Val, the value is not ours and stays.
	Prev *Value `json:"prev,omitempty"`
	List bool   `json:"list,omitempty"`
	// Adopted marks a list item that existed before us: never removed.
	Adopted bool `json:"adopted,omitempty"`
	// Unsure marks a value that is the same as ours although nothing shows
	// who set it. It stays until an administrator decides. Prev equals Val
	// here, so an older version leaves it alone too.
	Unsure bool `json:"unsure,omitempty"`

	unsaved bool // the saved state does not know this yet
}

// KeyRef is a registry key the agent created.
type KeyRef struct {
	Root string `json:"root"`
	Key  string `json:"key"`
}

func (k KeyRef) is(root, key string) bool {
	return strings.EqualFold(k.Root, root) && strings.EqualFold(k.Key, key)
}

// Move is a list that is being renumbered, with its items as they were before:
// a power cut can leave one of them there twice, under its old and its new
// number.
type Move struct {
	KeyRef
	Items []Value `json:"items"`
}

// State is what the agent remembers about its own writes.
type State struct {
	Records     []Record `json:"records"`
	CreatedKeys []KeyRef `json:"createdKeys"`
	Moving      []Move   `json:"moving,omitempty"`

	unsaved bool // the saved state does not know the keys or lists yet
}

// Left counts the records of values that Guard still has to take out. Values
// that only an administrator can decide about are not among them.
func (st *State) Left() int {
	n := 0
	for i := range st.Records {
		if !st.Records[i].Unsure {
			n++
		}
	}
	return n
}

// Memory is what Apply needs from the agent besides the state itself. The zero
// value does without: plans then count as saved, and lost records stay lost.
type Memory struct {
	// Save writes the state to the disk.
	Save func() error
	// Roots are places Guard may have written to, besides those in the state.
	Roots []string
	// IDs are the ids of Guard's extension in all stores.
	IDs []string
	// Could returns every value this version may write in any setting. It is
	// asked only when a value without a record has to be recognised.
	Could func() []Entry
}

// Result counts what one Apply did.
type Result struct {
	Written   int      `json:"written"`
	Unchanged int      `json:"unchanged"`
	Removed   int      `json:"removed"`
	Pending   int      `json:"pending"` // entries for roots that are not loaded
	Errors    []string `json:"errors,omitempty"`
	// Notes say what else happened, for the log: names, never values.
	Notes []string `json:"notes,omitempty"`
}

func entryID(root, key, name string, list bool, val Value) string {
	if list {
		return strings.ToLower(root+"|"+key) + "|#" + val.S
	}
	return strings.ToLower(root + "|" + key + "|" + name)
}

func (r Record) id() string { return entryID(r.Root, r.Key, r.Name, r.List, r.Val) }
func (e Entry) id() string  { return entryID(e.Root, e.Key, e.Name, e.List, e.Val) }

// policiesRoot is the boundary below which the agent may create and delete keys.
const policiesRoot = `software\policies\`

// policyKeys returns the key and its parents down from Software\Policies\<Vendor>.
func policyKeys(key string) []string {
	var out []string
	parts := strings.Split(strings.Trim(key, `\`), `\`)
	for i := 3; i <= len(parts); i++ {
		p := strings.Join(parts[:i], `\`)
		if strings.HasPrefix(strings.ToLower(p)+`\`, policiesRoot) {
			out = append(out, p)
		}
	}
	return out
}

// created notes a key as one that Guard made: it goes when it is empty.
func (st *State) created(root, key string) {
	if slices.ContainsFunc(st.CreatedKeys, func(k KeyRef) bool { return k.is(root, key) }) {
		return
	}
	st.CreatedKeys = append(st.CreatedKeys, KeyRef{Root: root, Key: key})
	st.unsaved = true
}

// run is one Apply.
type run struct {
	reg     Registry
	st      *State
	mem     Memory
	res     Result
	removal bool               // nothing is wanted any more
	index   map[string]int     // id of a record -> its place in st.Records
	roots   map[string]bool    // roots asked for -> available
	right   map[int]bool       // records whose value stands in the registry
	done    map[int]bool       // records that are not needed any more
	moved   map[string]bool    // lists that are in order again
	changed map[string]bool    // roots to write to the disk
	could   map[string][]Value // from Memory.Could, by place
}

// job is one entry that needs a change.
type job struct {
	e      Entry
	record int
	only   bool // the item is there, only its list has a gap before it
}

// Apply brings the registry to the desired entries: it writes only values that
// differ, records what it wrote, and removes or restores its own earlier
// values that are no longer desired. Roots that are not loaded are left alone
// (their records are kept for later).
func Apply(reg Registry, st *State, desired []Entry) Result {
	return ApplyWith(reg, st, desired, Memory{})
}

// RemoveAll removes or restores every value the agent wrote on available roots.
func RemoveAll(reg Registry, st *State) Result { return Apply(reg, st, nil) }

// ApplyWith is Apply for a registry that others write to as well and that
// reaches the disk later than the state does (Windows). It works like a
// journal: plan every change, save the plan, change the registry, wait until
// the registry is on the disk, and only then forget what is no longer needed.
// The caller saves the state once more afterwards.
func ApplyWith(reg Registry, st *State, desired []Entry, mem Memory) Result {
	files := reg
	if a, ok := reg.(Alias); ok {
		files = a.Registry
	}
	if f, ok := files.(*FileRegistry); ok {
		// Only Guard writes this registry, and it keeps itself safe.
		f.claim(st)
		mem = Memory{}
	}
	r := &run{
		reg: reg, st: st, mem: mem, removal: len(desired) == 0,
		index: map[string]int{}, roots: map[string]bool{}, right: map[int]bool{}, done: map[int]bool{},
		moved: map[string]bool{}, changed: map[string]bool{},
	}
	for i := range st.Records {
		r.index[st.Records[i].id()] = i
	}
	r.reclaim(desired)
	want := map[string]bool{}
	var jobs []job
	for _, e := range desired {
		id := e.id()
		if want[id] {
			r.res.Unchanged++
			continue
		}
		want[id] = true
		if !r.available(e.Root) {
			r.res.Pending++
			continue
		}
		plan := r.planScalar
		if e.List {
			plan = r.planList
		}
		if j, ok := plan(e); ok {
			jobs = append(jobs, j)
		}
	}
	r.keep()
	for _, m := range slices.Clone(st.Moving) {
		if !r.available(m.Root) {
			continue
		}
		if err := r.renumber(m.Root, m.Key); err != nil {
			r.fail(`compact %s\%s: %v`, m.Root, m.Key, err)
		}
	}
	for _, j := range jobs {
		r.write(j)
	}
	r.takeOut(want)
	r.removeKeys()
	r.forget()
	return r.res
}

func (r *run) note(format string, args ...any) {
	r.res.Notes = append(r.res.Notes, fmt.Sprintf(format, args...))
}

func (r *run) fail(format string, args ...any) {
	if s := fmt.Sprintf(format, args...); !slices.Contains(r.res.Errors, s) {
		r.res.Errors = append(r.res.Errors, s)
	}
}

func (r *run) available(root string) bool {
	ok, asked := r.roots[root]
	if !asked {
		ok = r.reg.RootAvailable(root)
		r.roots[root] = ok
	}
	return ok
}

// signedOut asks again when something was not found: an account can sign out
// at any moment, and a hive that is gone says nothing about its values.
func (r *run) signedOut(root string) bool {
	if r.reg.RootAvailable(root) {
		return false
	}
	r.roots[root] = false
	return true
}

func (r *run) add(rec Record) int {
	r.st.Records = append(r.st.Records, rec)
	i := len(r.st.Records) - 1
	r.index[rec.id()] = i
	return i
}

// newKeys notes the keys that a value needs and that do not exist yet.
func (r *run) newKeys(root, key string) {
	for _, k := range policyKeys(key) {
		if !r.reg.KeyExists(root, k) {
			r.st.created(root, k)
		}
	}
}

// mine reports whether a value found under the name of a record is Guard's.
func (r *run) mine(rec *Record, cur Value) bool {
	return cur.Equal(rec.Val) || rec.Next != nil && cur.Equal(*rec.Next) ||
		slices.ContainsFunc(rec.Old, cur.Equal) || r.known(rec.Key, rec.Name, cur)
}

// past keeps a value of ours that can come back after a power cut.
func (rec *Record) past(v Value) {
	if !slices.ContainsFunc(rec.Old, v.Equal) {
		rec.Old = append(rec.Old, v)
	}
}

// stands notes that a value of ours is in the registry now.
func (rec *Record) stands(v Value) {
	if !rec.Val.Equal(v) {
		rec.past(rec.Val)
		rec.Val = v
	}
	rec.Next = nil
}

func (r *run) planScalar(e Entry) (job, bool) {
	cur, err := r.reg.Get(e.Root, e.Key, e.Name)
	there := err == nil
	i, recorded := r.index[e.id()]
	if errors.Is(err, ErrNotFound) {
		if r.signedOut(e.Root) {
			r.res.Pending++
			return job{}, false
		}
	} else if err != nil && !recorded {
		// Writing now would lose what stands there.
		r.fail(`read %s\%s\%s: %v`, e.Root, e.Key, e.Name, err)
		return job{}, false
	}
	if !recorded {
		rec := Record{Root: e.Root, Key: e.Key, Name: e.Name, Val: e.Val}
		if there {
			rec.Prev = &cur
		}
		if there && cur.Equal(e.Val) {
			// Already set to our value by someone else: remember it, and
			// on removal leave it as it was (Prev equals Val).
			r.add(rec)
			r.res.Unchanged++
			return job{}, false
		}
		rec.unsaved = true
		r.newKeys(e.Root, e.Key)
		return job{e: e, record: r.add(rec)}, true
	}
	rec := &r.st.Records[i]
	if rec.Unsure && !(there && cur.Equal(rec.Val)) {
		rec.Unsure, rec.unsaved = false, true // changed since: nothing to ask any more
	}
	if rec.Next != nil && !rec.Next.Equal(e.Val) {
		rec.past(*rec.Next) // planned earlier and not wanted any more
		rec.Next, rec.unsaved = nil, true
	}
	switch {
	case rec.Val.Equal(e.Val):
	case there && cur.Equal(e.Val):
		rec.stands(e.Val)
		rec.Unsure, rec.unsaved = false, true
	case rec.Next == nil:
		rec.Next, rec.Unsure, rec.unsaved = &e.Val, false, true
	}
	switch {
	case there && cur.Equal(e.Val):
		r.right[i] = true
		if len(rec.Old) > 0 {
			r.changed[e.Root] = true
		}
		r.res.Unchanged++
		return job{}, false
	case !there && err != nil && !errors.Is(err, ErrNotFound):
		// Not readable: our value goes there again.
	case !there:
		// Somebody took it out: then nothing is what removal leaves behind.
		if rec.Prev != nil {
			rec.Prev, rec.unsaved = nil, true
		}
	case rec.Prev != nil && cur.Equal(*rec.Prev), r.mine(rec, cur):
	default:
		// Somebody else set another value since: that is what they want back.
		rec.Prev, rec.unsaved = &cur, true
		r.note(`%s\%s\%s was changed by another program or an administrator; that value comes back when Guard is removed`, e.Root, e.Key, e.Name)
	}
	r.newKeys(e.Root, e.Key)
	return job{e: e, record: i}, true
}

func (r *run) planList(e Entry) (job, bool) {
	items, err := numbered(r.reg, e.Root, e.Key)
	if err != nil {
		r.fail(`read %s\%s: %v`, e.Root, e.Key, err)
		return job{}, false
	}
	i, recorded := r.index[e.id()]
	last := ""
	if recorded {
		last = r.st.Records[i].Name
	}
	if at := position(items, e.Val, last); at >= 0 {
		name := strconv.Itoa(items[at].n)
		if recorded {
			r.st.Records[i].Name = name
		} else {
			i = r.add(Record{Root: e.Root, Key: e.Key, Name: name, Val: e.Val, List: true, Adopted: true})
		}
		if items[at].n == at+1 {
			r.res.Unchanged++
			return job{}, false
		}
		// A number before it is missing: Firefox reads a list only when it
		// starts with 1.
		return job{e: e, record: i, only: true}, true
	}
	if r.signedOut(e.Root) {
		r.res.Pending++
		return job{}, false
	}
	r.newKeys(e.Root, e.Key)
	if !recorded {
		return job{e: e, record: r.add(Record{Root: e.Root, Key: e.Key, Val: e.Val, List: true, unsaved: true})}, true
	}
	if rec := &r.st.Records[i]; rec.Adopted {
		rec.Adopted, rec.unsaved = false, true
	}
	return job{e: e, record: i}, true
}

// keep saves what the saved state does not know yet. When that fails, values
// that need a new record are not written; repairs of known ones go on.
func (r *run) keep() {
	if !r.st.unsaved && !slices.ContainsFunc(r.st.Records, func(rec Record) bool { return rec.unsaved }) {
		return
	}
	if r.mem.Save != nil {
		if err := r.mem.Save(); err != nil {
			if r.removal {
				r.note("save state: %v", err)
			} else {
				r.fail("save state: %v", err)
			}
			return
		}
	}
	r.st.unsaved = false
	for i := range r.st.Records {
		r.st.Records[i].unsaved = false
	}
}

func (r *run) write(j job) {
	e, rec := j.e, &r.st.Records[j.record]
	if rec.unsaved {
		return // "save state" says why
	}
	if !r.available(e.Root) {
		r.res.Pending++
		return
	}
	name := e.Name
	if e.List {
		if err := r.renumber(e.Root, e.Key); err != nil {
			r.fail(`compact %s\%s: %v`, e.Root, e.Key, err)
			if j.only {
				return
			}
		} else if j.only {
			r.res.Written++
			return
		}
		items, err := numbered(r.reg, e.Root, e.Key)
		if err != nil {
			r.fail(`read %s\%s: %v`, e.Root, e.Key, err)
			return
		}
		name = strconv.Itoa(firstFree(items))
	}
	r.changed[e.Root] = true
	if err := r.reg.Set(e.Root, e.Key, name, e.Val); err != nil {
		if r.signedOut(e.Root) {
			r.res.Pending++
			return
		}
		r.fail(`set %s\%s\%s: %v`, e.Root, e.Key, name, err)
		return
	}
	rec.Name = name
	rec.stands(e.Val)
	r.right[j.record] = true
	r.res.Written++
}

// takeOut removes what we wrote earlier and no longer want.
func (r *run) takeOut(want map[string]bool) {
	lists := map[string][]int{}
	for i := range r.st.Records {
		rec := &r.st.Records[i]
		if want[rec.id()] || !r.available(rec.Root) {
			continue
		}
		ok, err := r.take(rec)
		if err != nil {
			r.fail(`remove %s\%s\%s: %v`, rec.Root, rec.Key, rec.Name, err)
			continue
		}
		if !ok {
			if rec.Unsure && r.removal {
				r.note(`%s\%s\%s stays: it may have been set by somebody else`, rec.Root, rec.Key, rec.Name)
			}
			continue
		}
		r.done[i] = true
		r.changed[rec.Root] = true
		if rec.List && !rec.Adopted {
			id := strings.ToLower(rec.Root + `\` + rec.Key)
			lists[id] = append(lists[id], i)
		}
	}
	// A list without our item must not have a gap where it was.
	for _, id := range slices.Sorted(maps.Keys(lists)) {
		rec := r.st.Records[lists[id][0]]
		if err := r.renumber(rec.Root, rec.Key); err != nil {
			r.fail(`compact %s\%s: %v`, rec.Root, rec.Key, err)
			for _, i := range lists[id] {
				delete(r.done, i)
			}
		}
	}
}

// take takes one value of ours out, or puts back what was there before. It
// answers false while the record has to stay.
func (r *run) take(rec *Record) (bool, error) {
	if rec.List {
		if rec.Adopted {
			return true, nil
		}
		items, err := numbered(r.reg, rec.Root, rec.Key)
		if err != nil {
			return false, err
		}
		if at := position(items, rec.Val, rec.Name); at >= 0 {
			err := r.reg.DeleteValue(rec.Root, rec.Key, strconv.Itoa(items[at].n))
			return err == nil, err
		}
		return !r.signedOut(rec.Root), nil
	}
	cur, err := r.reg.Get(rec.Root, rec.Key, rec.Name)
	switch {
	case errors.Is(err, ErrNotFound):
		return !r.signedOut(rec.Root), nil
	case err != nil:
		return false, err
	case rec.Unsure && cur.Equal(rec.Val):
		return false, nil
	case rec.Prev != nil && cur.Equal(*rec.Prev):
		return true, nil // as it was
	case !r.mine(rec, cur):
		return true, nil // changed by someone else since: not ours any more
	case rec.Prev != nil && !rec.Prev.lost():
		err = r.reg.Set(rec.Root, rec.Key, rec.Name, *rec.Prev)
	default:
		if rec.Prev != nil {
			r.note(`%s\%s\%s: an earlier value of an unusual type cannot come back, because the older version of Guard that replaced it did not save it`, rec.Root, rec.Key, rec.Name)
		}
		err = r.reg.DeleteValue(rec.Root, rec.Key, rec.Name)
	}
	return err == nil, err
}

// removeKeys deletes the keys we created once they are empty, deepest first.
func (r *run) removeKeys() {
	slices.SortStableFunc(r.st.CreatedKeys, func(a, b KeyRef) int {
		return strings.Count(b.Key, `\`) - strings.Count(a.Key, `\`)
	})
	for _, k := range r.st.CreatedKeys {
		if !r.available(k.Root) || !r.reg.KeyExists(k.Root, k.Key) {
			continue
		}
		_ = r.reg.DeleteKeyIfEmpty(k.Root, k.Key)
		if !r.reg.KeyExists(k.Root, k.Key) {
			r.changed[k.Root] = true
		}
	}
}

// forget drops what the state does not need any more, but only for a registry
// that is on the disk: a power cut could otherwise bring back a value that no
// record names.
func (r *run) forget() {
	clear(r.roots)
	hold := map[string]bool{}
	for _, root := range slices.Sorted(maps.Keys(r.changed)) {
		if err := syncRoot(r.reg, root); err != nil {
			r.note("write %s to the disk: %v", root, err)
			hold[root] = !r.removal // a disk that fails must not keep Guard on it
		}
	}
	free := func(root string) bool { return !hold[root] && r.available(root) }

	records := make([]Record, 0, len(r.st.Records))
	for i, rec := range r.st.Records {
		if free(rec.Root) {
			if r.done[i] {
				r.res.Removed++
				continue
			}
			if r.right[i] {
				rec.Old = nil
			}
		}
		records = append(records, rec)
	}
	r.st.Records = records
	r.st.CreatedKeys = slices.DeleteFunc(r.st.CreatedKeys, func(k KeyRef) bool {
		return free(k.Root) && !r.reg.KeyExists(k.Root, k.Key)
	})
	r.st.Moving = slices.DeleteFunc(r.st.Moving, func(m Move) bool {
		return free(m.Root) && r.moved[strings.ToLower(m.Root+`\`+m.Key)]
	})
}

// item is one entry of a list policy.
type item struct {
	n int
	v Value
}

// numbered returns the items of a list by their numbers. Browsers read only
// the names 1, 2, 3 and so on; anything else in the key is left alone.
func numbered(reg Registry, root, key string) ([]item, error) {
	names, err := reg.ValueNames(root, key)
	if errors.Is(err, ErrNotFound) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	var items []item
	for _, name := range names {
		n, err := strconv.Atoi(name)
		if err != nil || n < 1 || strconv.Itoa(n) != name {
			continue
		}
		v, err := reg.Get(root, key, name)
		if errors.Is(err, ErrNotFound) {
			continue // taken out just now
		}
		if err != nil {
			return nil, fmt.Errorf("item %s: %w", name, err)
		}
		items = append(items, item{n, v})
	}
	slices.SortFunc(items, func(a, b item) int { return a.n - b.n })
	return items, nil
}

// position finds a value in a list, under its last known name if it is still
// there; -1 = not in the list.
func position(items []item, v Value, last string) int {
	at := -1
	for i, it := range items {
		if it.v.Equal(v) {
			if strconv.Itoa(it.n) == last {
				return i
			}
			if at < 0 {
				at = i
			}
		}
	}
	return at
}

func firstFree(items []item) int {
	for i, it := range items {
		if it.n != i+1 {
			return i + 1
		}
	}
	return len(items) + 1
}

// renumber gives the items of a list the numbers 1 to n in their order,
// because Firefox takes a key for a list only when it starts with 1. The list
// is noted in the state before the first item moves: an item is copied to its
// new number and then deleted under the old one, and a power cut in between
// leaves it there twice.
func (r *run) renumber(root, key string) error {
	items, err := numbered(r.reg, root, key)
	if err != nil {
		return err
	}
	m := slices.IndexFunc(r.st.Moving, func(m Move) bool { return m.is(root, key) })
	switch {
	case m >= 0:
		if t := twin(items, r.st.Moving[m].Items); t > 0 {
			if err := r.reg.DeleteValue(root, key, strconv.Itoa(items[t].n)); err != nil {
				return err
			}
			items = slices.Delete(items, t, t+1)
		}
	case firstFree(items) > len(items):
		return nil
	default:
		before := make([]Value, len(items))
		for i, it := range items {
			before[i] = it.v
		}
		r.st.Moving = append(r.st.Moving, Move{KeyRef{root, key}, before})
		r.st.unsaved = true
		r.keep()
	}
	r.changed[root] = true
	for i, it := range items {
		if it.n == i+1 {
			continue
		}
		name := strconv.Itoa(i + 1)
		if err := r.reg.Set(root, key, name, it.v); err != nil {
			return err
		}
		if err := r.reg.DeleteValue(root, key, strconv.Itoa(it.n)); err != nil {
			return err
		}
		if i, ok := r.index[entryID(root, key, "", true, it.v)]; ok {
			r.st.Records[i].Name = name
		}
	}
	r.moved[strings.ToLower(root+`\`+key)] = true
	return nil
}

// twin finds the second copy that an interrupted renumbering left: an item
// that is there more often than before. An item that somebody added since
// counts once. -1 = there is none.
func twin(items []item, before []Value) int {
	for t := len(items) - 1; t > 0; t-- {
		now, was := 0, 0
		for _, it := range items {
			if it.v.Equal(items[t].v) {
				now++
			}
		}
		for _, v := range before {
			if v.Equal(items[t].v) {
				was++
			}
		}
		if now > max(1, was) {
			return t
		}
	}
	return -1
}

// Alias maps logical roots (HKU\<SID>) to the roots where a hive is mounted
// for a moment (HKU\KG_<SID>), so records keep their logical root.
type Alias struct {
	Registry
	Map map[string]string
}

func (a Alias) r(root string) string {
	if p, ok := a.Map[root]; ok {
		return p
	}
	return root
}

func (a Alias) Get(root, key, name string) (Value, error) {
	return a.Registry.Get(a.r(root), key, name)
}
func (a Alias) Set(root, key, name string, v Value) error {
	return a.Registry.Set(a.r(root), key, name, v)
}
func (a Alias) DeleteValue(root, key, name string) error {
	return a.Registry.DeleteValue(a.r(root), key, name)
}
func (a Alias) ValueNames(root, key string) ([]string, error) {
	return a.Registry.ValueNames(a.r(root), key)
}
func (a Alias) SubKeys(root, key string) ([]string, error) { return a.Registry.SubKeys(a.r(root), key) }
func (a Alias) KeyExists(root, key string) bool            { return a.Registry.KeyExists(a.r(root), key) }
func (a Alias) DeleteKeyIfEmpty(root, key string) error {
	return a.Registry.DeleteKeyIfEmpty(a.r(root), key)
}
func (a Alias) RootAvailable(root string) bool { return a.Registry.RootAvailable(a.r(root)) }
