package policy

// Firefox has one policy file for everybody: an administrator's or another
// program's settings and Guard's own stand in the same JSON object. This file
// keeps them apart. For each such file the record holds what others have there
// (Base, to the last byte) and what Guard adds (Put). Guard installs Base with
// Put on top; taking Guard out puts Base back.
//
// A change is written down (Next) before it is made. After a power cut Guard
// compares the file with both versions and knows which one it has.

import (
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"maps"
	"os"
	"path/filepath"
	"reflect"
	"slices"
	"strconv"
	"strings"

	"raisesteady-guard/agent/internal/core"
)

type policies = map[string]json.RawMessage

// version is one state of a shared file.
type version struct {
	Base fileState `json:"base"` // what others have there
	// Older records held individual settings, not the original file. Keep
	// that distinction across service restarts and interrupted removals.
	Reconstructed bool     `json:"reconstructed,omitempty"`
	Put           policies `json:"put,omitempty"` // Guard's policies in it
	Sum           string   `json:"sum,omitempty"` // SHA-256 of the file with both; "" = the file is Base
	// Behind are policies from Firefox's install folder that count only while
	// there is no file here (see behind); Guard's file says them too.
	Behind policies `json:"behind,omitempty"`
	// Unsure names the policies in Base that look like Guard's own while no
	// record shows who put them there. They stay until an administrator decides
	// (Decide); Undo is Base from before such a decision.
	Unsure []string   `json:"unsure,omitempty"`
	Undo   *fileState `json:"undo,omitempty"`
}

func (v version) is(cur fileState) bool {
	if v.Sum == "" {
		return cur.same(v.Base)
	}
	return cur.Kind == kindFile && sum(cur.Data) == v.Sum
}

// sharedFile is Guard's record of one shared file.
type sharedFile struct {
	version
	Next *version `json:"next,omitempty"`
}

// always are the Firefox policies Guard sets on every computer, with the value
// they have had in every version so far. A value that changes one day needs
// the old one kept here too: Guard knows its own policies by them when its
// record is lost.
var always = policies{
	"PrivateBrowsingModeAvailability": json.RawMessage(`1`),
	"DisablePrivateBrowsing":          json.RawMessage(`true`),
	"BlockAboutConfig":                json.RawMessage(`true`),
	"DisableSafeMode":                 json.RawMessage(`true`),
	"DisableForgetButton":             json.RawMessage(`true`),
	"SearchSuggestEnabled":            json.RawMessage(`false`),
	"FirefoxSuggest":                  json.RawMessage(`{"WebSuggestions":false,"SponsoredSuggestions":false,"ImproveSuggest":false,"Locked":true}`),
	"FirefoxHome":                     json.RawMessage(`{"SponsoredTopSites":false,"SponsoredStories":false,"SponsoredPocket":false,"Locked":true}`),
	"Proxy":                           json.RawMessage(`{"Mode":"none","Locked":true}`),
	"PopupBlocking":                   json.RawMessage(`{"Default":true,"Locked":true}`),
	"Permissions":                     json.RawMessage(`{"Notifications":{"BlockNewRequests":true,"Locked":true}}`),
}

// FirefoxDNS is the policy of the family filter.
const FirefoxDNS = "DNSOverHTTPS"

// sometimes are the policies that depend on the family's settings. Others set
// the same values, so the value alone never shows that one of them is Guard's.
var sometimes = policies{
	FirefoxDNS:              json.RawMessage(`{"Enabled":true,"ProviderURL":"` + core.DoHTemplate + `","Locked":true,"Fallback":false}`),
	"DisableDeveloperTools": json.RawMessage(`true`),
}

// policiesIn reads a policies.json. ok is false for a file Firefox ignores.
func policiesIn(b []byte) (top, pol policies, ok bool) {
	if json.Unmarshal(b, &top) != nil || top == nil {
		return nil, nil, false
	}
	v, has := top["policies"]
	delete(top, "policies")
	if !has {
		return top, policies{}, true
	}
	if json.Unmarshal(v, &pol) != nil || pol == nil {
		return nil, nil, false
	}
	return top, pol, true
}

