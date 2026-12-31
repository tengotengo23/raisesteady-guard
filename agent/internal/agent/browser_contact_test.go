package agent

import (
	"testing"
	"time"

	"raisesteady-guard/agent/internal/api"
	"raisesteady-guard/agent/internal/store"
)

func TestBrowserContactRetainsLastObservedVersionWhenStale(t *testing.T) {
	sys, svc, d, paths := setup(t)
	now := time.Date(2026, 12, 20, 13, 0, 0, 0, time.UTC)
	clock := func() time.Time { return now }
	if _, err := Install(sys, svc, d, paths, InstallOptions{Accounts: kidOn, Band: "9-12", Pin: "2468"}, clock); err != nil {
		t.Fatal(err)
	}
	a, err := Load(sys, d, paths, clock)
	if err != nil {
		t.Fatal(err)
	}
	a.Detect()
	chrome := func() api.BrowserStatus {
		for _, c := range a.BrowserStatus() {
			if c.Name == "Google Chrome" {
				return c
			}
		}
		t.Fatal("Chrome missing")
		return api.BrowserStatus{}
	}
	a.Store.AddUsage(kidOn, store.Usage{Browser: "chrome", ExtensionVersion: "0.4.3"})
	a.last.Errors = []string{"write policy files: unavailable"}
	if c := chrome(); c.State != "unverified" || c.LastContact == "" {
		t.Errorf("contact must not confirm policy after a failed write: %+v", c)
	}
	if r := a.Apply(false); len(r.Errors) != 0 {
		t.Fatal("retry failed")
	}
	now = now.Add(ActiveWithin)
	if c := chrome(); c.State != "active" || c.ExtensionVersion != "0.4.3" || c.AgoMin != 15 {
		t.Errorf("at the recent contact boundary: %+v", c)
	}
	now = now.Add(time.Minute)
	if c := chrome(); c.State != "set" || c.ExtensionVersion != "0.4.3" || c.AgoMin != 16 {
		t.Errorf("after contact expired: %+v", c)
	}
	now = now.Add(-20 * time.Minute)
	if c := chrome(); c.State == "active" || c.AgoMin < 0 {
		t.Errorf("future contact treated as active: %+v", c)
	}
}
