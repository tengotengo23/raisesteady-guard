package winsys

import "testing"

func TestLoopbackClientPID(t *testing.T) {
	row := []byte{5, 0, 0, 0, 127, 0, 0, 1, 0x30, 0x39, 0, 0, 127, 0, 0, 1, 0x1f, 0x90, 0, 0, 42, 0, 0, 0}
	table := append([]byte{1, 0, 0, 0}, row...)
	const peer = "127.0.0.1:12345"
	if loopbackClientPID(table, peer, 8080) != 42 {
		t.Fatal("client row not found")
	}
	for n := 0; n < len(table); n++ {
		if loopbackClientPID(table[:n], peer, 8080) != 0 {
			t.Fatal("truncated")
		}
	}
	for _, i := range []int{0, 4, 8, 12, 16, 20, 24} {
		bad := append([]byte(nil), table...)
		bad[i] = 0
		if loopbackClientPID(bad, peer, 8080) != 0 {
			t.Fatal("invalid row", i)
		}
	}
	both := append(table, row...)
	both[0] = 2
	if loopbackClientPID(both, peer, 8080) != 0 {
		t.Fatal("ambiguous PID")
	}
	if loopbackClientPID(table, "10.0.0.1:12345", 8080) != 0 || loopbackClientPID(table, peer, 8081) != 0 {
		t.Fatal("wrong endpoint")
	}
}
