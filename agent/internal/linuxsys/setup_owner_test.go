//go:build !windows

package linuxsys

import "testing"

func TestSetupOwner(t *testing.T) {
	root := t.TempDir()
	write(t, root, "etc/passwd", passwd)
	write(t, root, "etc/group", "wheel:x:10:mum\n")
	f := FS{Root: root}
	if f.setupOwner() != "1000" || f.setupOwner("0", "1000") != "1000" || f.setupOwner("1234") != "" {
		t.Fatal("installer or sole administrator misidentified")
	}
	write(t, root, "etc/group", "wheel:x:10:mum,kid\n")
	if f.setupOwner() != "" || f.setupOwner("1000") != "1000" {
		t.Fatal("an ambiguous installation requires the specific installer")
	}
}

func TestSetupOwnerConnection(t *testing.T) {
	f := FS{Root: t.TempDir()}
	const remote = "127.0.0.1:12345"
	for _, file := range []string{"tcp", "tcp6"} {
		ip := "0100007F"
		if file == "tcp6" {
			ip = "0000000000000000FFFF0000" + ip
		}
		path := "proc/net/" + file
		line := "  5: " + ip + ":3039 " + ip + ":1F90 "
		write(t, f.Root, path, line+"06 0:0 00:0 0 1001 0 10\n"+line+"01 0:0 00:0 0 1000 0 99\n")
		if !f.SetupAllowed(remote, 8080, "1000") || f.SetupAllowed(remote, 8080, "1001") ||
			f.SetupAllowed(remote, 8080, "") || f.SetupAllowed(remote, 8081, "1000") ||
			f.SetupAllowed("127.0.0.1:12346", 8080, "1000") || f.SetupAllowed("10.0.0.1:12345", 8080, "1000") {
			t.Fatal("wrong first-run access for", file)
		}
		write(t, f.Root, path, "")
		if f.SetupAllowed(remote, 8080, "1000") {
			t.Fatal("missing socket accepted")
		}
	}
}
