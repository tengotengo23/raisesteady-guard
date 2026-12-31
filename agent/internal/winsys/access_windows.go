//go:build windows

package winsys

import (
	"context"
	"errors"
	"fmt"
	"os"
	"os/exec"
	"syscall"
	"time"
	"unsafe"

	"golang.org/x/sys/windows"

	"raisesteady-guard/agent/internal/api"
)

// The part of WTSINFOEXW up to the current time. Last stays 0 for a person at
// the computer's own screen: Windows fills it in for remote desktop only.
type wtsLevel1 struct {
	Level                                 uint32
	_                                     uint32
	ID, State, Flags                      uint32
	Station                               [33]uint16
	User                                  [21]uint16
	Domain                                [18]uint16
	Logon, Connect, Disconnect, Last, Now int64
}

var (
	querySession     = wtsapi32.NewProc("WTSQuerySessionInformationW")
	user32           = windows.NewLazySystemDLL("user32.dll")
	getLastInputInfo = user32.NewProc("GetLastInputInfo")
)

// inUse reads who is signed in to a session that is in use now, locked or not.
// A session in the background is not in use.
func inUse(id uint32) (person, bool) {
	var p *wtsLevel1
	var n uint32
	const infoEx = 25
	ok, _, _ := querySession.Call(0, uintptr(id), infoEx, uintptr(unsafe.Pointer(&p)), uintptr(unsafe.Pointer(&n)))
	if ok == 0 || p == nil {
		return person{}, false
	}
	defer windows.WTSFreeMemory(uintptr(unsafe.Pointer(p)))
	if uintptr(n) < unsafe.Sizeof(*p) || p.Level != 1 || p.ID != id || p.State != windows.WTSActive || p.Logon <= 0 {
		return person{}, false
	}
	sid, err := SessionSID(id)
	if err != nil {
		return person{}, false
	}
	return person{sid: sid, logon: p.Logon, lock: p.Flags}, true
}

// onlySession is the one session in use, if there is exactly one.
func onlySession() (uint32, person, bool) {
	var list *windows.WTS_SESSION_INFO
	var n uint32
	if windows.WTSEnumerateSessions(0, 0, 1, &list, &n) != nil || list == nil {
		return 0, person{}, false
	}
	defer windows.WTSFreeMemory(uintptr(unsafe.Pointer(list)))
	var ids []uint32
	for _, s := range unsafe.Slice(list, n) {
		if s.State == windows.WTSActive {
			ids = append(ids, s.SessionID)
		}
	}
	return theOne(ids, inUse)
}

// LogTo names where ActiveConsole reports what went wrong.
func (s *Sys) LogTo(logf func(string, ...any)) { s.logf = logf }

// ActiveConsole is the person at the computer's own screen, with the screen
// unlocked, and when the keyboard or mouse was last used there. That time can
// be a few seconds behind; ActiveConsoleNow asks Windows again.
func (s *Sys) ActiveConsole() (api.Console, bool)    { return s.console(false) }
func (s *Sys) ActiveConsoleNow() (api.Console, bool) { return s.console(true) }

func (s *Sys) console(fresh bool) (api.Console, bool) {
	epoch := parentEpoch.Load()
	id := windows.WTSGetActiveConsoleSessionId()
	if id == 0 || id == 0xffffffff {
		return api.Console{}, false
	}
	who, ok := inUse(id)
	if !ok || who.lock != sessionUnlocked {
		return api.Console{}, false
	}
	last := s.input.read(id, who.logon, time.Now(), fresh, func() (uint32, uint32, bool) {
		last, count, err := askLastInput(id)
		if err != nil && s.logf != nil {
			s.logf("last use of the keyboard or mouse: %v", err)
		}
		return last, count, err == nil
	})
	if last.IsZero() || windows.WTSGetActiveConsoleSessionId() != id || parentEpoch.Load() != epoch {
		return api.Console{}, false
	}
	return api.Console{SID: who.sid, ID: id, Logon: who.logon, Epoch: epoch, Last: last}, true
}

// askLastInput runs this program for a moment in the session, with the rights
// of the person signed in there. Windows answers GetLastInputInfo only for the
// session that asks, and a service has one of its own. The exit code is the
// answer: Windows passes no open file or pipe on to another session. The person
// could give a wrong answer; a hand on the mouse would do the same.
func askLastInput(id uint32) (last, count uint32, err error) {
	exe, err := os.Executable()
	if err != nil {
		return 0, 0, err
	}
	var tok windows.Token
	if err := windows.WTSQueryUserToken(id, &tok); err != nil {
		return 0, 0, err
	}
	defer tok.Close()
	ctx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
	defer cancel()
	cmd := exec.CommandContext(ctx, exe, LastInputCommand)
	cmd.Env = []string{} // nothing the person set; Go adds SYSTEMROOT
	cmd.SysProcAttr = &syscall.SysProcAttr{
		Token: syscall.Token(tok), HideWindow: true,
		CreationFlags: windows.DETACHED_PROCESS, NoInheritHandles: true,
	}
	count = uint32(windows.DurationSinceBoot() / time.Millisecond)
	err = cmd.Run()
	if ctx.Err() != nil {
		return 0, 0, errors.New("no answer in time")
	}
	var exit *exec.ExitError
	if err != nil && !errors.As(err, &exit) {
		return 0, 0, err
	}
	last = uint32(cmd.ProcessState.ExitCode())
	if last <= 2 { // our own exit codes: no answer
		return 0, 0, fmt.Errorf("the question ended with exit code %d", last)
	}
	return last, count, nil
}

// LastInputCommand is the command that answers askLastInput.
const LastInputCommand = "last-input"

// LastInput is that command: Windows' count of the last key press or mouse move
// in this session as the exit code, or 1 without an answer.
func LastInput() int {
	info := struct{ size, count uint32 }{size: 8}
	if getLastInputInfo.Find() != nil {
		return 1
	}
	if ok, _, _ := getLastInputInfo.Call(uintptr(unsafe.Pointer(&info))); ok == 0 {
		return 1
	}
	return int(info.count)
}
