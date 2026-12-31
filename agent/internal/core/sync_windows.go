package core

// SyncDir does nothing on Windows: a folder cannot be opened for writing, and
// NTFS keeps its own journal of renames.
func SyncDir(string) error { return nil }
