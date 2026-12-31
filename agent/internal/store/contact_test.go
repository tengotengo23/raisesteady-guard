package store

import (
	"testing"
	"time"
)

func TestBrowserContactSeparation(t *testing.T) {
	s, err := Open("", time.Now)
	if err != nil {
		t.Fatal(err)
	}
	s.AddUsage(sid, Usage{Browser: "chromium", ExtensionVersion: "0.9.0"})
	if _, ok := s.LastContact(sid, "chrome"); ok {
		t.Fatal("contact crossed browser")
	}
	if _, ok := s.LastContact("other", "chromium"); ok {
		t.Fatal("contact crossed account")
	}
	s.AddUsage(sid, Usage{Browser: "chrome", ExtensionVersion: "0.7.3"})
	if c, ok := s.LastContact(sid, "chromium"); !ok || c.ExtensionVersion != "0.9.0" {
		t.Fatal("Chromium overwritten")
	}
	if c, ok := s.LastContact(sid, "chrome"); !ok || c.ExtensionVersion != "0.7.3" {
		t.Fatal("Chrome not tracked")
	}
}
