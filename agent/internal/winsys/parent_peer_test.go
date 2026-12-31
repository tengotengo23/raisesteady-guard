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

func TestTheOneSession(t *testing.T) {
	read := func(id uint32) (person, bool) {
		if id >= 10 { // nobody is signed in there
			return person{}, false
		}
		return person{sid: "S-1-5-21-1", logon: int64(id)}, true
	}
	for _, c := range []struct {
		ids  []uint32
		want uint32
		ok   bool
	}{
		{nil, 0, false},
		{[]uint32{10, 11}, 0, false},
		{[]uint32{2}, 2, true},
		{[]uint32{10, 3, 11}, 3, true},
		{[]uint32{2, 3}, 0, false},
		{[]uint32{2, 10, 3, 4}, 0, false},
	} {
		id, who, ok := theOne(c.ids, read)
		if id != c.want || ok != c.ok || ok != (who.sid != "") || ok && who.logon != int64(c.want) {
			t.Errorf("%v: session %d %+v %v", c.ids, id, who, ok)
		}
	}
}

func TestOwnService(t *testing.T) {
	for sid, want := range map[string]bool{
		"S-1-5-18": true, "S-1-5-19": true, "S-1-5-20": true,
		"": false, "S-1-5-1": false, "S-1-5-180": false, "S-1-5-32-544": false,
		"S-1-5-21-1-2-3-1001": false, "S-1-5-21-1-2-3-18": false, "S-1-5-80-1-2-3-4-5": false,
	} {
		if ownService(sid) != want {
			t.Errorf("%q: %v", sid, !want)
		}
	}
}
