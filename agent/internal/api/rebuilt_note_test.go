package api

import (
	"strings"
	"testing"
)

// A file that version 0.7.3 rewrote is named on the parent page, with the
// command for a backup, after the sign-in only and only while it is one.
func TestParentPageNamesRewrittenFiles(t *testing.T) {
	r := newRig(t)
	const file = "/etc/firefox/policies/policies.json"
	files := []string{file}
	r.s.RebuiltPolicies = func() []string { return files }

	if page := newBrowser(t, r).send("GET", "/parent", nil, "").Body.String(); strings.Contains(page, "rebuilt-note") || strings.Contains(page, file) {
		t.Fatal("shown before the sign-in")
	}
	b := newBrowser(t, r)
	if w := b.login("2468"); w.Code != 303 {
		t.Fatalf("login: %d", w.Code)
	}
	for _, lang := range []string{"en", "ka", "ru"} {
		page := b.send("GET", "/parent?lang="+lang, nil, "").Body.String()
		for _, want := range []string{`id="rebuilt-note"`, "sudo cp -a BACKUP " + file, T(lang, "rebuiltFile"), T(lang, "rebuiltBackup")} {
			if !strings.Contains(page, want) {
				t.Errorf("%s: the page lacks %q", lang, want)
			}
		}
	}
	files = nil
	if page := b.send("GET", "/parent", nil, "").Body.String(); strings.Contains(page, "rebuilt-note") {
		t.Error("shown although every file is an original")
	}
	r.s.RebuiltPolicies = nil // Windows
	if page := b.send("GET", "/parent", nil, "").Body.String(); strings.Contains(page, "rebuilt-note") {
		t.Error("shown without such files")
	}
}