func sameJSON(a, b []byte) bool {
	read := func(b []byte) (x any) {
		d := json.NewDecoder(bytes.NewReader(b))
		d.UseNumber() // 12345678901234567890 must not equal its neighbour
		_ = d.Decode(&x)
		return x
	}
	return json.Valid(a) && json.Valid(b) && reflect.DeepEqual(read(a), read(b))
}

func samePolicies(a, b policies) bool {
	return maps.EqualFunc(a, b, func(x, y json.RawMessage) bool { return sameJSON(x, y) })
}

func raw(v any) json.RawMessage {
	b, _ := json.Marshal(v)
	return b
}

// overlay is a with b on top: objects entry by entry, lists without doubles.
func overlay(a, b json.RawMessage) json.RawMessage {
	var x, y policies
	if json.Unmarshal(a, &x) == nil && json.Unmarshal(b, &y) == nil && x != nil {
		for k, v := range y {
			if old, ok := x[k]; ok {
				v = overlay(old, v)
			}
			x[k] = v
		}
		return raw(x)
	}
	var l, m []json.RawMessage
	if json.Unmarshal(a, &l) == nil && json.Unmarshal(b, &m) == nil {
		for _, v := range m {
			if !slices.ContainsFunc(l, func(o json.RawMessage) bool { return sameJSON(o, v) }) {
				l = append(l, v)
			}
		}
		return raw(l)
	}
	return b
}

// withoutGuard takes out of one policy what only Guard puts there: its add-on,
// its bookmarks, its address on this computer. rest is nil when nothing else
// is in the policy.
func withoutGuard(name string, v json.RawMessage) (rest json.RawMessage, found bool) {
	var m policies
	switch name {
	case "ExtensionSettings":
		if json.Unmarshal(v, &m) != nil || m[core.PlaceholderFirefoxID] == nil {
			return v, false
		}
		delete(m, core.PlaceholderFirefoxID)
		if bytes.Contains(m["*"], []byte(core.AppName)) {
			delete(m, "*") // "RaiseSteady Guard: other add-ons are switched off ..."
		}
	case "3rdparty":
		var ext policies
		if json.Unmarshal(v, &m) != nil || json.Unmarshal(m["Extensions"], &ext) != nil || ext[core.PlaceholderFirefoxID] == nil {
			return v, false
		}
		delete(ext, core.PlaceholderFirefoxID)
		delete(m, "Extensions")
		if len(ext) > 0 {
			m["Extensions"] = raw(ext)
		}
	case "ManagedBookmarks":
		var list []struct {
			Top string `json:"toplevel_name"`
		}
		if json.Unmarshal(v, &list) == nil && len(list) > 0 {
			for _, title := range folderTitle {
				if list[0].Top == title {
					return nil, true
				}
			}
		}
		return v, false
	case "PasswordManagerExceptions":
		var list []json.RawMessage
		if json.Unmarshal(v, &list) != nil {
			return v, false
		}
		all := len(list)
		list = slices.DeleteFunc(list, func(x json.RawMessage) bool {
			port := strconv.Itoa(core.DefaultPort)
			return sameJSON(x, raw("http://127.0.0.1:"+port)) || sameJSON(x, raw("http://localhost:"+port))
		})
		if len(list) == 0 {
			return nil, all > 0
		}
		return raw(list), len(list) < all
	default:
		return v, false
	}
	if len(m) == 0 {
		return nil, true
	}
	return raw(m), true
}

