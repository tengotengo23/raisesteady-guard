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
