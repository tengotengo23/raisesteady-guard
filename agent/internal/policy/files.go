package policy

// Linux browsers read policies from JSON files for the whole computer, not
// from a registry. FileRegistry keeps the registry view the engine works with
// (an image saved in the data folder, with a copy beside it) and renders it to
// the browsers' files on Flush. Each Chromium-family file is wholly ours;
// Firefox has one policies.json for everybody (shared.go).

import (
	"bytes"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io/fs"
	"maps"
	"os"
	"path/filepath"
	"runtime"
	"slices"
	"sort"
	"strconv"
	"strings"
	"sync"
	"time"

	"raisesteady-guard/agent/internal/core"
)

// OurFile is the name of our policy file in each Chromium-family managed folder.
const OurFile = "raisesteady-guard.json"

// FileTarget is one browser's policy files on Linux.
type FileTarget struct {
	Key     string   // the policy key below HKLM, as in Browsers
	Firefox bool     // policies.json format, shared file
	Paths   []string // always written (relative to the root)
	// IfPresent maps a path to write to a path that must exist first.
	IfPresent map[string]string
	// Sandboxed maps a Firefox policy file to the places that show a snap or
	// Flatpak Firefox reads it ("" = always). Such a Firefox cannot open a
	// file of our package, so in that file a file: install_url is replaced by
	// StoreURL (see FileRegistry.StoreURL).
	Sandboxed map[string][]string
	// Behind maps a Firefox policy file to those Firefox reads only while the
	// first one does not exist, in its install folders (see behind).
	Behind map[string][]string
}

func flatpakArch() string {
	if runtime.GOARCH == "arm64" {
		return "aarch64"
	}
	return "x86_64"
}

// LinuxTargets are the policy files of the supported browsers (deb, rpm and
// snap packages read the same folders; snap Chromium reads chromium-browser).
func LinuxTargets() []FileTarget {
	m := func(dir string) string { return filepath.Join(dir, "policies", "managed", OurFile) }
	return []FileTarget{
		{Key: `Software\Policies\Google\Chrome`, Paths: []string{
			m("etc/opt/chrome"), m("etc/chromium"), m("etc/chromium-browser"),
		}},
		{Key: `Software\Policies\Microsoft\Edge`, Paths: []string{m("etc/opt/edge")}},
		{Key: `Software\Policies\BraveSoftware\Brave`, Paths: []string{m("etc/brave")}},
		{Key: YandexKey, Paths: []string{m("etc/opt/yandex/browser")}},
		{Key: `Software\Policies\Mozilla\Firefox`, Firefox: true,
			Paths: []string{FirefoxMainFile},
			IfPresent: map[string]string{
				"etc/firefox-esr/policies/policies.json": "usr/lib/firefox-esr",
				flatpakFirefoxFile():                     "var/lib/flatpak/app/org.mozilla.firefox",
			},
			Sandboxed: map[string][]string{
				// The snap reads /etc/firefox/policies like the deb and rpm packages do.
				FirefoxMainFile:      {"snap/firefox", "var/lib/snapd/snap/firefox", "snap/bin/firefox"},
				flatpakFirefoxFile(): {""},
			},
			Behind: map[string][]string{
				FirefoxMainFile: {
					"usr/lib/firefox/distribution/policies.json", "usr/lib64/firefox/distribution/policies.json",
					"usr/lib/firefox-esr/distribution/policies.json", "opt/firefox/distribution/policies.json",
				},
			}},
	}
}

// FirefoxMainFile is the policies.json of deb, rpm and snap Firefox.
const FirefoxMainFile = "etc/firefox/policies/policies.json"

func flatpakFirefoxFile() string {
	return filepath.Join("var/lib/flatpak/extension/org.mozilla.firefox.systemconfig", flatpakArch(), "stable/policies/policies.json")
}

