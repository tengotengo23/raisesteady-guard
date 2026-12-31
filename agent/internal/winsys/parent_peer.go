package winsys

import (
	"encoding/binary"
	"net/netip"
)

// The client row of MIB_TCPTABLE_OWNER_PID has six DWORDs. Addresses and
// ports use network byte order. Reject truncated and ambiguous snapshots.
func loopbackClientPID(table []byte, remote string, port int) uint32 {
	addr, err := netip.ParseAddrPort(remote)
	if err != nil || addr.Addr().Unmap() != netip.AddrFrom4([4]byte{127, 0, 0, 1}) || addr.Port() == 0 || port < 1 || port > 65535 || len(table) < 4 {
		return 0
	}
	n := binary.LittleEndian.Uint32(table)
	const width = 24
	if uint64(n)*width > uint64(len(table)-4) {
		return 0
	}
	var pid uint32
	for i := 0; i < int(n); i++ {
		row := table[4+i*width:][:width]
		const localhost = 0x7f000001
		if binary.LittleEndian.Uint32(row) != 5 || binary.BigEndian.Uint32(row[4:]) != localhost ||
			binary.BigEndian.Uint16(row[8:]) != addr.Port() || binary.BigEndian.Uint32(row[12:]) != localhost ||
			int(binary.BigEndian.Uint16(row[16:])) != port {
			continue
		}
		if pid != 0 {
			return 0
		}
		pid = binary.LittleEndian.Uint32(row[20:])
		if pid == 0 {
			return 0
		}
	}
	return pid
}

// person is who is signed in to a session in use, at the computer's own screen
// or over remote desktop.
type person struct {
	sid   string
	logon int64
	lock  uint32
}

// Windows can also answer that it does not know (0xffffffff).
const (
	sessionLocked   = 0
	sessionUnlocked = 1
)

// ownService reports whether an account is one of Windows' own for services.
// Some antivirus programs and filters pass the browsers' pages on that way.
func ownService(sid string) bool {
	return sid == "S-1-5-18" || sid == "S-1-5-19" || sid == "S-1-5-20"
}

// theOne picks the only session with a person in it. With two, nobody can say
// whose browser a service speaks for.
func theOne(ids []uint32, read func(uint32) (person, bool)) (uint32, person, bool) {
	var id uint32
	var who person
	found := false
	for _, i := range ids {
		p, ok := read(i)
		if !ok {
			continue
		}
		if found {
			return 0, person{}, false
		}
		id, who, found = i, p, true
	}
	return id, who, found
}
