package linuxsys

import "os"

// This package is for Linux; Windows only compiles it.

func fromAdministrator(os.FileInfo) bool { return false }
