//go:build windows

// Package winsys is the Windows side of the agent: registry, processes,
// sessions, accounts, profiles and the service. Adapted from the patterns in
// golang.org/x/sys/windows (svc/example, registry), BSD-3-Clause.
package winsys

import (
	"errors"
	"fmt"
	"strings"
	"sync"

	"unsafe"

	"golang.org/x/sys/windows"
	"golang.org/x/sys/windows/registry"

	"raisesteady-guard/agent/internal/policy"
)

var (
	procRegFlushKey                 = advapi32.NewProc("RegFlushKey")
	procRegSetValueEx               = advapi32.NewProc("RegSetValueExW")
	_                 policy.Syncer = Registry{}
)

// Registry is the real registry. Roots: "HKLM" or "HKU\<name>".
type Registry struct{}

const view = registry.WOW64_64KEY

func split(root, key string) (registry.Key, string, string, error) {
	key = strings.Trim(key, `\`)
	switch {
	case root == "HKLM":
		return registry.LOCAL_MACHINE, key, "", nil
	case strings.HasPrefix(root, `HKU\`):
		sub := strings.TrimPrefix(root, `HKU\`)
		if sub == "" || strings.Contains(sub, `\`) {
			return 0, "", "", errors.New("bad root")
		}
		p := sub
		if key != "" {
			p += `\` + key
		}
		return registry.USERS, p, strings.TrimPrefix(sub, "KG_"), nil
	}
	return 0, "", "", errors.New("bad root")
}

func notFound(err error) bool {
	return errors.Is(err, registry.ErrNotExist) || errors.Is(err, windows.ERROR_FILE_NOT_FOUND) || errors.Is(err, windows.ERROR_PATH_NOT_FOUND)
}

// openKey opens an existing key; a missing one gives policy.ErrNotFound. A policy
// key of a user that shuts SYSTEM out is first repaired as ensureKey does it:
// otherwise its values could be neither read, nor changed, nor removed.
func openKey(root, key string, access uint32) (registry.Key, error) {
	base, p, sid, err := split(root, key)
	if err != nil {
		return 0, err
	}
	k, err := registry.OpenKey(base, p, access|view)
	if errors.Is(err, windows.ERROR_ACCESS_DENIED) && sid != "" && underPolicies(p) && strings.Count(p, `\`) >= 3 {
		if k, err = ensureKey(base, p, sid); err == nil {
			k.Close()
			k, err = registry.OpenKey(base, p, access|view)
		}
	}
	if err != nil && notFound(err) {
		return 0, policy.ErrNotFound
	}
	return k, err
}

// Get implements policy.Registry.
func (Registry) Get(root, key, name string) (policy.Value, error) {
	k, err := openKey(root, key, registry.QUERY_VALUE)
	if err != nil {
		return policy.Value{}, err
	}
	defer k.Close()
	// The value may grow between asking for its size and reading it.
	for size := 256; ; {
		buf := make([]byte, size)
		n, typ, err := k.GetValue(name, buf)
		switch {
		case err == nil:
			return decode(typ, buf[:n]), nil
		case errors.Is(err, registry.ErrShortBuffer) && n > size:
			size = n
		case notFound(err):
			return policy.Value{}, policy.ErrNotFound
		default:
			return policy.Value{}, err
		}
	}
}

// userSDDL is the ACL of every key the agent writes in a user's hive: SYSTEM
// and Administrators full control, the user and restricted code read only,
// inheritance from the parent off.
func userSDDL(sid string) string {
	return "D:P(A;CI;KA;;;SY)(A;CI;KA;;;BA)(A;CI;KR;;;" + sid + ")(A;CI;KR;;;RC)"
}

var privOnce sync.Once

// protect makes SYSTEM the owner of a key and sets userSDDL. Setting the owner
// first (with SeTakeOwnership and SeRestore) works even if someone gave the key
// an ACL that shuts SYSTEM out; the owner may then always rewrite the ACL.
func protect(name, sid string) error {
	privOnce.Do(func() { _ = enablePrivileges("SeTakeOwnershipPrivilege", "SeRestorePrivilege") })
	system, err := windows.CreateWellKnownSid(windows.WinLocalSystemSid)
	if err != nil {
		return err
	}
	if err := windows.SetNamedSecurityInfo(name, windows.SE_REGISTRY_KEY, windows.OWNER_SECURITY_INFORMATION, system, nil, nil, nil); err != nil {
		return fmt.Errorf("owner: %w", err)
	}
	sd, err := windows.SecurityDescriptorFromString(userSDDL(sid))
	if err != nil {
		return err
	}
	dacl, _, err := sd.DACL()
	if err != nil {
		return err
	}
	if err := windows.SetNamedSecurityInfo(name, windows.SE_REGISTRY_KEY,
		windows.DACL_SECURITY_INFORMATION|windows.PROTECTED_DACL_SECURITY_INFORMATION, nil, nil, dacl, nil); err != nil {
		return fmt.Errorf("acl: %w", err)
	}
	return nil
}

// ensureKey opens the key, creating it if needed. In a user's hive every key
// from Software\Policies\<Vendor> down to the key written gets the protected
// ACL (keys that existed before us too), so the user can neither change nor
// delete the policies. The one exception is a Software\Policies\Microsoft key
// that Windows made: its ACL is left as Windows set it. A key that shuts us
// out exists too: protect opens it again.
func ensureKey(base registry.Key, p, sid string) (registry.Key, error) {
	if sid == "" {
		k, _, err := registry.CreateKey(base, p, registry.ALL_ACCESS|view)
		return k, err
	}
	parts := strings.Split(p, `\`)
	// parts[0] is the hive; parts[1:3] are Software\Policies.
	for i := 2; i <= len(parts); i++ {
		cur := strings.Join(parts[:i], `\`)
		depth := i - 3 // 0 = Software\Policies, 1 = vendor, 2 = product
		k, err := registry.OpenKey(base, cur, registry.QUERY_VALUE|view)
		if err == nil {
			k.Close()
		}
		existed := err == nil || errors.Is(err, windows.ERROR_ACCESS_DENIED)
		// Software\Policies itself only when we create it (it normally exists,
		// read-only for the user).
		guarded := underPolicies(cur) && ((depth >= 1 && !(existed && depth == 1 && strings.EqualFold(parts[3], "Microsoft"))) ||
			(depth == 0 && !existed))
		if existed && guarded {
			if err := protect(`USERS\`+cur, sid); err != nil {
				return 0, err
			}
		}
		k, _, err = registry.CreateKey(base, cur, registry.ALL_ACCESS|view)
		if err != nil {
			return 0, err
		}
		if !existed && guarded {
			if err := protect(`USERS\`+cur, sid); err != nil {
				k.Close()
				return 0, err
			}
		}
		if i == len(parts) {
			return k, nil
		}
		k.Close()
	}
	return 0, errors.New("empty key path")
}

func underPolicies(p string) bool {
	// p is "<hive>\Software\Policies[\...]"
	i := strings.Index(p, `\`)
	if i < 0 {
		return false
	}
	rest := strings.ToLower(p[i+1:])
	return rest == `software\policies` || strings.HasPrefix(rest, `software\policies\`)
}

// Set implements policy.Registry.
func (Registry) Set(root, key, name string, v policy.Value) error {
	typ, data, err := encode(v)
	if err != nil {
		return err
	}
	n, err := windows.UTF16PtrFromString(name)
	if err != nil {
		return err
	}
	base, p, sid, err := split(root, key)
	if err != nil {
		return err
	}
	k, err := ensureKey(base, p, sid)
	if err != nil {
		return err
	}
	defer k.Close()
	if r, _, _ := procRegSetValueEx.Call(uintptr(k), uintptr(unsafe.Pointer(n)), 0, uintptr(typ),
		uintptr(unsafe.Pointer(unsafe.SliceData(data))), uintptr(len(data))); r != 0 {
		return windows.Errno(r)
	}
	return nil
}

// Sync implements policy.Syncer. Windows itself writes a hive to the disk some
// time after a change; RegFlushKey returns once the whole hive is there.
func (Registry) Sync(root string) error {
	key := ""
	if root == "HKLM" {
		key = "SOFTWARE" // the root of the hive file that holds the policies
	}
	k, err := openKey(root, key, registry.QUERY_VALUE)
	if err != nil {
		return err
	}
	defer k.Close()
	if r, _, _ := procRegFlushKey.Call(uintptr(k)); r != 0 {
		return windows.Errno(r)
	}
	return nil
}

// DeleteValue implements policy.Registry.
func (Registry) DeleteValue(root, key, name string) error {
	base, p, _, err := split(root, key)
	if err != nil {
		return err
	}
	k, err := registry.OpenKey(base, p, registry.SET_VALUE|view)
	if err != nil {
		if notFound(err) {
			return nil
		}
		return err
	}
	defer k.Close()
	if err := k.DeleteValue(name); err != nil && !notFound(err) {
		return err
	}
	return nil
}

// ValueNames implements policy.Registry.
func (Registry) ValueNames(root, key string) ([]string, error) {
	k, err := openKey(root, key, registry.QUERY_VALUE)
	if err != nil {
		return nil, err
	}
	defer k.Close()
	return k.ReadValueNames(0)
}

// SubKeys implements policy.Registry.
func (Registry) SubKeys(root, key string) ([]string, error) {
	k, err := openKey(root, key, registry.ENUMERATE_SUB_KEYS)
	if err != nil {
		return nil, err
	}
	defer k.Close()
	return k.ReadSubKeyNames(0)
}

// KeyExists implements policy.Registry.
func (Registry) KeyExists(root, key string) bool {
	base, p, _, err := split(root, key)
	if err != nil {
		return false
	}
	k, err := registry.OpenKey(base, p, registry.QUERY_VALUE|view)
	if err != nil {
		return false
	}
	k.Close()
	return true
}

// DeleteKeyIfEmpty implements policy.Registry.
func (Registry) DeleteKeyIfEmpty(root, key string) error {
	base, p, _, err := split(root, key)
	if err != nil {
		return err
	}
	k, err := registry.OpenKey(base, p, registry.QUERY_VALUE|view)
	if err != nil {
		return nil
	}
	info, err := k.Stat()
	k.Close()
	if err != nil || info.SubKeyCount > 0 || info.ValueCount > 0 {
		return nil
	}
	if err := registry.DeleteKey(base, p); err != nil && !notFound(err) {
		return err
	}
	return nil
}

// RootAvailable implements policy.Registry.
func (Registry) RootAvailable(root string) bool {
	if root == "HKLM" {
		return true
	}
	base, p, _, err := split(root, "")
	if err != nil {
		return false
	}
	k, err := registry.OpenKey(base, p, registry.QUERY_VALUE|view)
	if err != nil {
		return false
	}
	k.Close()
	return true
}
