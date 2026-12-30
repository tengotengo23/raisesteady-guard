//go:build windows

package winsys

import (
	"golang.org/x/sys/windows"
	"raisesteady-guard/agent/internal/api"
	"time"
	"unsafe"
)

// WTSINFOEXW is queried for the physical console, never for the service's
// noninteractive session. Only the level-one prefix through CurrentTime is read.
type wtsLevel1 struct {
	Level                                 uint32
	_                                     uint32
	ID, State, Flags                      uint32
	Station                               [33]uint16
	User                                  [21]uint16
	Domain                                [18]uint16
	Logon, Connect, Disconnect, Last, Now int64
}

var queryConsole = wtsapi32.NewProc("WTSQuerySessionInformationW")

func (*Sys) ActiveConsole() (api.Console, bool) {
	id := windows.WTSGetActiveConsoleSessionId()
	if id == 0 || id == 0xffffffff {
		return api.Console{}, false
	}
	var p *wtsLevel1
	var n uint32
	const infoEx = 25
	ok, _, _ := queryConsole.Call(0, uintptr(id), infoEx, uintptr(unsafe.Pointer(&p)), uintptr(unsafe.Pointer(&n)))
	if ok == 0 || p == nil {
		return api.Console{}, false
	}
	defer windows.WTSFreeMemory(uintptr(unsafe.Pointer(p)))
	if uintptr(n) < unsafe.Sizeof(*p) || p.Level != 1 || p.ID != id || p.State != 0 || p.Flags != 1 || p.Last <= 0 || p.Last > p.Now || p.Logon <= 0 {
		return api.Console{}, false
	}
	var tok windows.Token
	if windows.WTSQueryUserToken(id, &tok) != nil {
		return api.Console{}, false
	}
	defer tok.Close()
	owner, err := tok.GetTokenUser()
	if err != nil || windows.WTSGetActiveConsoleSessionId() != id {
		return api.Console{}, false
	}
	return api.Console{SID: owner.User.Sid.String(), ID: id, Logon: p.Logon, Last: time.Unix(0, (p.Last-116444736000000000)*100)}, true
}
