package agent

import (
	"crypto/sha256"
	"encoding/json"
	"errors"
	"fmt"
	"raisesteady-guard/agent/internal/api"
	"raisesteady-guard/agent/internal/policy"
	"strings"
)

func choice(path string, v any, undo bool) api.PolicyChoice {
	data, _ := json.Marshal(v)
	return api.PolicyChoice{Path: path, Value: string(data), Seen: fmt.Sprintf("%x", sha256.Sum256([]byte(fmt.Sprint(path, "|", string(data), "|", undo)))), Undo: undo}
}
func registryChoice(r policy.Record, undo bool) api.PolicyChoice {
	return choice(strings.Join([]string{r.Root, r.Key, r.Name}, "\\"), r.Val, undo)
}
func (a *Agent) ReviewPolicies() []api.PolicyChoice {
	a.applyMu.Lock()
	defer a.applyMu.Unlock()
	reg := a.Sys.Reg()
	var out []api.PolicyChoice
	if f, ok := reg.(*policy.FileRegistry); ok {
		for _, u := range f.Review() {
			if len(u.Values) > 0 {
				out = append(out, choice("/"+u.File, u.Values, false))
			}
			if u.Undo {
				out = append(out, choice("/"+u.File, u, true))
			}
		}
		return out
	}
	for _, r := range a.st.Policy.Records {
		if r.Unsure {
			v, err := reg.Get(r.Root, r.Key, r.Name)
			if err == nil && v.Equal(r.Val) {
				out = append(out, registryChoice(r, false))
			}
		}
	}
	for _, r := range a.st.Restore {
		out = append(out, registryChoice(r, true))
	}
	return out
}

// Never take a path or a registry value from the caller. Recompute the
// selection, compare the displayed version and use only the saved record.
// RebuiltPolicies names the browser settings files whose original an older
// version of Guard did not keep. The parent page says so.
func (a *Agent) RebuiltPolicies() []string {
	a.applyMu.Lock()
	defer a.applyMu.Unlock()
	if f, ok := a.Sys.Reg().(*policy.FileRegistry); ok {
		return f.Rebuilt()
	}
	return nil
}

func (a *Agent) DecidePolicy(action, seen string) error {
	a.applyMu.Lock()
	defer a.applyMu.Unlock()
	if a.Config().SetupPending || (action != policy.Keep && action != policy.Remove && action != policy.Undo) {
		return policy.ErrChanged
	}
	reg := a.Sys.Reg()
	if f, ok := reg.(*policy.FileRegistry); ok {
		for _, u := range f.Review() {
			if action == policy.Undo {
				if !u.Undo || choice("/"+u.File, u, true).Seen != seen {
					continue
				}
			} else if len(u.Values) == 0 || choice("/"+u.File, u.Values, false).Seen != seen {
				continue
			}
			return f.Decide(u.File, action, u.Values)
		}
		return policy.ErrChanged
	}
	if action == policy.Undo {
		for i, r := range a.st.Restore {
			if registryChoice(r, true).Seen != seen || !reg.RootAvailable(r.Root) {
				continue
			}
			v, err := reg.Get(r.Root, r.Key, r.Name)
			if errors.Is(err, policy.ErrNotFound) {
				if err = reg.Set(r.Root, r.Key, r.Name, r.Val); err != nil {
					return err
				}
			} else if err != nil || !v.Equal(r.Val) {
				return policy.ErrChanged
			}
			if syncer, ok := reg.(policy.Syncer); ok {
				if err := syncer.Sync(r.Root); err != nil {
					return err
				}
			}
			// Removal may still be pending or the active configuration may
			// require the same value. Return ownership to the earlier writer.
			for j := range a.st.Policy.Records {
				p := &a.st.Policy.Records[j]
				if registryChoice(*p, true).Seen == seen {
					p.Prev = &r.Val
					p.Unsure = true
				}
			}
			a.st.Restore = append(a.st.Restore[:i], a.st.Restore[i+1:]...)
			return a.saveState()
		}
		return policy.ErrChanged
	}
	for i := range a.st.Policy.Records {
		r := &a.st.Policy.Records[i]
		if !r.Unsure || registryChoice(*r, false).Seen != seen {
			continue
		}
		v, err := reg.Get(r.Root, r.Key, r.Name)
		if err != nil || !v.Equal(r.Val) {
			return policy.ErrChanged
		}
		before := *r
		if action == policy.Remove {
			a.st.Restore = append(a.st.Restore, before)
			r.Prev = nil
		}
		r.Unsure = false
		if e := a.saveState(); e != nil {
			*r = before
			if action == policy.Remove {
				a.st.Restore = a.st.Restore[:len(a.st.Restore)-1]
			}
			return e
		}
		c := a.Config()
		result := a.applyLocked(policy.Build(a.inputs(c), a.targets(c)), false)
		if len(result.Errors) > 0 {
			return errors.New("policy update incomplete")
		}
		return nil
	}
	return policy.ErrChanged
}
