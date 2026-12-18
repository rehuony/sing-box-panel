// SPDX-License-Identifier: GPL-3.0-or-later

package subscription

import (
	"fmt"
	"strings"
)

// PolicyError contains only a field path and a fixed reason, never submitted
// values or URLs. It is safe for authenticated validation UI.
type PolicyError struct {
	Path string `json:"path"`
	Code string `json:"code"`
}

func (e *PolicyError) Error() string {
	return fmt.Sprintf("invalid subscription: %s: %s", e.Path, e.Code)
}
func (e *PolicyError) Unwrap() error      { return ErrInvalidSubscription }
func policyError(path, code string) error { return &PolicyError{Path: path, Code: code} }

func policyID(s string) bool {
	return s != "" && len(s) <= 128 && strings.IndexFunc(s, func(r rune) bool {
		return !(r >= 'a' && r <= 'z' || r >= 'A' && r <= 'Z' || r >= '0' && r <= '9' || r == '_' || r == '-' || r == ':')
	}) < 0
}
