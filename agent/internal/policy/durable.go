package policy

// How Guard changes a file below /etc: the new one is written beside its
// place, pushed to the disk and only then moved there, so a browser never
// reads half a file and a power cut leaves the old one or the new one.

import (
	"bytes"
	"errors"
	"fmt"
	"io/fs"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"syscall"
	"time"

	"raisesteady-guard/agent/internal/core"
)

// What can stand at a policy path.
const (
	kindNone = "none"
	kindFile = "file"
	kindLink = "link"
)

// fileState is what stands at a path, with all that is needed to put it back
// as it was.
type fileState struct {
	Kind  string            `json:"kind"`
	Data  []byte            `json:"data,omitempty"` // of a link: the file it points to
	Link  string            `json:"link,omitempty"`
	Mode  uint32            `json:"mode,omitempty"` // of a link: of the file it points to
	UID   int               `json:"uid,omitempty"`
	GID   int               `json:"gid,omitempty"`
	MTime time.Time         `json:"mtime,omitzero"`
	Attrs map[string][]byte `json:"attrs,omitempty"`
}

// same reports whether both have the same content (not the same mode or owner).
func (s fileState) same(o fileState) bool {
	return s.Kind == o.Kind && s.Link == o.Link && (s.Kind == kindLink || bytes.Equal(s.Data, o.Data))
}

// open reports whether every account can read the file.
func (s fileState) open() bool { return s.Kind != kindNone && s.Mode&0o004 != 0 }

// maxPolicyFile is far above any real policy file; Guard keeps a copy of the
// original in its record, so it must not swallow anything huge.
const maxPolicyFile = 4 << 20

// look reads what stands at rel. It never follows a link unseen: Guard must
// not write into a file that belongs to something else.
func (r *FileRegistry) look(rel string) (fileState, error) {
	p := r.abs(rel)
	fi, err := os.Lstat(p)
	if errors.Is(err, fs.ErrNotExist) {
		return fileState{Kind: kindNone}, nil
	}
	if err != nil {
		return fileState{}, err
	}
	if fi.Mode()&fs.ModeSymlink != 0 {
		link, err := os.Readlink(p)
		if err != nil {
			return fileState{}, err
		}
		return r.linked(rel, link)
	}
	s, err := readFile(p)
	if err == nil {
		s.Attrs = readAttrs(p)
	}
	return s, err
}

// linked is a link at rel with the file it points to, if there is one.
func (r *FileRegistry) linked(rel, link string) (fileState, error) {
	p := filepath.Join(r.Root, link)
	if !filepath.IsAbs(link) {
		dir := filepath.Dir(r.abs(rel))
		if real, err := filepath.EvalSymlinks(dir); err == nil {
			dir = real // "../x" counts from the real folder
		}
		p = filepath.Join(dir, link)
	}
	s, err := readFile(p)
	if errors.Is(err, fs.ErrNotExist) {
		s, err = fileState{}, nil // points nowhere
	}
	s.Kind, s.Link = kindLink, link
	return s, err
}

// readFile reads an ordinary file and its properties.
func readFile(p string) (fileState, error) {
	fi, err := os.Stat(p)
	if err != nil {
		return fileState{}, err
	}
	if !fi.Mode().IsRegular() || fi.Size() > maxPolicyFile {
		return fileState{}, fmt.Errorf("%s is not an ordinary policy file, so Guard leaves it as it is", p)
	}
	s := fileState{Kind: kindFile, Mode: uint32(fi.Mode().Perm()), MTime: fi.ModTime()}
	s.UID, s.GID = owner(fi)
	s.Data, err = os.ReadFile(p)
	return s, err
}

// ready reports whether s is a file as Guard writes it: readable by every
// account and writable by the service alone.
func ready(s fileState) bool {
	return s.Kind == kindFile && s.Mode == 0o644 && s.UID == max(os.Geteuid(), 0)
}

// tempPrefix starts the name of every file Guard has not moved into place yet.
const tempPrefix = ".raisesteady-guard-"

