package update

import (
	"os"
	"testing"
)

func TestRecoverUpdateRecord(t *testing.T) {
	u := New(t.TempDir(), "0.9.0", nil)
	u.st.Failures = 3
	u.save()
	if err := os.WriteFile(u.statePath(), []byte("{"), 0600); err != nil {
		t.Fatal(err)
	}
	if New(u.dir, u.version, nil).st.Failures != 3 {
		t.Fatal("lost update failure history")
	}
}
