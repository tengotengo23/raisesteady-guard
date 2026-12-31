package policy

import (
	"bytes"
	"encoding/json"
	"maps"
	"os"
	"path/filepath"
	"slices"
	"strings"
)

// A browser reads more policy files than Guard's. This file keeps what an
// administrator or another program says in them in force next to Guard:
//
// Chromium takes every file in its managed folder, whatever the name. Of two
// files that set the same policy the last one in the order of the names wins,
// and a list is one policy: Guard's list of add-ons would switch off those of
// an earlier file, and a later file would switch off Guard's.
//
// Firefox reads the policies.json in its install folder only while there is
// none in /etc.

// lastFile is the name of Guard's file in a managed folder where a file that
// comes after OurFile sets one of Guard's policies.
const lastFile = "zzz-" + OurFile

// beside reads the other files in a managed folder that a browser can read.
func (r *FileRegistry) beside(dir string) map[string]policies {
	out := map[string]policies{}
	list, _ := os.ReadDir(r.abs(dir))
	for _, e := range list {
		n := e.Name()
		if n == OurFile || n == lastFile || strings.HasPrefix(n, tempPrefix) {
			continue
		}
		s, err := readFile(filepath.Join(r.abs(dir), n))
		if err != nil || !s.open() {
			continue
		}
		var pol policies
		if json.Unmarshal(plainJSON(s.Data), &pol) == nil && len(pol) > 0 { // else Chromium ignores it too
			out[n] = pol
		}
	}
	return out
}

// fit gives doc, Guard's policies for the managed folder of rel, the name and
// the content that let the other files there hold as well.
func (r *FileRegistry) fit(rel string, doc map[string]any) (string, map[string]any) {
	dir := filepath.Dir(rel)
	at := filepath.Join(dir, OurFile)
	theirs := map[string][]string{} // what the last of the other files lists
	others := r.beside(dir)
	for _, f := range slices.Sorted(maps.Keys(others)) {
		var too []string
		for _, n := range slices.Sorted(maps.Keys(others[f])) {
			mine, set := doc[n]
			if !set || n == "3rdparty" { // that one is read add-on by add-on
				continue
			}
			too = append(too, n)
			if _, list := mine.([]any); !list {
				continue
			}
			delete(theirs, n)
			var items []string
			if json.Unmarshal(others[f][n], &items) == nil && r.trusted(filepath.Join(dir, f)) {
				theirs[n] = items
			}
		}
		if len(too) == 0 || f < OurFile {
			continue
		}
		at = filepath.Join(dir, lastFile)
		if _, known := r.img.Written[at]; known {
			continue
		}
		if f > lastFile {
			r.notef("%s: the browser reads this file after Guard's, so its %s holds and Guard's does not. An administrator can take that out of the file.", r.abs(filepath.Join(dir, f)), strings.Join(too, ", "))
		} else {
			r.notef("%s sets %s too, so Guard's own file is %s now: the browser takes the last one", r.abs(filepath.Join(dir, f)), strings.Join(too, ", "), r.abs(at))
		}
	}
	if len(theirs) == 0 {
		return at, doc
	}
	out := maps.Clone(doc)
	for n, items := range theirs {
		all := slices.Clone(doc[n].([]any))
		for _, x := range items {
			if !slices.ContainsFunc(all, func(y any) bool { return sameItem(x, y) }) {
				all = append(all, x)
			}
		}
		out[n] = all
	}
	return at, out
}

// sameItem reports whether two list items mean the same add-on ("<id>" or
// "<id>;<address>") or are the same.
func sameItem(x string, y any) bool {
	s, ok := y.(string)
	if !ok {
		return false
	}
	a, _, _ := strings.Cut(x, ";")
	b, _, _ := strings.Cut(s, ";")
	return a == b
}

// behind is what Firefox takes from its install folder while there is no file
// at rel. A file there hides it, so Guard's has to say the same.
func (r *FileRegistry) behind(rel string) policies {
	for _, t := range r.Targets {
		for _, p := range t.Behind[rel] {
			s, err := readFile(r.abs(p))
			if err != nil || !s.open() || !r.trusted(p) {
				continue
			}
			if _, pol, ok := policiesIn(s.Data); ok && len(pol) > 0 {
				return pol
			}
		}
	}
	return nil
}

// trusted reports whether only an administrator can change what stands at rel.
func (r *FileRegistry) trusted(rel string) bool {
	for p := rel; p != "." && p != "/"; p = filepath.Dir(p) {
		fi, err := os.Stat(r.abs(p))
		if err != nil {
			return false
		}
		if uid, _ := owner(fi); uid != max(os.Geteuid(), 0) || fi.Mode().Perm()&0o022 != 0 {
			return false
		}
	}
	return true
}

// copied reports whether pol holds nothing but policies Guard took over from
// an install folder.
func copied(pol policies, behind []policies) bool {
	for n, v := range pol {
		if !slices.ContainsFunc(behind, func(b policies) bool { return sameJSON(v, b[n]) }) {
			return false
		}
	}
	return true
}

// plainJSON turns the JSON that Chromium accepts, with comments and a comma
// after the last item, into the plain kind.
func plainJSON(b []byte) []byte {
	b = bytes.TrimPrefix(b, []byte("\ufeff"))
	out := make([]byte, 0, len(b))
	comma := -1       // where out has a comma with nothing after it yet
	last := byte(',') // the last character that counts
	for i := 0; i < len(b); i++ {
		c := b[i]
		switch rest := b[i:]; {
		case bytes.HasPrefix(rest, []byte("//")):
			n := bytes.IndexByte(rest, '\n')
			if n < 0 {
				return out
			}
			i += n - 1
			continue
		case bytes.HasPrefix(rest, []byte("/*")):
			n := bytes.Index(rest[2:], []byte("*/"))
			if n < 0 {
				return nil
			}
			i += n + 3
			continue
		case c == ' ', c == '\t', c == '\r', c == '\n':
			out = append(out, c)
			continue
		case c == '"':
			n := 1
			for n < len(rest) && rest[n] != '"' {
				if rest[n] == '\\' {
					n++
				}
				n++
			}
			if n >= len(rest) {
				return nil
			}
			out = append(out, rest[:n]...)
			i += n
		case c == ',' && last != ',' && last != '[' && last != '{':
			comma = len(out)
		case (c == ']' || c == '}') && comma >= 0:
			out[comma] = ' '
		}
		if c != ',' {
			comma = -1
		}
		out, last = append(out, c), c
	}
	return out
}