// split sorts the policies of a file into Guard's and other people's. known
// says whether Guard put this value there. A file that force-installs Guard's
// add-on (marked) was written by Guard at some time: there, what Guard sets on
// every computer is its own too. What it sets only sometimes is not, even when
// Guard wants the same now: somebody else may have wanted it before.
func split(pol policies, known func(name string, v json.RawMessage) bool) (own, rest policies, marked bool) {
	own, rest = policies{}, policies{}
	for _, n := range []string{"ExtensionSettings", "3rdparty"} {
		if _, found := withoutGuard(n, pol[n]); found {
			marked = true
		}
	}
	for n, v := range pol {
		left, found := withoutGuard(n, v)
		switch {
		case found:
			own[n] = v
			if left != nil {
				rest[n] = left
			}
		case known(n, v), marked && sameJSON(v, always[n]):
			own[n] = v
		default:
			rest[n] = v
		}
	}
	return own, rest, marked
}

// sortOut works out what stands in a shared file that is not as Guard left it.
// before is what others had there the last time, put how many policies Guard
// had in it, and behind what it took over from an install folder.
func (r *FileRegistry) sortOut(rel string, cur, before fileState, put policies, known func(string, json.RawMessage) bool, behind ...policies) version {
	top, pol, ok := policiesIn(cur.Data)
	if !ok {
		if cur.Kind == kindNone && before.Kind == kindFile {
			r.setAside(rel, before.Data, "this file was deleted, and it also held settings that are not Guard's")
		}
		if cur.Kind == kindFile && bytes.Contains(cur.Data, []byte(core.PlaceholderFirefoxID)) {
			r.setAside(rel, cur.Data, "a change to this file has a mistake in it, so Firefox ignored the file")
			return version{Base: before, Put: put, Sum: sum(cur.Data)}
		}
		return version{Base: cur}
	}
	own, rest, marked := split(pol, known)
	if len(own) == 0 || !marked && 2*len(own) < len(put) {
		return version{Base: cur} // nothing of Guard's, or somebody's own file that sets a few of the same things
	}
	if before.Kind == kindNone && len(top) == 0 && copied(rest, behind) {
		rest = policies{}
	}
	_, old, _ := policiesIn(before.Data)
	for n := range own {
		// Guard's policy hides what they had set there before.
		v, had := old[n]
		if more, ok := rest[n]; had && ok {
			v = overlay(v, more)
		}
		if had {
			rest[n] = v
		}
	}
	return version{Base: r.rebuilt(rel, cur, before, top, rest), Put: own, Sum: sum(cur.Data)}
}

// rebuilt is what others have in a shared file now: before, if it still says
// the same, else a new file with their settings. Where no properties of an
// original are known, those of cur count: what stands there now is as an older
// Guard wrote it or as an administrator has set it since.
func (r *FileRegistry) rebuilt(rel string, cur, before fileState, top, pol policies) fileState {
	btop, bpol, ok := policiesIn(before.Data)
	empty := len(top) == 0 && len(pol) == 0
	if ok && samePolicies(top, btop) && samePolicies(pol, bpol) || !ok && empty {
		return before
	}
	s := fileState{Kind: kindFile, Mode: 0o644, UID: max(os.Geteuid(), 0), GID: max(os.Getegid(), 0)}
	if cur.Kind == kindFile {
		s.Mode, s.UID, s.GID, s.Attrs = cur.Mode, cur.UID, cur.GID, cur.Attrs
	}
	switch {
	case before.Kind == kindLink:
		r.notef("%s was a link to %s; it is an ordinary file now, because its settings were changed here", r.abs(rel), before.Link)
	case ok:
		s.Mode, s.UID, s.GID, s.Attrs = before.Mode, before.UID, before.GID, before.Attrs
	case before.Kind == kindFile:
		r.setAside(rel, before.Data, "Firefox could not use the file that was here before Guard, and new settings were added since")
	}
	doc := maps.Clone(top)
	doc["policies"] = raw(pol)
	s.Data = marshal(doc)
	return s
}

