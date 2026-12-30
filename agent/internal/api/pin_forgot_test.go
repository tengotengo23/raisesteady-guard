package api

import (
	"net/http"
	"strings"
	"testing"
)

// On Linux an administrator can set a new PIN with sudo. The page that asks for
// the PIN says so. Windows has no such way, so nothing is promised there.
func TestLoginPageTellsHowToReplaceAForgottenPIN(t *testing.T) {
	for _, linux := range []bool{true, false} {
		for _, lang := range []string{"en", "ka", "ru"} {
			r := newRig(t)
			r.s.WholeComputer = linux
			b := &browser{r: r, t: t, cookies: map[string]*http.Cookie{}}
			page := b.send("GET", "/parent?lang="+lang, nil, "").Body.String()
			if !strings.Contains(page, `name="pin"`) {
				t.Fatal("not the login page")
			}
			if got := strings.Contains(page, "sudo raisesteady-guard reset-pin"); got != linux {
				t.Errorf("linux=%v lang=%s: told=%v", linux, lang, got)
			}
		}
	}
}