// install puts b at rel, readable by every account.
func (r *FileRegistry) install(rel string, b []byte) error {
	if err := r.mkdirs(rel); err != nil {
		return err
	}
	fill := func(f *os.File) error {
		if _, err := f.Write(b); err != nil {
			return err
		}
		return f.Chmod(0o644) // the service runs with UMask=0077
	}
	dir := filepath.Dir(r.abs(rel))
	if filepath.Base(dir) == "managed" {
		// Chromium reads every file in this folder, also one a power cut left.
		if err := r.place(rel, filepath.Dir(dir), sum(b), fill); !errors.Is(err, syscall.EXDEV) {
			return err
		}
	}
	return r.place(rel, dir, sum(b), fill)
}

// putBack returns rel to what others had there.
func (r *FileRegistry) putBack(rel string, s fileState) error {
	if s.Kind == kindNone {
		return r.removeFile(rel)
	}
	if err := r.mkdirs(rel); err != nil {
		return err
	}
	dir := filepath.Dir(r.abs(rel))
	if s.Kind == kindLink {
		tmp := filepath.Join(dir, tempPrefix+"link")
		_ = os.Remove(tmp)
		if err := os.Symlink(s.Link, tmp); err != nil {
			return err
		}
		defer os.Remove(tmp)
		return r.swap(rel, "", func() error { return r.rename(tmp, r.abs(rel)) })
	}
	return r.place(rel, dir, "", func(f *os.File) error {
		if _, err := f.Write(s.Data); err != nil {
			return err
		}
		// The content must be right; owner, label and time as far as the
		// system allows. The mode comes after the owner, which can clear it.
		owned := f.Chown(s.UID, s.GID)
		if err := f.Chmod(fs.FileMode(s.Mode)); err != nil {
			return err
		}
		err := errors.Join(owned, writeAttrs(f.Name(), s.Attrs))
		if !s.MTime.IsZero() {
			err = errors.Join(err, os.Chtimes(f.Name(), time.Time{}, s.MTime))
		}
		if err != nil {
			r.notef("%s is back with its content, but not every property: %v", r.abs(rel), err)
		}
		return nil
	})
}

// place writes a new file in the folder stage and moves it to rel. hash is
// what Written shows for rel from then on ("" = no longer Guard's file).
func (r *FileRegistry) place(rel, stage, hash string, fill func(*os.File) error) error {
	f, err := os.CreateTemp(stage, tempPrefix+"*")
	if err != nil {
		return err
	}
	defer os.Remove(f.Name())
	err = fill(f)
	if err == nil {
		err = f.Sync()
	}
	if cerr := f.Close(); err == nil {
		err = cerr
	}
	if err != nil {
		return err
	}
	return r.swap(rel, hash, func() error { return r.rename(f.Name(), r.abs(rel)) })
}

// swap runs the one step that changes what a browser reads and gives Written
// the new hash in the same moment, so nobody compares the new file with the
// old file's hash.
func (r *FileRegistry) swap(rel, hash string, step func() error) error {
	if err := func() error {
		r.seenMu.Lock()
		defer r.seenMu.Unlock()
		if err := step(); err != nil {
			return err
		}
		r.setWritten(rel, hash)
		return nil
	}(); err != nil {
		return err
	}
	return core.SyncDir(filepath.Dir(r.abs(rel)))
}

func (r *FileRegistry) setWritten(rel, hash string) {
	if hash == "" {
		delete(r.img.Written, rel)
	} else {
		r.img.Written[rel] = hash
	}
}

// removeFile deletes the file at rel, if there is one.
func (r *FileRegistry) removeFile(rel string) error {
	if _, err := os.Lstat(r.abs(rel)); errors.Is(err, fs.ErrNotExist) {
		r.seenMu.Lock()
		defer r.seenMu.Unlock()
		r.setWritten(rel, "")
		return nil
	}
	return r.swap(rel, "", func() error {
		if err := r.remove(r.abs(rel)); err != nil && !errors.Is(err, fs.ErrNotExist) {
			return err
		}
		return nil
	})
}

// missingDirs lists the folders above rel that do not exist, deepest first.
func (r *FileRegistry) missingDirs(rel string) []string {
	var out []string
	for d := filepath.Dir(rel); d != "." && d != "/" && !r.exists(d); d = filepath.Dir(d) {
		out = append(out, d)
	}
	return out
}