// adopt starts the record of a shared file: with what an older version of
// Guard noted about it, or with the file alone.
func (r *FileRegistry) adopt(rel string, cur fileState) version {
	names := r.img.Ours[rel]
	exact := cur.Kind == kindFile && r.img.Written[rel] == sum(cur.Data)
	// After it had lost its record, an older version took Guard's own policies
	// for somebody else's.
	_, theirs, _ := split(r.img.Theirs[rel], func(string, json.RawMessage) bool { return false })
	before := fileState{Kind: kindNone}
	if len(theirs) > 0 {
		before = r.rebuilt(rel, cur, before, policies{}, theirs)
	}
	put := policies{}
	for _, n := range names {
		put[n] = nil
	}
	v := r.sortOut(rel, cur, before, put, func(n string, x json.RawMessage) bool {
		// The same value as theirs: an older version noted a change that was
		// then refused, so the file still has what was there before.
		return slices.Contains(names, n) && !sameJSON(x, theirs[n]) &&
			(exact || sameJSON(x, always[n]) || sameJSON(x, sometimes[n]))
	}, r.behind(rel))
	if exact && len(names) > 0 && v.Sum != "" && v.Base.Kind == kindNone {
		v.Base = r.asideBefore(rel, cur)
	}
	v.Reconstructed = v.Sum != "" && v.Base.Kind == kindFile
	for n := range v.Put {
		if v.Put[n] == nil {
			delete(v.Put, n)
		}
	}
	if len(names) == 0 && len(v.Put) > 0 {
		r.setAside(rel, cur.Data, "Guard has no record of this file but its add-on is in it, so Guard takes "+
			strings.Join(slices.Sorted(maps.Keys(v.Put)), ", ")+" for its own")
	}

	top, pol, _ := policiesIn(v.Base.Data)
	for _, n := range slices.Sorted(maps.Keys(sometimes)) {
		// Without any trace of Guard only the DNS lock matters: it may be left
		// from an earlier Guard, and it decides where Firefox looks up names.
		if sameJSON(pol[n], sometimes[n]) && (v.Sum != "" || n == FirefoxDNS) {
			v.Unsure = append(v.Unsure, n)
		}
	}
	if exact && len(v.Unsure) > 0 && len(v.Unsure) == len(pol) && len(top) == 0 {
		// Guard's file started empty: in a folder Guard made, or where it had
		// set the file before it aside. Nobody else has settings in it since.
		before, why := r.asideBefore(rel, cur), "set the file before it aside"
		if slices.Contains(r.img.Dirs, filepath.Dir(rel)) {
			why = "made this folder"
		} else if before.Kind == kindNone {
			return v
		}
		r.notef("%s: Guard %s and nobody else has settings in the file, so %s is Guard's own", r.abs(rel), why, strings.Join(v.Unsure, " and "))
		if v.Put == nil {
			v.Put = policies{}
		}
		maps.Copy(v.Put, pol)
		v.Base, v.Sum, v.Unsure = before, sum(cur.Data), nil
		v.Reconstructed = before.Kind == kindFile
	}
	return v
}

// aside is the end of the name under which versions up to 0.7.3 kept a file
// that Firefox could not read, when they put their own in its place. They never
// put it back.
const aside = ".broken"

// asideBefore is what stood at rel before such a version, where only Guard's
// settings stand now: the copy it kept, or nothing. The copy counts only while
// nothing shows that it came later: not in a folder Guard made (there was no
// file then), and not when Guard's own file is in it, whole or cut short.
func (r *FileRegistry) asideBefore(rel string, cur fileState) fileState {
	none := fileState{Kind: kindNone}
	s, err := r.look(rel + aside)
	if err != nil || s.Kind != kindFile || slices.Contains(r.img.Dirs, filepath.Dir(rel)) {
		return none
	}
	if _, _, ok := policiesIn(s.Data); ok || len(bytes.Trim(s.Data, "\x00 \t\r\n")) == 0 ||
		bytes.HasPrefix(cur.Data, s.Data) || bytes.Contains(s.Data, []byte(core.PlaceholderFirefoxID)) {
		return none
	}
	// Only the content is the original's: nobody wrote down its owner and mode.
	return fileState{Kind: kindFile, Data: s.Data, Mode: 0o644, UID: max(os.Geteuid(), 0), GID: max(os.Getegid(), 0)}
}

