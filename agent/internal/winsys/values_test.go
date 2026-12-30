package winsys

import (
	"bytes"
	"testing"

	"raisesteady-guard/agent/internal/policy"
)

// Whatever another program or an administrator set comes back byte for byte.
func TestRegistryValuesComeBackExactly(t *testing.T) {
	const sz, expand, bin, dword, link, multi, qword = 1, 2, 3, 4, 6, 7, 11
	for _, c := range []struct {
		name string
		typ  uint32
		data []byte
		want policy.Value // zero: kept as it is
	}{
		{"text", sz, wide("secure\x00"), policy.Str("secure")},
		{"empty text", sz, wide("\x00"), policy.Str("")},
		{"text in Georgian and beyond the basic plane", sz, wide("დაცვა 🙂\x00"), policy.Str("დაცვა 🙂")},
		{"text without an end mark", sz, wide("secure"), policy.Value{}},
		{"text with two end marks", sz, wide("secure\x00\x00"), policy.Str("secure\x00")},
		{"text without any data", sz, nil, policy.Value{}},
		{"text with half a character", sz, append(wide("secure\x00"), 7), policy.Value{}},
		{"text with a lone surrogate", sz, []byte{0x00, 0xd8, 0, 0}, policy.Value{}},
		{"text with a variable", expand, wide(`%ProgramFiles%\x` + "\x00"), policy.Value{}},
		{"number", dword, []byte{1, 0, 0, 0}, policy.DW(1)},
		{"large number", dword, []byte{0xff, 0xff, 0xff, 0xff}, policy.DW(0xffffffff)},
		{"short number", dword, []byte{1}, policy.Value{}},
		{"one line", multi, wide(`{"a":1}` + "\x00\x00"), policy.Multi(`{"a":1}`)},
		{"three lines", multi, wide("{\x00\"a\":1\x00}\x00\x00"), policy.Multi("{\n\"a\":1\n}")},
		{"no line at all", multi, wide("\x00"), policy.Value{}},
		{"a line break inside a line", multi, wide("{\n}\x00\x00"), policy.Value{}},
		{"bytes", bin, []byte{0, 1, 2, 255}, policy.Value{}},
		{"no bytes", bin, nil, policy.Value{}},
		{"none", 0, nil, policy.Value{}},
		{"long number", qword, []byte{1, 0, 0, 0, 0, 0, 0, 0}, policy.Value{}},
		{"link", link, wide(`\Registry\x`), policy.Value{}},
		{"unknown type", 0xffff0007, []byte{9}, policy.Value{}},
	} {
		v := decode(c.typ, c.data)
		if c.want.Kind != 0 && !v.Equal(c.want) {
			t.Errorf("%s: %+v, want %+v", c.name, v, c.want)
		}
		if c.want.Kind == 0 && v.Kind != policy.Raw+policy.Kind(c.typ) {
			t.Errorf("%s: taken as %+v", c.name, v)
		}
		typ, data, err := encode(v)
		if err != nil || typ != c.typ || !bytes.Equal(data, c.data) {
			t.Errorf("%s: put back as type %d %v (%v), was type %d %v", c.name, typ, data, err, c.typ, c.data)
		}
	}
	// Records of older versions name an unusual type without its bytes.
	if _, _, err := encode(policy.Value{Kind: policy.Raw + qword}); err == nil {
		t.Error("a value nobody saved was written")
	}
}
