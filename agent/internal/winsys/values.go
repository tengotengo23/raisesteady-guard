package winsys

import (
	"bytes"
	"encoding/base64"
	"encoding/binary"
	"errors"
	"strings"
	"unicode/utf16"

	"raisesteady-guard/agent/internal/policy"
)

const rawMark = "="

// decode turns the bytes of a registry value into a policy value. The three
// types Guard writes come out readable. What would not come back from that form
// byte for byte (another type, a text without its end mark) is kept as it is,
// so that removal can put it back exactly. It never equals a value of ours.
func decode(typ uint32, data []byte) policy.Value {
	var v policy.Value
	switch policy.Kind(typ) {
	case policy.String:
		v = policy.Str(strings.TrimSuffix(text(data), "\x00"))
	case policy.DWord:
		if len(data) == 4 {
			v = policy.DW(binary.LittleEndian.Uint32(data))
		}
	case policy.MultiSZ:
		v = policy.Multi(strings.ReplaceAll(strings.TrimSuffix(text(data), "\x00\x00"), "\x00", "\n"))
	}
	if t, b, err := encode(v); err == nil && t == typ && bytes.Equal(b, data) {
		return v
	}
	return policy.Value{Kind: policy.Raw + policy.Kind(typ), S: rawMark + base64.StdEncoding.EncodeToString(data)}
}

// encode gives the registry type and the bytes of a policy value.
func encode(v policy.Value) (uint32, []byte, error) {
	switch v.Kind {
	case policy.String:
		return uint32(v.Kind), wide(v.S + "\x00"), nil
	case policy.DWord:
		return uint32(v.Kind), binary.LittleEndian.AppendUint32(nil, v.D), nil
	case policy.MultiSZ:
		return uint32(v.Kind), wide(strings.ReplaceAll(v.S, "\n", "\x00") + "\x00\x00"), nil
	}
	if b64, ok := strings.CutPrefix(v.S, rawMark); ok && v.Kind >= policy.Raw {
		data, err := base64.StdEncoding.DecodeString(b64)
		return uint32(v.Kind - policy.Raw), data, err
	}
	return 0, nil, errors.New("unsupported value kind")
}

func wide(s string) []byte {
	var b []byte
	for _, u := range utf16.Encode([]rune(s)) {
		b = binary.LittleEndian.AppendUint16(b, u)
	}
	return b
}

func text(b []byte) string {
	u := make([]uint16, len(b)/2)
	for i := range u {
		u[i] = binary.LittleEndian.Uint16(b[2*i:])
	}
	return string(utf16.Decode(u))
}