// settle brings the record of rel in line with the file as it stands.
func (r *FileRegistry) settle(rel string, cur fileState) version {
	s := r.img.Shared[rel]
	switch {
	case s == nil:
		return r.adopt(rel, cur)
	case s.is(cur): // also when a planned change was not made
		v := s.version
		if v.Sum == "" {
			v.Base = cur // the same text, perhaps with another mode or owner
		}
		return v
	case s.Next != nil && s.Next.is(cur):
		return *s.Next // the change was made, but the power went before Guard noted it
	}
	var next version
	if s.Next != nil {
		next = *s.Next
	}
	v := r.sortOut(rel, cur, s.Base, s.Put, func(n string, x json.RawMessage) bool {
		return sameJSON(x, s.Put[n]) || sameJSON(x, next.Put[n])
	}, s.Behind, next.Behind)
	v.Undo = s.Undo
	// A complete replacement by another writer supplies its own preimage.
	v.Reconstructed = s.Reconstructed && v.Sum != "" && v.Base.Kind == kindFile
	_, pol, _ := policiesIn(v.Base.Data)
	for _, n := range s.Unsure {
		if sameJSON(pol[n], sometimes[n]) {
			v.Unsure = append(v.Unsure, n)
		}
	}
	return v
}

// render is the file Guard installs: what others have there, or what the file
// hides, with Guard's policies on top.
func (r *FileRegistry) render(rel string, v version) ([]byte, error) {
	top, pol, ok := policiesIn(v.Base.Data)
	if !ok {
		top, pol = policies{}, policies{}
	}
	maps.Copy(pol, v.Behind)
	maps.Copy(pol, v.Put)
	top["policies"] = raw(pol)
	b := marshal(top)
	if _, got, ok := policiesIn(b); !ok || !samePolicies(got, pol) {
		return nil, fmt.Errorf("%s: the new policy file did not come out right, so the old one stays", r.abs(rel))
	}
	return b, nil
}

// change puts Guard's policies into the shared file at rel (none: takes them
// out). It ends only when the file on the disk is right.
func (r *FileRegistry) change(rel string, want policies) error {
	for range 4 {
		cur, err := r.look(rel)
		if err != nil {
			return err
		}
		now := r.settle(rel, cur)
		next := now
		next.Put, next.Sum, next.Behind = want, "", nil
		var b []byte
		right := len(want) == 0 && cur.same(next.Base)
		if len(want) > 0 {
			if next.Base.Kind == kindLink {
				// The file behind the link may have changed since Guard's own
				// file took the place of the link.
				if s, err := r.linked(rel, next.Base.Link); err == nil {
					next.Base = s
				}
			}
			if next.Base.Kind == kindNone {
				next.Behind = r.behind(rel)
			}
			if b, err = r.render(rel, next); err != nil {
				return err
			}
			next.Sum = sum(b)
			if ready(cur) && sameJSON(cur.Data, b) {
				right, next.Sum = true, sum(cur.Data)
			}
		}
		if right {
			r.record(rel, next)
			return nil
		}
		r.img.Shared[rel] = &sharedFile{version: now, Next: &next}
		if err := r.save(); err != nil {
			return err // no change that is not written down
		}
		if again, err := r.look(rel); err != nil || !again.same(cur) {
			continue // somebody else is writing it right now
		}
		if b != nil {
			if _, _, ok := policiesIn(now.Base.Data); ok && now.Sum == "" && !now.Base.open() {
				r.notef("%s was closed to other accounts; a browser must read it, so every account can while Guard is on, and Guard closes it again when it goes", r.abs(rel))
			}
			err = r.install(rel, b)
		} else {
			err = r.putBack(rel, next.Base)
		}
		if err != nil {
			return err
		}
	}
	return fmt.Errorf("%s changes again and again while Guard writes it; Guard tries again later", r.abs(rel))
}