// planDirs notes the folders Guard is about to make, before it makes them:
// after a power cut it still knows that they are its own.
func (r *FileRegistry) planDirs(rels []string) {
	for _, rel := range rels {
		for _, d := range r.missingDirs(rel) {
			if !slices.Contains(r.img.Dirs, d) {
				r.img.Dirs = append(r.img.Dirs, d)
			}
		}
	}
}

// mkdirs makes the folders above rel and records each one it made.
func (r *FileRegistry) mkdirs(rel string) error {
	missing := r.missingDirs(rel)
	for _, d := range slices.Backward(missing) {
		if err := os.Mkdir(r.abs(d), 0o755); errors.Is(err, fs.ErrExist) {
			continue
		} else if err != nil {
			return err
		}
		// The service runs with UMask=0077; browsers run as the child and must read these.
		if err := os.Chmod(r.abs(d), 0o755); err != nil {
			return err
		}
		if !slices.Contains(r.img.Dirs, d) {
			r.img.Dirs = append(r.img.Dirs, d)
		}
	}
	return nil
}

// removeEmptyDirs removes the folders we created once nothing is left in them.
func (r *FileRegistry) removeEmptyDirs() {
	r.sortDirs()
	var keep []string
	for _, d := range r.img.Dirs {
		if r.dirInUse(d) {
			keep = append(keep, d)
			continue
		}
		if err := os.Remove(r.abs(d)); err != nil && !errors.Is(err, fs.ErrNotExist) {
			keep = append(keep, d)
		}
	}
	r.img.Dirs = keep
}

// sortDirs puts the deepest folders first, always in the same order.
func (r *FileRegistry) sortDirs() {
	slices.SortFunc(r.img.Dirs, func(a, b string) int {
		if len(a) != len(b) {
			return len(b) - len(a)
		}
		return strings.Compare(a, b)
	})
}

func (r *FileRegistry) dirInUse(d string) bool {
	for p := range r.img.Written {
		if strings.HasPrefix(p, d+string(filepath.Separator)) {
			return true
		}
	}
	return false
}

// clearTemp removes what a power cut left of an earlier change in dir.
func (r *FileRegistry) clearTemp(dir string) {
	list, _ := os.ReadDir(r.abs(dir))
	for _, e := range list {
		if strings.HasPrefix(e.Name(), tempPrefix) && !e.IsDir() {
			_ = os.Remove(filepath.Join(r.abs(dir), e.Name()))
		}
	}
}

// openDirs opens Guard's own folders again, should somebody have closed them:
// a browser runs as the child and must read what is in them.
func (r *FileRegistry) openDirs() error {
	var errs []error
	for _, d := range r.img.Dirs {
		if fi, err := os.Stat(r.abs(d)); err == nil && fi.Mode().Perm()&0o005 != 0o005 {
			errs = append(errs, os.Chmod(r.abs(d), 0o755))
		}
	}
	return errors.Join(errs...)
}

// Closed names the policy files that are right and still of no use: a folder
// above them, not made by Guard, is closed to other accounts (file -> folder).
// Guard leaves such a folder as it is; an administrator can open it.
func (r *FileRegistry) Closed() map[string]string {
	out := map[string]string{}
	for _, rel := range r.Paths() {
		for d := filepath.Dir(rel); d != "." && d != "/"; d = filepath.Dir(d) {
			need := fs.FileMode(0o001)
			if filepath.Base(d) == "managed" {
				need = 0o005 // Chromium lists this folder
			}
			fi, err := os.Stat(r.abs(d))
			if err != nil || fi.Mode().Perm()&need == need {
				continue
			}
			if _, list := readAttrs(r.abs(d))["system.posix_acl_access"]; !list { // a list may let the child in
				out[rel] = d
			}
		}
	}
	return out
}

// keptCopy comes between a file's name and the digest in the name of its copy.
const keptCopy = ".kept-"

// setAside keeps a copy of text Guard cannot use beside the policy file.
func (r *FileRegistry) setAside(rel string, b []byte, why string) {
	p := r.abs(rel) + keptCopy + sum(b)[:8]
	if err := core.WriteFileAtomic(p, b); err != nil {
		r.notef("%s: %s; no copy could be kept: %v", r.abs(rel), why, err)
		return
	}
	r.notef("%s: %s; a copy is in %s", r.abs(rel), why, p)
}
