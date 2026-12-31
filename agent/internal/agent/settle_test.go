package agent

import (
	"errors"
	"io/fs"
	"os"
	"path/filepath"
	"reflect"
	"testing"

	"raisesteady-guard/agent/internal/policy"
)

// settling is a service manager that can wait until the new program is on the
// disk for good, as the one on Linux can.
type settling struct {
	*fakeSvc
	asked []string
	at    func() error
}

func (s *settling) Settle(exe string) error {
	s.asked = append(s.asked, exe)
	return s.at()
}

// picture is all that Guard keeps and writes: its files byte for byte, the
// browsers' settings, and whether the service that ran was left alone.
type picture struct {
	files   map[string]string
	rules   map[string]policy.Value
	stops   int
	running bool
}

func (c *pc) picture() picture {
	c.Helper()
	p := picture{files: map[string]string{}, rules: c.sys.reg.Dump(), stops: c.svc.stops, running: c.svc.running}
	err := filepath.WalkDir(c.p.Dir, func(path string, e fs.DirEntry, err error) error {
		if err != nil || e.IsDir() {
			return err
		}
		b, err := os.ReadFile(path)
		p.files[filepath.Base(path)] = string(b)
		return err
	})
	if err != nil && !errors.Is(err, os.ErrNotExist) {
		c.Fatal(err)
	}
	return p
}

// takingOver are the four ways a new program takes over from the one before.
var takingOver = map[string]struct {
	installed bool
	do        func(*pc, Services) error
}{
	"first package":     {false, (*pc).pack},
	"package update":    {true, (*pc).pack},
	"first command":     {false, (*pc).command},
	"command once more": {true, (*pc).command},
}

func (c *pc) pack(s Services) error {
	_, _, err := PackageInstall(c.sys, s, c.data, c.p, "new.exe", nil)
	return err
}

func (c *pc) command(s Services) error {
	_, err := Install(c.sys, s, c.data, c.p, InstallOptions{Accounts: kidOn, Band: "9-12", Pin: "2468", ExePath: "new.exe"}, nil)
	return err
}

// A disk may keep what Guard flushes (its records and the browsers' settings)
// and lose a program that was copied a moment before: btrfs does. After a power
// cut the older program would then run on the records of the newer one. So the
// program is made to last first, while nothing has changed yet.
func TestProgramLastsBeforeAnythingChanges(t *testing.T) {
	t.Parallel()
	for name, tc := range takingOver {
		t.Run(name, func(t *testing.T) {
			t.Parallel()
			c := newPC(t)
			if tc.installed {
				c.must(c.install)
				c.must(c.older)
			}
			was := c.picture()
			s := &settling{fakeSvc: c.svc}
			s.at = func() error {
				if now := c.picture(); !reflect.DeepEqual(now, was) {
					t.Errorf("something changed before the program was on the disk: %d files (%d before), %d stops (%d before)",
						len(now.files), len(was.files), now.stops, was.stops)
				}
				return nil
			}
			c.must(func() error { return tc.do(c, s) })
			if len(s.asked) != 1 || s.asked[0] != "new.exe" {
				t.Errorf("asked to make these last: %q, want the new program once", s.asked)
			}
			if !c.svc.running {
				t.Error("the service does not run")
			}
		})
	}
}

// A full or failing disk may not hold the program at all. Then nothing changes
// and the service that runs goes on.
func TestProgramThatCannotLastChangesNothing(t *testing.T) {
	t.Parallel()
	for name, tc := range takingOver {
		t.Run(name, func(t *testing.T) {
			t.Parallel()
			c := newPC(t)
			if tc.installed {
				c.must(c.install)
				c.must(c.older)
			}
			was, full := c.picture(), errors.New("no space left on device")
			err := tc.do(c, &settling{fakeSvc: c.svc, at: func() error { return full }})
			if !errors.Is(err, full) {
				t.Errorf("error %v, want the reason", err)
			}
			if now := c.picture(); !reflect.DeepEqual(now, was) {
				t.Errorf("something changed: %d files (%d before), %d stops (%d before), running %v (%v before)",
					len(now.files), len(was.files), now.stops, was.stops, now.running, was.running)
			}
		})
	}
}
