package api

import (
	"encoding/json"
	"fmt"
	"net/http"
	"net/url"
	"reflect"
	"strings"
	"testing"
)

func TestStudyProfileTopicSettings(t *testing.T) {
	r := newRig(t)
	for i := range r.cfg.Accounts {
		a := &r.cfg.Accounts[i]
		a.TutorEnabled = true
		a.StudyEnabled = true
		a.OptIn = map[string]bool{"nasa": i == 0, "politics": i == 1}
	}
	check := func() {
		t.Helper()
		for _, a := range r.cfg.Accounts {
			reply := r.do(req{path: "/v1/state", token: a.Token})
			var state struct {
				Study *studyStatus `json:"study"`
			}
			if reply.Code != 200 || json.Unmarshal(reply.Body.Bytes(), &state) != nil ||
				state.Study == nil || !reflect.DeepEqual(state.Study.Cats, a.Cats()) {
				t.Fatal("managed lesson missing the current profile's topic settings")
			}
		}
	}
	check()
	old := r.cfg.SettingsVersion
	r.cfg.SettingsVersion++
	r.cfg.Accounts[0].OptIn["nasa"] = false
	check()
	input := fmt.Sprintf(`{"version":%d,"lang":"en","subject":"math"}`, old)
	if got := r.do(req{method: "POST", path: "/v1/study", token: tokA, body: input}); got.Code != 403 {
		t.Fatal("accepted a turn with stale topic controls")
	}
	b := &browser{r: r, t: t, cookies: map[string]*http.Cookie{}}
	b.login("2468")
	w := b.send("POST", "/parent/lesson", url.Values{"csrf": {b.csrf()}, "a": {"0"}}, base)
	cats, _ := json.Marshal(r.cfg.Accounts[0].Cats())
	if w.Code != 200 || !strings.Contains(w.Body.String(), `"cats":`+string(cats)) ||
		!strings.Contains(w.Body.String(), "globalThis.KGTopics") {
		t.Fatal("local parent-launched study is missing the signed-in profile's topic rules")
	}
}
