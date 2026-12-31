package policy

import (
	"os"
	"time"
)

// Policy files are for Linux; Windows only compiles this package.

func owner(os.FileInfo) (uid, gid int) { return 0, 0 }

func lockDir(string, time.Duration) (unlock func(), err error) { return func() {}, nil }
