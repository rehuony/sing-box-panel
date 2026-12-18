// SPDX-License-Identifier: GPL-3.0-or-later

// Rendering emits public client subscriptions from one final sing-box startup
// document. Callers must pass bytes frozen in an activation bundle.
package subscription

import (
	"errors"
	"fmt"
)

const maximumOutbounds = MaximumNodes

var (
	ErrInvalidStartup      = errors.New("invalid final startup JSON")
	ErrInvalidSubscription = errors.New("invalid subscription")
)

// RenderFormat identifies a public subscription wire format.
type RenderFormat string

const (
	RenderFormatSingBox RenderFormat = "sing-box"
	RenderFormatMihomo  RenderFormat = "mihomo"
	RenderFormatLoon    RenderFormat = "loon"
)

// RenderRequest names the client a rendering of a fleet node's configuration is for.
type RenderRequest struct {
	Format RenderFormat
}

// RenderDiagnostic identifies an omitted node by its zero-based position in the
// renderer input. It does not repeat its tag, address, or credentials.
type RenderDiagnostic struct {
	Collection Collection     `json:"collection"`
	ItemIndex  int            `json:"item_index"`
	Format     RenderFormat   `json:"format"`
	Code       DiagnosticCode `json:"code"`
}

// RenderResult owns the rendered public bytes and stable diagnostics.
type RenderResult struct {
	Format      RenderFormat       `json:"format"`
	MediaType   string             `json:"media_type"`
	Content     []byte             `json:"content"`
	NodeCount   int                `json:"node_count"`
	Diagnostics []RenderDiagnostic `json:"diagnostics"`
	// PreviewDiagnostics is explicitly projected only by authenticated preview.
	// Public output and diagnostic serialization never include node identities.
	PreviewDiagnostics []PreviewDiagnostic `json:"-"`
	// carried holds the pool node IDs the output contains.
	carried map[string]bool
}

// PreviewDiagnostic adds actionable context without reflecting configuration values.
// FieldPath refers to the renderer input, not a line in the generated output.
type PreviewDiagnostic struct {
	RenderDiagnostic
	// OriginNodeID and OriginNodeName name the node whose applied
	// configuration a local inbound diagnostic is about.
	OriginNodeID   string `json:"origin_node_id,omitempty"`
	OriginNodeName string `json:"origin_node_name,omitempty"`
	NodeID         string `json:"node_id,omitempty"`
	NodeName       string `json:"node_name,omitempty"`
	NodeType       string `json:"node_type,omitempty"`
	FieldPath      string `json:"field_path,omitempty"`
	Reason         string `json:"reason,omitempty"`
}

// RenderValidationError exposes a stable reason code without reflecting input data.
type RenderValidationError struct {
	scope error
	code  string
}

func (err *RenderValidationError) Error() string {
	return fmt.Sprintf("%v: %s", err.scope, err.code)
}

func (err *RenderValidationError) Unwrap() error {
	return err.scope
}

// Code returns the stable validation failure code.
func (err *RenderValidationError) Code() string {
	if err == nil {
		return ""
	}
	return err.code
}

func invalidStartup(code string) error {
	return &RenderValidationError{scope: ErrInvalidStartup, code: code}
}

func invalidSubscription(code string) error {
	return &RenderValidationError{scope: ErrInvalidSubscription, code: code}
}
