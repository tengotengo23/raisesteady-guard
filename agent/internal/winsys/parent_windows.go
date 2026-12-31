package winsys

import (
	"sync/atomic"
	"unsafe"

	"golang.org/x/sys/windows"

	"raisesteady-guard/agent/internal/api"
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

// ParentAccount ties a sign-in to the Windows session of the browser that asks:
// its account, its logon and the time since the last lock or switch of users.
// The session must be in use and unlocked, at the computer's own screen or over
// remote desktop. Some antivirus programs and filters fetch the pages for the
// browsers, as a Windows service; then it is the only session in use. The
// connection is looked up again at the end, with the process still open, so that
// neither can have changed in between.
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
	sid := owner.User.Sid.String()
	var who person
	var ok bool
	if id == 0 && ownService(sid) {
		id, who, ok = onlySession()
	} else {
		who, ok = inUse(id)
		ok = ok && who.sid == sid
	}
	if !ok || who.lock == sessionLocked || parentProcess(remote, port) != pid || parentEpoch.Load() != epoch {
		return ""
	}
	return api.Console{SID: who.sid, ID: id, Logon: who.logon, Epoch: epoch}.Account()
}
