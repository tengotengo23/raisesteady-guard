package main

import (
	"bytes"
	"strings"
	"testing"
)

func TestResetRejectsVisiblePIN(t *testing.T) {
	for _, args := range [][]string{{"--pin", "1357"}, {"-pin=1357"}, {"1357"}, {"--pin-env", "KG_TEST", "--pin=1357"}} {
		var out bytes.Buffer
		if got := run(append([]string{"reset-pin"}, args...), &out, &out); got != exitUsage || strings.Contains(out.String(), "1357") {
			t.Fatal("reset must reject command-line secrets without printing them")
		}
	}
}