// record notes that the file at rel is v now.
func (r *FileRegistry) record(rel string, v version) {
	r.seenMu.Lock()
	r.setWritten(rel, v.Sum)
	r.seenMu.Unlock()
	r.img.Shared[rel] = &sharedFile{version: v}
	if len(v.Put) == 0 {
		r.leave(rel, v)
		delete(r.img.Shared, rel) // the file is all theirs again
	} else {
		_ = os.Remove(r.abs(rel) + without)
	}
	// The same in the words of older versions, should somebody go back to one.
	_, pol, _ := policiesIn(v.Base.Data)
	theirs := policies{}
	for n := range v.Put {
		if x, ok := pol[n]; ok {
			theirs[n] = x
		}
	}
	r.img.Ours[rel], r.img.Theirs[rel] = slices.Sorted(maps.Keys(v.Put)), theirs
	if len(v.Put) == 0 {
		delete(r.img.Ours, rel)
	}
	if len(theirs) == 0 {
		delete(r.img.Theirs, rel)
	}
}

// without is the end of the name of the file leave prepares.
const without = ".without-guard"

// leave is for settings that stay when Guard goes because nothing shows who
// made them. It says how an administrator takes them out with one command:
// by then Guard's own review of them is gone too.
func (r *FileRegistry) leave(rel string, v version) {
	kept, err := r.look(rel + aside)
	switch {
	case err == nil && kept.Kind == kindFile && v.Reconstructed && v.Base.Kind == kindFile && bytes.Equal(kept.Data, v.Base.Data):
		r.notef("%s has the content back that an older version of Guard had set aside. The owner and permissions it had before Guard were not recorded. Please check that the ones it has now are right.", r.abs(rel))
		_ = os.Remove(r.abs(rel) + aside) // the same bytes are in their own place again
		kept.Kind = kindNone
	case v.Reconstructed && v.Base.Kind == kindFile:
		r.notef("%s was rebuilt from the available settings. The original formatting and file properties could not be verified.", r.abs(rel))
	}
	if err == nil && kept.Kind != kindNone {
		r.notef("%s stays where it is. Guard up to version 0.7.3 made such a copy when Firefox could not read the file, so it can hold settings of other programs.", r.abs(rel)+aside)
	}
	// setAside named its copies in the log. The log goes with Guard now.
	copies, _ := filepath.Glob(r.abs(rel) + keptCopy + "*")
	for _, c := range copies {
		r.notef("%s stays where it is. Guard made this copy when it found text here that it could not use, so it can hold settings of other programs.", c)
	}
	if len(v.Unsure) == 0 {
		return
	}
	file := r.abs(rel)
	stays := fmt.Sprintf("%s still sets %s. Guard does the same, but nothing shows who did it here. If no other program needs that, an administrator can take it out:",
		file, strings.Join(v.Unsure, " and "))
	top, pol, _ := policiesIn(v.Base.Data)
	for _, n := range v.Unsure {
		delete(pol, n)
	}
	if len(top) == 0 && copied(pol, []policies{r.behind(rel)}) {
		r.notef("%s sudo rm %s", stays, file)
		return
	}
	top["policies"] = raw(pol)
	err = core.WriteFileAtomic(file+without, marshal(top))
	if err == nil {
		err = os.Chmod(file+without, os.FileMode(v.Base.Mode)&0o777)
	}
	if err != nil {
		r.notef("%s delete it from the file (%v)", stays, err)
		return
	}
	r.notef("%s sudo mv %s %s", stays, file+without, file)
}

// Unsure is a shared file with settings that equal Guard's own while no record
// shows who put them there.
type Unsure struct {
	File   string   `json:"file"`   // relative to the root, as Decide takes it
	Values policies `json:"values"` // the settings in question
	Others []string `json:"others"` // the other settings in the file; they stay
	// Undo: an administrator had such settings taken out, and they can be put back.
	Undo bool `json:"undo,omitempty"`
}

