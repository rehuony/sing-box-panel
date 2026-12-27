// SPDX-License-Identifier: GPL-3.0-or-later

package host

import (
	"encoding/json"
	"errors"
	"fmt"
	"io/fs"
	"strings"
)

// ValidateResources checks the native config even when it was not built by
// the editor. The only working directory visible to the picker is also the
// one used for relative paths by sing-box.
func ValidateResources(base string, config []byte) error {
	var document map[string]any
	if err := json.Unmarshal(config, &document); err != nil {
		return err
	}
	root, err := openResources(base)
	if err != nil {
		return err
	}
	defer root.Close()
	return checkFields(document, func(key, path string) error {
		if path == "" {
			return nil
		}
		name, err := relative(base, path)
		if err == nil && !strings.HasPrefix(path, "~") && !strings.Contains(path, "$") {
			info, _, lookup := inspect(root, name)
			// Some resources (logs, caches and state directories) are created
			// by the core. Its own check enforces required input files.
			if errors.Is(lookup, fs.ErrNotExist) || lookup == nil && (info.IsDir() || info.Mode().IsRegular()) {
				return nil
			}
		}
		return fmt.Errorf("%w: %s must stay inside %s without links", ErrInvalidPath, key, base)
	})
}

func checkFields(value any, check func(key, path string) error) error {
	switch object := value.(type) {
	case []any:
		for _, child := range object {
			if err := checkFields(child, check); err != nil {
				return err
			}
		}
	case map[string]any:
		for raw, child := range object {
			key := strings.ToLower(raw)
			switch key {
			case "set_system_proxy", "write_to_system", "system_interface", "system":
				// System endpoints and proxy settings change the host outside
				// the transaction managed by the node.
				if child == true {
					return fmt.Errorf("%w: %s cannot be enabled remotely", ErrInvalidPath, key)
				}
			case "external_controller":
				if address, ok := child.(string); ok && strings.ContainsAny(address, "/\\") {
					return fmt.Errorf("%w: %s requires a network address", ErrInvalidPath, key)
				}
			case "network_namespaces":
				if namespaces, ok := child.([]any); ok && len(namespaces) > 0 {
					return fmt.Errorf("%w: %s cannot be configured remotely", ErrInvalidPath, key)
				}
			case "protect_path", "executable_path", "wrapper_path", "netns":
				if child != nil && child != "" {
					return fmt.Errorf("%w: %s cannot be configured remotely", ErrInvalidPath, key)
				}
			case "process_path", "process_path_regex", "tcp_multi_path": // matchers and flags, not filesystem access
				continue
			case "path":
				// Transports and DoH use an HTTP request path.
				switch object["type"] {
				case "ws", "http", "httpupgrade", "https", "h3":
					continue
				}
				if err := checkPathValue(key, child, check); err != nil {
					return err
				}
			case "cache_file", "dashboard":
				if path, ok := child.(string); ok {
					if err := check(key, path); err != nil {
						return err
					}
				}
			default:
				if key == "directory" || key == "output" || key == "external_ui" || key == "dhcp_lease_files" ||
					strings.HasSuffix(key, "_path") || strings.HasSuffix(key, "_directory") || strings.HasSuffix(key, "_file") {
					if err := checkPathValue(key, child, check); err != nil {
						return err
					}
				}
			}
			if err := checkFields(child, check); err != nil {
				return err
			}
		}
	}
	return nil
}

func checkPathValue(key string, value any, check func(string, string) error) error {
	switch paths := value.(type) {
	case string:
		return check(key, paths)
	case []any:
		for _, item := range paths {
			if err := checkPathValue(key, item, check); err != nil {
				return err
			}
		}
	}
	return nil
}
