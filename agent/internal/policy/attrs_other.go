//go:build !linux

package policy

// Labels and access lists are kept on Linux, the only system with policy files.

func readAttrs(string) map[string][]byte { return nil }

func writeAttrs(string, map[string][]byte) error { return nil }
