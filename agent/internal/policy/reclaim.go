package policy

import (
	"encoding/json"
	"errors"
	"slices"
	"strconv"
	"strings"

	"raisesteady-guard/agent/internal/core"
)

// This file is about Windows: what Guard can still tell about its values when
// their record is lost (state.json damaged or gone) or older than the registry
// (System Restore brings back the registry of days ago, but not Guard's files).

// tokenName is the setting with Guard's access key. Only the service writes
// it, so where it stands without a record, a record was lost.
const tokenName = "agentToken"

// listKeys are the list policies Guard adds items to.
var listKeys = []string{"extensioninstallforcelist", "extensioninstallblocklist", "extensioninstallallowlist", "passwordmanagerexceptions"}

func lastPart(key string) string {
	key = strings.ToLower(strings.Trim(key, `\`))
	return key[strings.LastIndex(key, `\`)+1:]
}

// dnsPolicy reports whether a value belongs to the encrypted DNS setting. It
// holds a public address that anyone can choose, so it never proves who set it.
func dnsPolicy(key, name string) bool {
	return strings.Contains(strings.ToLower(key+`\`+name), "dnsoverhttps")
}

// foreign reports whether a record says that the value was there before Guard.
func (r *Record) foreign() bool { return r.Adopted || r.Prev != nil && r.Prev.Equal(r.Val) }

// known recognises a value of Guard's from its place and content alone.
func (r *run) known(key, name string, v Value) bool {
	if len(r.mem.IDs) == 0 {
		return false
	}
	last := lastPart(key)
	for _, id := range r.mem.IDs {
		id = strings.ToLower(id)
		switch {
		case strings.Contains(strings.ToLower(key)+`\`, `\3rdparty\extensions\`+id+`\`),
			last == "extensioninstallforcelist" && strings.HasPrefix(strings.ToLower(v.S), id+";"),
			last == "extensioninstallallowlist" && strings.EqualFold(v.S, id):
			return true
		}
	}
	port := ":" + strconv.Itoa(core.DefaultPort)
	if last == "passwordmanagerexceptions" && (v.S == "http://127.0.0.1"+port || v.S == "http://localhost"+port) {
		return true
	}
	for policy, names := range map[string][]string{
		"ExtensionSettings": {"ExtensionSettings"},
		"ManagedBookmarks":  {"ManagedBookmarks", "ManagedFavorites"},
	} {
		if slices.ContainsFunc(names, func(n string) bool { return strings.EqualFold(n, name) }) {
			rest, found := withoutGuard(policy, json.RawMessage(v.S))
			return found && rest == nil
		}
	}
	if r.could == nil {
		r.could = map[string][]Value{}
		if r.mem.Could != nil {
			for _, e := range r.mem.Could() {
				p := place(e.Key, e.Name, e.List)
				if !slices.ContainsFunc(r.could[p], e.Val.Equal) {
					r.could[p] = append(r.could[p], e.Val)
				}
			}
		}
	}
	return slices.ContainsFunc(r.could[place(key, name, slices.Contains(listKeys, last))], v.Equal)
}

func place(key, name string, list bool) string {
	if list {
		name = "#"
	}
	return strings.ToLower(strings.Trim(key, `\`) + "|" + name)
}

// reclaim takes over what Guard wrote but no record names: below the policies
// of a browser that hold Guard's access key without a record. Otherwise Guard
// would take its own values for somebody else's and leave them behind for
// good. A DNS setting is never taken over: it waits for an administrator.
func (r *run) reclaim(desired []Entry) {
	if len(r.mem.IDs) == 0 {
		return
	}
	var roots []string
	see := func(root string) {
		if !slices.Contains(roots, root) {
			roots = append(roots, root)
		}
	}
	for _, e := range desired {
		see(e.Root)
	}
	recorded := map[string]bool{}
	for i := range r.st.Records {
		rec := &r.st.Records[i]
		see(rec.Root)
		if strings.EqualFold(rec.Name, tokenName) && !rec.foreign() {
			browser, _, _ := strings.Cut(strings.ToLower(rec.Key), `\3rdparty\`)
			recorded[strings.ToLower(rec.Root)+`\`+browser] = true
		}
	}
	for _, root := range r.mem.Roots {
		see(root)
	}
	for _, root := range roots {
		for _, b := range Browsers {
			if !recorded[strings.ToLower(root+`\`+b.Key)] && r.available(root) && r.tokenIn(root, b.Key) {
				r.takeOver(root, b.Key)
			}
		}
	}
}

func (r *run) tokenIn(root, browser string) bool {
	for _, id := range r.mem.IDs {
		for _, sub := range []string{"", `\policy`} { // Firefox, Chromium
			if _, err := r.reg.Get(root, browser+`\3rdparty\extensions\`+id+sub, tokenName); err == nil {
				return true
			}
		}
	}
	return false
}

func (r *run) takeOver(root, browser string) {
	taken := 0
	var dns []Record
	err := r.walk(root, browser, func(key, name string, v Value) {
		list := slices.Contains(listKeys, lastPart(key))
		if !r.known(key, name, v) {
			return
		}
		i, recorded := r.index[entryID(root, key, name, list, v)]
		if recorded && !(r.st.Records[i].foreign() && r.st.Records[i].Val.Equal(v)) {
			return // it has its record
		}
		if dnsPolicy(key, name) {
			dns = append(dns, Record{Root: root, Key: key, Name: name, Val: v, Prev: &v, Unsure: true, unsaved: true})
			return
		}
		if !recorded {
			i = r.add(Record{Root: root, Key: key, Name: name, Val: v, List: list})
		}
		rec := &r.st.Records[i]
		rec.Prev, rec.Adopted, rec.unsaved = nil, false, true
		taken++
		for _, k := range policyKeys(key) {
			r.st.created(root, k)
		}
	})
	if err != nil {
		r.note(`read %s\%s: %v`, root, browser, err)
	}
	r.note(`%s\%s: took over %d values of Guard whose record was lost`, root, browser, taken)

	// Guard always sets its DNS values together. Only one of them is a
	// setting of somebody else.
	all := 0
	for p, vals := range r.could {
		if key, name, _ := strings.Cut(p, "|"); len(vals) > 0 && dnsPolicy(key, name) && strings.HasPrefix(key+`\`, strings.ToLower(browser)+`\`) {
			all++
		}
	}
	if len(dns) < all {
		return
	}
	for _, rec := range dns {
		if i, ok := r.index[rec.id()]; ok {
			r.st.Records[i] = rec
		} else {
			r.add(rec)
		}
		r.note(`%s\%s\%s stays for now: Guard or somebody else may have set it`, root, rec.Key, rec.Name)
	}
}

// walk calls f for every value below a key.
func (r *run) walk(root, key string, f func(key, name string, v Value)) error {
	names, err := r.reg.ValueNames(root, key)
	if err != nil && !errors.Is(err, ErrNotFound) {
		return err
	}
	var errs []error
	for _, name := range names {
		v, err := r.reg.Get(root, key, name)
		if err == nil {
			f(key, name, v)
		} else if !errors.Is(err, ErrNotFound) {
			errs = append(errs, err)
		}
	}
	subs, err := r.reg.SubKeys(root, key)
	if err != nil && !errors.Is(err, ErrNotFound) {
		errs = append(errs, err)
	}
	for _, sub := range subs {
		errs = append(errs, r.walk(root, key+`\`+sub, f))
	}
	return errors.Join(errs...)
}
