// SPDX-License-Identifier: GPL-3.0-or-later

package cliui

import (
	"path/filepath"
	"slices"
	"strings"
)

// TreeEntry is one reported path of a file tree. Label holds its
// comma-separated labels; Sized marks Size as the path's known size.
type TreeEntry struct {
	Path      string
	Label     string
	Directory bool
	Size      int64
	Sized     bool
}

type treeNode struct {
	path      string
	labels    []string
	children  []*treeNode
	directory bool
	reported  bool
	size      string
}

// Tree groups only reported paths, sorted by name. Unlabeled ancestors are
// structural and a chain of them is shown as one line; rendering never
// inspects the filesystem or expands a symlink's target. Sizes come from the
// inventory so text and structured reports use the same totals.
func (style Style) Tree(entries []TreeEntry) string {
	nodes := make(map[string]*treeNode)
	var roots []*treeNode
	var ensure func(string) *treeNode
	ensure = func(path string) *treeNode {
		if node, ok := nodes[path]; ok {
			return node
		}
		node := &treeNode{path: path}
		nodes[path] = node
		if parent := filepath.Dir(path); parent != path {
			parentNode := ensure(parent)
			parentNode.children = append(parentNode.children, node)
		} else {
			roots = append(roots, node)
		}
		return node
	}
	sizeWidth := 0
	for _, entry := range entries {
		node := ensure(filepath.Clean(entry.Path))
		node.reported = true
		if entry.Label != "" {
			node.labels = append(node.labels, entry.Label)
		}
		node.directory = node.directory || entry.Directory
		if entry.Sized {
			node.size = FormatBytes(entry.Size)
			// Align the tree with the values in the summary above it.
			sizeWidth = max(sizeWidth, len("Executable"), len(node.size))
		}
	}
	for _, node := range nodes {
		slices.Sort(node.labels)
		node.labels = slices.Compact(node.labels)
		slices.SortFunc(node.children, func(a, b *treeNode) int { return strings.Compare(a.path, b.path) })
	}
	slices.SortFunc(roots, func(a, b *treeNode) int { return strings.Compare(a.path, b.path) })
	var text strings.Builder
	var write func(*treeNode, string, string, string)
	write = func(node *treeNode, name, prefix, branch string) {
		// Keep the filesystem root visible; compact only the branches below it.
		for branch != "" && !node.reported && len(node.children) == 1 {
			node = node.children[0]
			name = filepath.Join(name, filepath.Base(node.path))
		}
		if node.directory || !node.reported {
			if !strings.HasSuffix(name, string(filepath.Separator)) {
				name += string(filepath.Separator)
			}
			name = style.paint(codeDirectory, name)
		}
		if sizeWidth > 0 {
			size := node.size
			if branch == "" && size == "" {
				size = "Size"
			}
			text.WriteString(strings.Repeat(" ", sizeWidth-len(size)))
			if node.directory || branch == "" {
				size = style.Title(size)
			}
			text.WriteString(size + "  ")
		}
		text.WriteString(style.paint(codeMuted, prefix+branch) + name)
		if len(node.labels) > 0 {
			text.WriteString(" " + style.Label(strings.Join(node.labels, ", ")))
		}
		text.WriteByte('\n')
		switch branch {
		case "├── ":
			prefix += "│   "
		case "└── ":
			prefix += "    "
		}
		for i, child := range node.children {
			childBranch := "├── "
			if i == len(node.children)-1 {
				childBranch = "└── "
			}
			write(child, filepath.Base(child.path), prefix, childBranch)
		}
	}
	for i, root := range roots {
		if i > 0 {
			text.WriteByte('\n')
		}
		write(root, root.path, "", "")
	}
	return strings.TrimSuffix(text.String(), "\n")
}