// Review lists the shared files an administrator should look at.
func (r *FileRegistry) Review() []Unsure {
	r.imgMu.Lock()
	defer r.imgMu.Unlock()
	var out []Unsure
	for _, rel := range slices.Sorted(maps.Keys(r.img.Shared)) {
		s := r.img.Shared[rel]
		if len(s.Unsure) == 0 && s.Undo == nil {
			continue
		}
		u := Unsure{File: rel, Values: policies{}, Undo: s.Undo != nil}
		_, pol, _ := policiesIn(s.Base.Data)
		for _, n := range slices.Sorted(maps.Keys(pol)) {
			if slices.Contains(s.Unsure, n) {
				u.Values[n] = pol[n]
			} else {
				u.Others = append(u.Others, n)
			}
		}
		out = append(out, u)
	}
	return out
}

// Rebuilt lists the shared files that a version up to 0.7.3 had rewritten before
// Guard kept originals: what is known of them is their settings alone. A file
// that somebody puts back in the place of one is an original again.
func (r *FileRegistry) Rebuilt() []string {
	r.imgMu.Lock()
	defer r.imgMu.Unlock()
	var out []string
	for _, rel := range slices.Sorted(maps.Keys(r.img.Shared)) {
		if s := r.img.Shared[rel]; s.Reconstructed && s.Base.Kind == kindFile {
			out = append(out, r.abs(rel))
		}
	}
	return out
}

// What an administrator can decide about the settings Review shows.
const (
	Keep   = "keep"   // they belong to somebody else and stay
	Remove = "remove" // Guard takes them out
	Undo   = "undo"   // Guard puts back what it took out
)

// ErrChanged says that the file is not as the administrator saw it.
var ErrChanged = errors.New("the settings have changed since; look at them again")

// Decide carries out an administrator's decision about the file Review named.
// seen is what the administrator was shown in Values.
func (r *FileRegistry) Decide(rel, decision string, seen policies) error {
	r.imgMu.Lock()
	defer r.imgMu.Unlock()
	done, err := r.begin()
	if err != nil {
		return err
	}
	defer done()
	_, shared, err := r.wanted()
	if err != nil {
		return err
	}
	want := shared[rel]
	if len(want) == 0 {
		return ErrChanged // Guard has nothing in that file
	}
	if err := r.change(rel, want); err != nil {
		return err // the decision is about the file as it stands
	}
	v := r.img.Shared[rel].version
	top, pol, _ := policiesIn(v.Base.Data)
	if decision == Undo {
		if v.Undo == nil {
			return ErrChanged
		}
		_, old, _ := policiesIn(v.Undo.Data)
		if pol == nil {
			top, pol = policies{}, policies{}
		}
		v.Unsure = nil
		for _, n := range slices.Sorted(maps.Keys(sometimes)) {
			if _, set := pol[n]; !set && sameJSON(old[n], sometimes[n]) {
				pol[n] = old[n]
				v.Unsure = append(v.Unsure, n) // it can be decided again
			}
		}
		v.Base, v.Undo = r.rebuilt(rel, *v.Undo, *v.Undo, top, pol), nil
	} else {
		now := policies{}
		for _, n := range v.Unsure {
			now[n] = pol[n]
		}
		if len(now) == 0 || !samePolicies(now, seen) {
			return ErrChanged
		}
		if decision == Remove {
			old := v.Base
			for n := range now {
				delete(pol, n)
			}
			if len(top)+len(pol) == 0 {
				v.Base = fileState{Kind: kindNone}
			} else {
				v.Base = r.rebuilt(rel, old, old, top, pol)
			}
			v.Undo = &old
		}
		v.Unsure = nil
	}
	// The decision is safe on the disk before the file changes, so a power cut
	// cannot lose it: the next apply carries it out.
	r.img.Shared[rel] = &sharedFile{version: v}
	if err := r.save(); err != nil {
		return err
	}
	if err := r.change(rel, want); err != nil {
		return err
	}
	return r.save()
}