// JSON types of the DWORD policies (everything else is a number). A name
// missing from both lists stops Flush, so a new policy is always classified.
var boolNames = map[string]bool{
	// Chromium family
	"BrowserGuestModeEnabled": true, "BrowserAddPersonEnabled": true, "BrowserAddProfileEnabled": true,
	"ForceGoogleSafeSearch": true, "AllowDeletingBrowserHistory": true, "BookmarkBarEnabled": true,
	"FavoritesBarEnabled": true, "SmartScreenEnabled": true, "PreventSmartScreenPromptOverride": true,
	"PreventSmartScreenPromptOverrideForFiles": true, "HubsSidebarEnabled": true, "TorDisabled": true,
	"BraveVPNDisabled": true, "BraveAIChatEnabled": true, "YandexProtectedMode": true,
	"SearchSuggestEnabled":             true, // Chromium family and Firefox
	"AddressBarTrendingSuggestEnabled": true, // Edge
	// Firefox
	"DisablePrivateBrowsing": true, "BlockAboutConfig": true, "DisableSafeMode": true,
	"DisableForgetButton": true, "DisableDeveloperTools": true, "Locked": true, "Enabled": true,
	"Fallback": true, "Default": true, "BlockNewRequests": true,
	"WebSuggestions": true, "SponsoredSuggestions": true, "ImproveSuggest": true, // FirefoxSuggest
	"SponsoredTopSites": true, "SponsoredStories": true, "SponsoredPocket": true, // FirefoxHome
	// extension managed storage (managed_schema.json)
	"focusMode": true, "adblock": true,
}

var numberNames = map[string]bool{
	"IncognitoModeAvailability": true, "InPrivateModeAvailability": true, "ForceYouTubeRestrict": true,
	"DownloadRestrictions": true, "DeveloperToolsAvailability": true, "ExtensionDeveloperModeSettings": true,
	"DefaultPopupsSetting": true, "DefaultNotificationsSetting": true, "SafeBrowsingProtectionLevel": true,
	"ForceBingSafeSearch": true, "PrivateBrowsingModeAvailability": true, "agentPort": true,
}

// String policies whose text is JSON (Windows reads them as JSON text).
var jsonStringNames = map[string]bool{
	"ManagedBookmarks": true, "ManagedFavorites": true, "ProxySettings": true, "ExtensionSettings": true,
}

// JSONValue converts a registry value to its JSON form.
func JSONValue(name string, v Value) (any, error) {
	switch v.Kind {
	case DWord:
		switch {
		case boolNames[name]:
			return v.D != 0, nil
		case numberNames[name]:
			return v.D, nil
		}
		return nil, fmt.Errorf("policy %s has no JSON type (add it to boolNames or numberNames)", name)
	case MultiSZ:
		var x any
		if err := json.Unmarshal([]byte(v.S), &x); err != nil {
			return nil, fmt.Errorf("policy %s: %w", name, err)
		}
		return x, nil
	case String:
		if jsonStringNames[name] {
			var x any
			if err := json.Unmarshal([]byte(v.S), &x); err != nil {
				return nil, fmt.Errorf("policy %s: %w", name, err)
			}
			return x, nil
		}
		return v.S, nil
	}
	return nil, fmt.Errorf("policy %s: unknown value kind %d", name, v.Kind)
}

func isListKey(vals map[string]Value) bool {
	if len(vals) == 0 {
		return false
	}
	for n := range vals {
		if _, err := strconv.Atoi(n); err != nil {
			return false
		}
	}
	return true
}

