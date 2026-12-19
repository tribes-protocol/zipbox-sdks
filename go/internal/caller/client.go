// Package caller shares request context keys between the CLI and the SDK.
package caller

// CLI marks a request made by the CLI, independent of how its key was created.
type CLI struct{}
