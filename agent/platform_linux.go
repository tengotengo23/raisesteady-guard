//go:build linux

package main

import (
	"bufio"
	"context"
	"errors"
	"fmt"
	"io"
	"os"

	"raisesteady-guard/agent/internal/agent"
	"raisesteady-guard/agent/internal/api"
	"raisesteady-guard/agent/internal/core"
	"raisesteady-guard/agent/internal/linuxsys"

	"golang.org/x/sys/unix"
)

type accountLine = api.LocalAccount

func supported() bool { return true }

func platform(data *core.Data) (agent.System, agent.Services) {
	s := linuxsys.New(dataDir())
	// A snap or Flatpak Firefox cannot read a file of ours: its policy file
	// always names the add-on's addons.mozilla.org address.
	s.StoreURL = data.ExtIDs.FirefoxStoreURL()
	return s, linuxsys.Services{}
}

// openForDesktopUsers opens the parent page for the people at the screen
// (after a new install: the first-run setup is there) and returns how many.
func openForDesktopUsers(sys agent.System, exe string) int {
	s, ok := sys.(*linuxsys.Sys)
	if !ok {
		return 0
	}
	n := 0
	for _, u := range s.DesktopUsers() {
		if s.OpenPageFor(u, exe) == nil {
			n++
		}
	}
	return n
}

// openPage is `raisesteady-guard open-page`: an ordinary user's command
// behind the app-menu shortcut and the sign-in entry.
func openPage(_ agent.System, wait, login bool, stderr io.Writer) int {
	if err := linuxsys.NewOpener().Open(wait, login); err != nil {
		fmt.Fprintln(stderr, err)
		return exitError
	}
	return exitOK
}

func lastInput(stderr io.Writer) int {
	fmt.Fprintln(stderr, "This command works on Windows only.")
	return exitUsage
}

func isAdmin() bool { return os.Geteuid() == 0 }

func isService() bool { return linuxsys.IsService() }

func runService(body func(ctx context.Context, logon <-chan string) error) error {
	return linuxsys.RunService(body)
}

func dataDir() string { return "/var/lib/raisesteady-guard" }

const adminHint = "Please run this with sudo."

// canResetPin: sudo can remove Guard without the PIN, so it may replace the PIN too.
const canResetPin = true

// Linux browsers read policies for the whole computer, so every person's
// account is protected.
func checkAccounts(s string) (string, error) {
	if s == "" || s == "all" {
		return "all", nil
	}
	return "", errors.New("on Linux the browser settings apply to every account: use --accounts all")
}

// The package puts the signed Firefox add-on next to the program.
const defaultXPIPath = "/usr/lib/raisesteady-guard/raisesteady-guard.xpi"

func stdinIsTerminal() bool {
	_, err := unix.IoctlGetTermios(0, unix.TCGETS)
	return err == nil
}

// readSecret reads a line from the terminal with echo off.
func readSecret(in *bufio.Reader) (string, error) {
	old, err := unix.IoctlGetTermios(0, unix.TCGETS)
	if err == nil {
		quiet := *old
		quiet.Lflag &^= unix.ECHO
		if unix.IoctlSetTermios(0, unix.TCSETS, &quiet) == nil {
			defer unix.IoctlSetTermios(0, unix.TCSETS, old)
		}
	}
	line, err := in.ReadString('\n')
	if err != nil && line == "" {
		return "", err
	}
	return line, nil
}

func langFromEnv() string { return linuxsys.LangFromEnv(os.Getenv) }
