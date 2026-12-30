package linuxsys

import (
	"bufio"
	"fmt"
	"io"
	"net/netip"
	"os"
	"path/filepath"
	"strconv"
	"strings"
)

// SetupOwner runs once, in the privileged package installer. Prefer the
// invoking user. A graphical package manager may supply no invoking uid.
// In that case require a single identifiable local administrator.
func (f FS) SetupOwner() string {
	return f.setupOwner(os.Getenv("SUDO_UID"), os.Getenv("PKEXEC_UID"))
}

// Fall back only when one active local desktop belongs to an administrator.
func (f FS) desktopOwner(users []User) string {
	admins := f.Admins()
	var owner string
	for _, user := range users {
		if !admins[user.Name] {
			continue
		}
		id := strconv.Itoa(user.UID)
		if owner != "" && owner != id {
			return ""
		}
		owner = id
	}
	return owner
}

func (f FS) setupOwner(ids ...string) string {
	for _, id := range ids {
		if id == "" || id == "0" {
			continue
		}
		n, err := strconv.Atoi(id)
		if err != nil || n < 1 {
			return ""
		}
		if _, ok := f.UserByUID(n); !ok {
			return ""
		}
		return strconv.Itoa(n)
	}
	var only string
	for _, a := range f.LocalAccounts() {
		if a.Admin {
			if only != "" {
				return ""
			}
			only = a.SID
		}
	}
	return only
}

// SetupAllowed checks the client side of this live connection. Anyone on
// the machine can use loopback, including a standard child account. A
// first-run form, cookie or request header alone cannot identify the user.
// If the kernel does not expose the socket, use the root-only CLI setup.
func (f FS) SetupAllowed(remote string, port int, owner string) bool {
	return owner != "" && f.ParentAccount(remote, port) == owner
}

// ParentAccount looks up the browser socket, not the service socket. The
// same account can reconnect from another port without trusting a header.
func (f FS) ParentAccount(remote string, port int) string {
	client, err := netip.ParseAddrPort(remote)
	if err != nil || client.Addr().Unmap().String() != "127.0.0.1" || client.Port() == 0 || port < 1 || port > 65535 {
		return ""
	}
	// On supported Linux architectures /proc/net/tcp uses little-endian
	// words. A browser can also open a dual-stack socket with mapped IPv4.
	for _, table := range []struct{ file, ip string }{
		{"tcp", "0100007F"},
		{"tcp6", "0000000000000000FFFF00000100007F"},
	} {
		r, err := os.Open(filepath.Join(f.Root, "proc/net", table.file))
		if err != nil {
			continue
		}
		local := fmt.Sprintf("%s:%04X", table.ip, client.Port())
		peer := fmt.Sprintf("%s:%04X", table.ip, port)
		uid := connectionUID(r, local, peer)
		r.Close()
		if uid != "" {
			if _, err := strconv.ParseUint(uid, 10, 32); err == nil {
				return uid
			}
			return ""
		}
	}
	return ""
}

// A session cookie alone does not establish a local administrator.
func (f FS) AdminConnection(remote string, port int) bool {
	for _, a := range f.LocalAccounts() {
		if a.Admin && f.SetupAllowed(remote, port, a.SID) {
			return true
		}
	}
	return false
}

func connectionUID(r io.Reader, local, peer string) string {
	sc := bufio.NewScanner(r)
	for sc.Scan() {
		line := strings.Fields(sc.Text())
		if len(line) >= 10 && line[1] == local && line[2] == peer && line[3] == "01" && line[9] != "0" {
			return line[7]
		}
	}
	return ""
}
