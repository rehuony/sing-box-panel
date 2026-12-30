// SPDX-License-Identifier: GPL-3.0-or-later

package host

import (
	"encoding/json"
	"errors"
	"fmt"
	"io/fs"
	"net/url"
	"os"
	"strings"
)

// ValidateResources applies the same resource policy before checking and
// running native configurations, including those entered as raw JSON.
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
	return checkFields(root, "", document)
}

// Only known read-only inputs can refer to files outside the working
// directory. In particular, DERP writes config_path and CCM/OCM write
// credential_path. Unknown path fields keep the output restrictions.
func inputMode(parent, key string, kind any) PathMode {
	switch key {
	case "certificate_directory_path":
		return PathDirectory
	case "certificate_path", "certificate_authority_path", "client_certificate_path", "client_key_path",
		"key_path", "private_key_path", "static_key_path", "mca_certificate_path", "mca_key_path",
		"crl_path", "secret_path", "mesh_psk_file", "initial_path", "dhcp_lease_files":
		return PathFile
	case "config_path":
		if parent == "ech" {
			return PathFile
		}
	case "path":
		if parent == "rule_set" && kind == "local" || parent == "servers" && kind == "hosts" {
			return PathFile
		}
	}
	return ""
}

func checkFields(root *os.Root, parent string, value any) error {
	switch object := value.(type) {
	case []any:
		for _, child := range object {
			if err := checkFields(root, parent, child); err != nil {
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
			case "masquerade":
				// The file URL shorthand serves the same directory as the object form.
				if rawURL, ok := child.(string); ok {
					if u, err := url.Parse(rawURL); err == nil && u.Scheme == "file" {
						if err := checkPathValue(root, key, u.Path, ""); err != nil {
							return err
						}
					}
				}
			default:
				if key == "path" && (parent == "transport" || parent == "servers" || parent == "outbounds") {
					// Transports, HTTP proxies and DoH use an HTTP request path.
					switch object["type"] {
					case "ws", "http", "httpupgrade", "https", "h3":
						continue
					}
				}
				if key == "path" || key == "directory" || key == "output" || key == "external_ui" || key == "dashboard" ||
					key == "dhcp_lease_files" || strings.HasSuffix(key, "_path") || strings.HasSuffix(key, "_directory") || strings.HasSuffix(key, "_file") {
					if err := checkPathValue(root, key, child, inputMode(parent, key, object["type"])); err != nil {
						return err
					}
				}
			}
			if err := checkFields(root, key, child); err != nil {
				return err
			}
		}
	}
	return nil
}

func checkPathValue(root *os.Root, key string, value any, input PathMode) error {
	switch path := value.(type) {
	case []any:
		for _, item := range path {
			if err := checkPathValue(root, key, item, input); err != nil {
				return err
			}
		}
	case string:
		if path == "" {
			return nil
		}
		if strings.HasPrefix(path, "~") || strings.Contains(path, "$") {
			return fmt.Errorf("%w: %s requires a literal path", ErrInvalidPath, key)
		}
		if input != "" {
			// The core checks required inputs. A path can also be an optional
			// initial rule set or contain a rule-set tag placeholder.
			_, err := resolveInput(root.Name(), path, input)
			if errors.Is(err, fs.ErrNotExist) {
				return nil
			}
			return err
		}
		name, err := resourceName(root.Name(), path)
		if err == nil {
			info, lookup := inspectResource(root, name)
			// The core may create logs, caches and state directories.
			if errors.Is(lookup, fs.ErrNotExist) || lookup == nil && (info.IsDir() || info.Mode().IsRegular()) {
				return nil
			}
		}
		return fmt.Errorf("%w: %s must stay inside %s without links", ErrInvalidPath, key, root.Name())
	}
	return nil
}
