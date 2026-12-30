package agent

import (
	"raisesteady-guard/agent/internal/policy"
	"testing"
)

func TestRegistryDecisionRequiresCurrentEvidence(t *testing.T) {
	for _, action := range []string{policy.Keep, policy.Remove} {
		sys, svc, d, p := setup(t)
		if _, e := Install(sys, svc, d, p, InstallOptions{Accounts: kidOn, Band: "9-12", Pin: "2468"}, nil); e != nil {
			t.Fatal(e)
		}
		a, e := Load(sys, d, p, nil)
		if e != nil {
			t.Fatal(e)
		}
		if len(a.st.Policy.Records) == 0 {
			t.Fatal("missing records")
		}
		r := &a.st.Policy.Records[0]
		r.Unsure = true
		orig := r.Val
		r.Prev = &orig
		choices := a.ReviewPolicies()
		if len(choices) != 1 {
			t.Fatal("missing review")
		}
		if a.DecidePolicy(action, "old") == nil || !r.Unsure {
			t.Fatal("stale review accepted")
		}
		if e = a.DecidePolicy(action, choices[0].Seen); e != nil {
			t.Fatal(e)
		}
		if a.DecidePolicy(action, choices[0].Seen) == nil {
			t.Fatal("replay accepted")
		}
		a, e = Load(sys, d, p, nil)
		if e != nil {
			t.Fatal(e)
		}
		left := a.ReviewPolicies()
		if action == policy.Keep {
			if len(left) != 0 {
				t.Fatal("keep not persisted")
			}
		} else {
			if len(left) != 1 || !left[0].Undo {
				t.Fatal("undo missing")
			}
			if e = a.DecidePolicy(policy.Undo, left[0].Seen); e != nil {
				t.Fatal(e)
			}
			if a.DecidePolicy(policy.Undo, left[0].Seen) == nil {
				t.Fatal("undo replay accepted")
			}
		}
	}
}
