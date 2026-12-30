package winsys

import (
	"fmt"
	"sync/atomic"
	"unsafe"

	"golang.org/x/sys/windows"
)

var getParentTCPTable = windows.NewLazySystemDLL("iphlpapi.dll").NewProc("GetExtendedTcpTable")
var parentEpoch atomic.Uint64

func parentProcess(remote string, port int) uint32 {
	const ownerPIDConnections = 4 // TCP_TABLE_OWNER_PID_CONNECTIONS
	n := uint32(16 * 1024)
	for i := 0; i < 3 && n >= 4 && n <= 16<<20; i++ {
		buf := make([]byte, n)
		ret, _, _ := getParentTCPTable.Call(uintptr(unsafe.Pointer(&buf[0])), uintptr(unsafe.Pointer(&n)), 0, windows.AF_INET, ownerPIDConnections, 0)
		if ret == uintptr(windows.ERROR_INSUFFICIENT_BUFFER) {
			continue
		}
		if ret != 0 || n > uint32(len(buf)) {
			return 0
		}
		return loopbackClientPID(buf[:n], remote, port)
	}
	return 0
}

// ParentAccount ties the browser's process token to the unlocked local
// console and its logon instance. Re-read the row with the process handle
// open to reject an expired connection or an intervening PID change.
func (s *Sys) ParentAccount(remote string, port int) string {
	epoch := parentEpoch.Load()
	pid := parentProcess(remote, port)
	if pid == 0 {
		return ""
	}
	h, err := windows.OpenProcess(windows.PROCESS_QUERY_LIMITED_INFORMATION, false, pid)
	if err != nil {
		return ""
	}
	defer windows.CloseHandle(h)
	var id uint32
	if windows.ProcessIdToSessionId(pid, &id) != nil {
		return ""
	}
	var token windows.Token
	if windows.OpenProcessToken(h, windows.TOKEN_QUERY, &token) != nil {
		return ""
	}
	defer token.Close()
	owner, err := token.GetTokenUser()
	if err != nil {
		return ""
	}
	console, ok := s.ActiveConsole()
	if !ok || console.ID != id || owner.User.Sid.String() != console.SID || parentProcess(remote, port) != pid || parentEpoch.Load() != epoch {
		return ""
	}
	return fmt.Sprintf("%s/%d/%d/%d", console.SID, id, console.Logon, epoch)
}