// Document renders the values below key to the browser's JSON object.
// Subkeys become objects; a subkey whose value names are all numbers becomes
// a list. Chromium's `3rdparty\extensions\<id>\policy` loses the "policy"
// level, as in the Linux file format.
func Document(snap map[string]map[string]Value, key string, firefox bool) (map[string]any, error) {
	doc := map[string]any{}
	pre := strings.ToLower(`HKLM\` + key)
	paths := make([]string, 0, len(snap))
	for p := range snap {
		paths = append(paths, p)
	}
	sort.Strings(paths)
	var errs []string
	for _, p := range paths {
		lp := strings.ToLower(p)
		if lp != pre && !strings.HasPrefix(lp, pre+`\`) {
			continue
		}
		vals := snap[p]
		if len(vals) == 0 {
			continue
		}
		rel := strings.Trim(p[len(pre):], `\`)
		var parts []string
		if rel != "" {
			parts = strings.Split(rel, `\`)
		}
		if !firefox && len(parts) == 4 && strings.EqualFold(parts[0], "3rdparty") && strings.EqualFold(parts[3], "policy") {
			parts = parts[:3]
		}
		if isListKey(vals) && len(parts) > 0 {
			names := make([]string, 0, len(vals))
			for n := range vals {
				names = append(names, n)
			}
			sort.Slice(names, func(i, j int) bool {
				a, _ := strconv.Atoi(names[i])
				b, _ := strconv.Atoi(names[j])
				return a < b
			})
			list := make([]any, 0, len(names))
			for _, n := range names {
				x, err := JSONValue(parts[len(parts)-1], vals[n])
				if err != nil {
					errs = append(errs, err.Error())
					continue
				}
				list = append(list, x)
			}
			parent, err := objectAt(doc, parts[:len(parts)-1])
			if err != nil {
				errs = append(errs, err.Error())
				continue
			}
			parent[parts[len(parts)-1]] = list
			continue
		}
		obj, err := objectAt(doc, parts)
		if err != nil {
			errs = append(errs, err.Error())
			continue
		}
		for n, v := range vals {
			x, err := JSONValue(n, v)
			if err != nil {
				errs = append(errs, err.Error())
				continue
			}
			obj[n] = x
		}
	}
	if len(errs) > 0 {
		sort.Strings(errs)
		return doc, errors.New(strings.Join(errs, "; "))
	}
	return doc, nil
}

func objectAt(doc map[string]any, parts []string) (map[string]any, error) {
	cur := doc
	for _, p := range parts {
		next, ok := cur[p]
		if !ok {
			m := map[string]any{}
			cur[p] = m
			cur = m
			continue
		}
		m, ok := next.(map[string]any)
		if !ok {
			return nil, fmt.Errorf("policy %s is both a value and a key", p)
		}
		cur = m
	}
	return cur, nil
}

// imageFile is the saved state of a FileRegistry.
type imageFile struct {
	Keys map[string]map[string]Value `json:"keys"`
	// Written is the SHA-256 of what we last wrote at each path.
	Written map[string]string `json:"written"`
	// Shared is the record of each file that others write too.
	Shared map[string]*sharedFile `json:"shared,omitempty"`
	// Ours are the Firefox policy names we put into each shared file, and
	// Theirs the values another tool had set for them before. Versions up to
	// 0.9.0 knew only these; they are kept up for a return to such a version.
	Ours   map[string][]string `json:"ours,omitempty"`
	Theirs map[string]policies `json:"theirs,omitempty"`
	// Dirs are folders we created (removed again when empty).
	Dirs []string `json:"dirs,omitempty"`
}

// fill makes the maps an image from the disk does not have.
func (m *imageFile) fill() {
	if m.Written == nil {
		m.Written = map[string]string{}
	}
	if m.Shared == nil {
		m.Shared = map[string]*sharedFile{}
	}
	if m.Ours == nil {
		m.Ours = map[string][]string{}
	}
	if m.Theirs == nil {
		m.Theirs = map[string]policies{}
	}
	maps.DeleteFunc(m.Shared, func(_ string, s *sharedFile) bool { return s == nil })
}

// FileRegistry is a Registry whose HKLM policies are written to files.
type FileRegistry struct {
	*Fake
	Root    string // "/" in use; a temporary folder in tests
	Image   string // the saved image (in the data folder)
	Targets []FileTarget
	// StoreURL is the add-on's addons.mozilla.org address: a snap or Flatpak
	// Firefox gets it in place of a file: address. "" = no replacement.
	StoreURL string

	imgMu   sync.Mutex   // held while the files and the image change
	seenMu  sync.RWMutex // img.Written, which the process guard reads at any time
	img     imageFile
	saved   string // SHA-256 of the image file as this process knows it
	cleaned bool   // clearTemp has run
	notes   []string

	// Steps that change the disk; tests make them fail.
	rename func(string, string) error
	remove func(string) error
	store  func(string, []byte) error
}

// OpenFileRegistry loads the saved image, if any. The registry works also when
// the image cannot be read (the error says why): Flush reads it again and
// changes no file before it can.
func OpenFileRegistry(root, image string) (*FileRegistry, error) {
	r := &FileRegistry{
		Fake: NewFake(), Root: root, Image: image, Targets: LinuxTargets(),
		rename: os.Rename, remove: os.Remove, store: core.WriteFileAtomic,
	}
	r.img.fill()
	err := r.load()
	for k, vals := range r.img.Keys {
		root, key, _ := strings.Cut(k, `\`)
		if !r.Fake.Roots[root] {
			continue
		}
		if len(vals) == 0 {
			r.Fake.mu.Lock()
			r.Fake.keys[fk(root, key)] = map[string]Value{}
			r.Fake.names[fk(root, key)] = k
			r.Fake.mu.Unlock()
		}
		for n, v := range vals {
			_ = r.Fake.Set(root, key, n, v)
		}
	}
	r.Fake.Writes = 0
	return r, err
}

// load reads the image when it is not the one this process knows: at the start
// and after another Guard process (a command beside the service) changed it.
// Without a usable image its copy counts, then what this process knows.
func (r *FileRegistry) load() error {
	for _, p := range []string{r.Image, r.Image + ".copy"} {
		b, err := os.ReadFile(p)
		if errors.Is(err, fs.ErrNotExist) {
			continue
		}
		if err != nil {
			return fmt.Errorf("read the record of Guard's settings: %w", err)
		}
		if p == r.Image && sum(b) == r.saved {
			return nil
		}
		var img imageFile
		if json.Unmarshal(b, &img) != nil || img.Keys == nil {
			r.moveDamaged(p)
			continue
		}
		img.fill()
		r.seenMu.Lock()
		r.img = img
		r.seenMu.Unlock()
		if r.saved = ""; p == r.Image {
			r.saved = sum(b)
		}
		return nil
	}
	r.saved = ""
	return nil
}

// moveDamaged keeps an image nobody can read, for whoever looks into it.
func (r *FileRegistry) moveDamaged(p string) {
	for i := 1; i < 100; i++ {
		to := p + ".damaged"
		if i > 1 {
			to += "-" + strconv.Itoa(i)
		}
		if _, err := os.Lstat(to); err == nil {
			continue
		}
		if err := os.Rename(p, to); err != nil {
			r.notef("%s is damaged and could not be moved: %v", p, err)
		} else {
			r.notef("%s was damaged; it is now %s", p, to)
		}
		return
	}
}

// repairCopy runs under the registry lock. A healthy primary must not hide
// the loss of the only other record containing the original file bytes.
func (r *FileRegistry) repairCopy(primary []byte) error {
	p := r.Image + ".copy"
	b, err := os.ReadFile(p)
	switch {
	case err == nil:
		if bytes.Equal(b, primary) {
			return nil
		}
		var img imageFile
		if json.Unmarshal(b, &img) == nil && img.Keys != nil {
			// The copy can contain a newer plan after an interrupted save.
			return nil
		}
		r.moveDamaged(p)
		if _, err := os.Lstat(p); !errors.Is(err, fs.ErrNotExist) {
			return fmt.Errorf("could not set aside the damaged policy backup at %s", p)
		}
	case !errors.Is(err, fs.ErrNotExist):
		return fmt.Errorf("read policy backup: %w", err)
	}
	if err := r.store(p, primary); err != nil {
		return fmt.Errorf("repair policy backup: %w", err)
	}
	return nil
}

// save writes the image if it changed: the copy first, so that one of the two
// is whole at any time.
func (r *FileRegistry) save() error {
	r.sortDirs()
	b := marshal(r.img)
	if !json.Valid(b) {
		return errors.New("the record of Guard's settings did not come out right, so the old one stays")
	}
	h := sum(b)
	if h == r.saved {
		return r.repairCopy(b)
	}
	if err := r.store(r.Image+".copy", b); err != nil {
		r.notef("no copy of the record could be kept: %v", err)
	}
	if err := r.store(r.Image, b); err != nil {
		return fmt.Errorf("save the record of Guard's settings: %w", err)
	}
	r.saved = h
	return nil
}

// begin makes this the only Guard process that changes policy files until
// done is called. The caller holds imgMu.
func (r *FileRegistry) begin() (done func(), err error) {
	dir := filepath.Dir(r.Image)
	if err := os.MkdirAll(dir, 0o700); err != nil {
		return nil, err
	}
	done, err = lockDir(dir, 10*time.Second)
	if err != nil {
		return nil, err
	}
	if err := r.load(); err != nil {
		done()
		return nil, err
	}
	return done, nil
}

func (r *FileRegistry) notef(format string, a ...any) {
	r.notes = append(r.notes, fmt.Sprintf(format, a...))
}

// Notes returns what the log should say about other people's settings since
// the last call. It never holds a value from a file.
func (r *FileRegistry) Notes() []string {
	r.imgMu.Lock()
	defer r.imgMu.Unlock()
	out := r.notes
	r.notes = nil
	return out
}

func (r *FileRegistry) snapshot() map[string]map[string]Value {
	r.Fake.mu.Lock()
	defer r.Fake.mu.Unlock()
	out := map[string]map[string]Value{}
	for k, vals := range r.Fake.keys {
		c := map[string]Value{}
		for n, v := range vals {
			c[n] = v
		}
		out[r.Fake.names[k]] = c
	}
	return out
}

// claim lists every value in this registry as Guard's own. Nothing else writes
// to it, unlike a Windows registry. The agent's list is a file of its own, so
// after a power cut or a restored backup it can be older than the registry:
// Guard's own policies must not look like somebody else's then.
func (r *FileRegistry) claim(st *State) {
	snap := r.snapshot()
	*st = State{}
	for _, k := range slices.Sorted(maps.Keys(snap)) {
		root, key, _ := strings.Cut(k, `\`)
		if strings.HasPrefix(strings.ToLower(key), policiesRoot) {
			st.CreatedKeys = append(st.CreatedKeys, KeyRef{Root: root, Key: key})
		}
		list := isListKey(snap[k])
		for _, n := range slices.Sorted(maps.Keys(snap[k])) {
			st.Records = append(st.Records, Record{Root: root, Key: key, Name: n, Val: snap[k][n], List: list})
		}
	}
}

func (r *FileRegistry) abs(rel string) string { return filepath.Join(r.Root, rel) }

func (r *FileRegistry) exists(rel string) bool {
	_, err := os.Stat(r.abs(rel))
	return err == nil
}

func sum(b []byte) string {
	h := sha256.Sum256(b)
	return hex.EncodeToString(h[:])
}

func marshal(v any) []byte {
	b, _ := json.MarshalIndent(v, "", "  ")
	return append(b, '\n')
}

// wanted works out from the image what should stand in each policy file: the
// text of our own files (nil = no file) and our part of the shared ones.
func (r *FileRegistry) wanted() (own map[string][]byte, shared map[string]policies, err error) {
	own, shared = map[string][]byte{}, map[string]policies{}
	var errs []error
	for _, t := range r.Targets {
		doc, err := Document(r.img.Keys, t.Key, t.Firefox)
		errs = append(errs, err)
		paths := slices.Clone(t.Paths)
		for p, need := range t.IfPresent {
			if r.exists(need) {
				paths = append(paths, p)
			}
		}
		for _, p := range paths {
			switch {
			case t.Firefox:
				d := doc
				if r.sandboxed(t, p) {
					d = withStoreURL(doc, r.StoreURL)
				}
				shared[p] = policies{}
				for n, v := range d {
					shared[p][n] = raw(v)
				}
			default:
				for _, name := range []string{OurFile, lastFile} {
					own[filepath.Join(filepath.Dir(p), name)] = nil
				}
				if len(doc) > 0 {
					at, d := r.fit(p, doc)
					own[at] = marshal(d)
				}
			}
		}
	}
	// A path we wrote that is no longer a target (a browser was removed).
	left := slices.Concat(slices.Collect(maps.Keys(r.img.Written)), slices.Collect(maps.Keys(r.img.Shared)), slices.Collect(maps.Keys(r.img.Ours)))
	for _, p := range left {
		if _, ok := own[p]; ok || shared[p] != nil {
			continue
		}
		if strings.HasSuffix(p, "policies.json") {
			shared[p] = policies{}
		} else {
			own[p] = nil
		}
	}
	return own, shared, errors.Join(errs...)
}

// keepOwn makes a file that is ours alone say b (nil = no file).
func (r *FileRegistry) keepOwn(rel string, b []byte) error {
	if b == nil {
		return r.removeFile(rel)
	}
	if cur, err := r.look(rel); err == nil && ready(cur) && bytes.Equal(cur.Data, b) {
		r.seenMu.Lock()
		defer r.seenMu.Unlock()
		r.setWritten(rel, sum(b))
		return nil
	}
	return r.install(rel, b)
}

// Flush renders the image to the policy files and saves the image. It writes
// only files whose content changed, so a file someone edited is put right.
func (r *FileRegistry) Flush() error {
	r.imgMu.Lock()
	defer r.imgMu.Unlock()
	done, err := r.begin()
	if err != nil {
		return err
	}
	defer done()

	var errs []string
	note := func(err error) {
		if err != nil && !slices.Contains(errs, err.Error()) {
			errs = append(errs, err.Error())
		}
	}
	r.img.Keys = r.snapshot()
	own, shared, err := r.wanted()
	note(err)
	var write []string
	for _, p := range slices.Sorted(maps.Keys(own)) {
		if own[p] != nil {
			write = append(write, p)
		}
	}
	for _, p := range slices.Sorted(maps.Keys(shared)) {
		if len(shared[p]) > 0 {
			write = append(write, p)
		}
	}
	if !r.cleaned {
		for p := range own {
			r.clearTemp(filepath.Dir(p))
			r.clearTemp(filepath.Dir(filepath.Dir(p)))
		}
		for p := range shared {
			r.clearTemp(filepath.Dir(p))
		}
		r.cleaned = true
	}
	r.planDirs(write)
	note(r.save())
	failed := map[string]bool{}
	for _, p := range write {
		if own[p] != nil {
			err := r.keepOwn(p, own[p])
			failed[filepath.Dir(p)] = err != nil
			note(err)
		}
	}
	for _, p := range slices.Sorted(maps.Keys(own)) {
		// An older file of Guard's goes only when the new one is there.
		if own[p] == nil && !failed[filepath.Dir(p)] {
			note(r.keepOwn(p, nil))
		}
	}
	for _, p := range slices.Sorted(maps.Keys(shared)) {
		note(r.change(p, shared[p]))
	}
	r.removeEmptyDirs()
	note(r.openDirs())
	note(r.save())
	if len(errs) > 0 {
		return errors.New(strings.Join(errs, "; "))
	}
	return nil
}

// sandboxed reports whether a snap or Flatpak Firefox reads the policy file p.
func (r *FileRegistry) sandboxed(t FileTarget, p string) bool {
	for _, need := range t.Sandboxed[p] {
		if need == "" || r.exists(need) {
			return true
		}
	}
	return false
}

// withStoreURL returns doc with every file: install_url of ExtensionSettings
// replaced by storeURL. doc itself is not changed (other files share it).
func withStoreURL(doc map[string]any, storeURL string) map[string]any {
	es, ok := doc["ExtensionSettings"].(map[string]any)
	if !ok || storeURL == "" {
		return doc
	}
	out := make(map[string]any, len(doc))
	for k, v := range doc {
		out[k] = v
	}
	nes := make(map[string]any, len(es))
	for id, v := range es {
		m, ok := v.(map[string]any)
		u, _ := m["install_url"].(string)
		if !ok || !strings.HasPrefix(u, "file:") {
			nes[id] = v
			continue
		}
		nm := make(map[string]any, len(m))
		for k, x := range m {
			nm[k] = x
		}
		nm["install_url"] = storeURL
		nes[id] = nm
	}
	out["ExtensionSettings"] = nes
	return out
}

// Steady calls f with the policy files we wrote (relative path -> SHA-256).
// No file changes until f returns, so that f can compare them with what a
// browser sees.
func (r *FileRegistry) Steady(f func(written map[string]string)) {
	r.seenMu.RLock()
	defer r.seenMu.RUnlock()
	f(r.img.Written)
}

// Refresh waits until no other Guard process changes policy files, then reads
// its record.
func (r *FileRegistry) Refresh() error {
	r.imgMu.Lock()
	defer r.imgMu.Unlock()
	done, err := r.begin()
	if err != nil {
		return err
	}
	done()
	return nil
}

// Written returns the policy files we wrote: relative path -> SHA-256.
func (r *FileRegistry) Written() map[string]string {
	r.seenMu.RLock()
	defer r.seenMu.RUnlock()
	return maps.Clone(r.img.Written)
}

// Paths returns the policy files currently written (for status and tests).
func (r *FileRegistry) Paths() []string {
	return slices.Sorted(maps.Keys(r.Written()))
}
