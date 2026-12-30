// SPDX-License-Identifier: GPL-3.0-or-later

package cliui

import (
	"errors"
	"io"
	"strings"

	"github.com/rehuony/sing-box-panel/internal/instancefiles"
	"github.com/rehuony/sing-box-panel/internal/systemd"
)

// WriteInventory emits the available paths even when inspection failed.
// Structured output skips building the text tree for large inventories.
func WriteInventory(out io.Writer, format Format, report interface{ InventoryText(Style) string }, inspectErr error) error {
	var text string
	if format == Text {
		text = report.InventoryText(NewStyle(out, format))
	}
	err := Write(out, format, report, text)
	return errors.Join(Fail(ErrorValidation, "instance_files_unavailable", inspectErr), err)
}

// Inventory is the common text view for system df and the prune preview.
type Inventory struct {
	Config, Executable, Service string
	Entries                     []TreeEntry
	Warnings                    []string
	Preview, Removable          bool
}

func (style Style) Inventory(report Inventory) string {
	heading := style.Title("Instance files")
	if report.Preview {
		heading = style.Warning("Cleanup preview — no changes")
	}
	fields := Fields(
		Field{Label: "Config", Value: report.Config},
		Field{Label: "Executable", Value: style.Path(report.Executable)},
		Field{Label: "Service", Value: report.Service},
	)
	var notes []string
	for _, warning := range report.Warnings {
		notes = append(notes, style.Warning("Warning:")+" "+warning)
	}
	if len(notes) == 0 {
		switch {
		case !report.Removable:
			notes = append(notes, "No removable resources remain for this instance.")
		case report.Preview:
			notes = append(notes, style.Warning("Pass --yes to stop this instance and permanently delete its settings and all data."))
		}
	}
	return Section(heading, fields, style.Tree(report.Entries), Lines(notes...))
}

// InstanceEntry displays only measured directories. Retained directories
// outside the data tree can have contents that were not inventoried.
func InstanceEntry(entry instancefiles.Entry) TreeEntry {
	var labels []string
	switch entry.State {
	case "file":
	case "directory":
		if entry.Empty != nil && *entry.Empty {
			labels = append(labels, "empty")
		}
	case "symlink":
		labels = append(labels, "link")
	default:
		labels = append(labels, entry.State)
	}
	switch entry.Role {
	case "panel executable", "executable":
		labels = append(labels, "executable")
	case "cleanup history":
		labels = append(labels, "history")
	case "historical path; ownership unconfirmed":
		labels = append(labels, "historical; confirm ownership")
	case "panel settings", "settings":
		labels = append(labels, "settings")
	case "instance data directory", "data directory":
		labels = append(labels, "data")
	}
	if entry.Cleanup == "retain" || entry.Role == "executable" {
		labels = append(labels, "retained")
	}
	return TreeEntry{Path: entry.Path, Label: strings.Join(labels, ", "), Directory: entry.State == "directory",
		Size: entry.Bytes, Sized: entry.State == "file" || (entry.State == "directory" && entry.Cleanup != "retain")}
}

// ServiceEntry keeps systemd's own paths distinct from removable instance files.
func ServiceEntry(file systemd.FileStatus, scope systemd.Scope, matches bool) TreeEntry {
	label := "service"
	if scope != "" {
		label += ", " + string(scope)
	}
	switch {
	case file.State == "enablement link":
		label += ", enablement link"
	case file.Retained:
		label += ", retained"
	case !matches || !file.Managed:
		label += ", outside scope"
	}
	return TreeEntry{Path: file.Path, Label: label, Directory: file.State == "directory" || file.State == "runtime directory"}
}
