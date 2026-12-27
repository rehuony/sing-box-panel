// SPDX-License-Identifier: GPL-3.0-or-later

package agent

import (
	"context"
	"crypto/ed25519"
	"fmt"
	"time"

	"github.com/rehuony/sing-box-panel/internal/nodeapi"
	"github.com/rehuony/sing-box-panel/internal/sing-box-node/hostnetwork"
	"github.com/rehuony/sing-box-panel/internal/sing-box-node/settings"
)

func panelClient(url string) (*nodeapi.Client, error) {
	return nodeapi.NewClientWithDialer(url, hostnetwork.DirectDialer(15*time.Second))
}

func networkOwner(enrollment settings.Enrollment) string {
	return fmt.Sprintf("%s/%s/%x", enrollment.PanelID, enrollment.NodeID, enrollment.Key.Public().(ed25519.PublicKey))
}

func (link *Link) NetworkOwner() string {
	enrollment, _, _ := link.current()
	if enrollment == nil {
		return ""
	}
	return networkOwner(*enrollment)
}

// CheckConnection performs the usual proof on a brand new socket. The
// panel verifies it without displacing the session asking for the trial.
func (link *Link) CheckConnection(ctx context.Context, instance string) error {
	enrollment, _, _ := link.current()
	if enrollment == nil {
		return settings.ErrNotEnrolled
	}
	client, err := panelClient(enrollment.URL)
	if err != nil {
		return err
	}
	defer client.Close()
	stream, err := client.Connect(ctx)
	if err != nil {
		return err
	}
	defer stream.Close(nil)
	_, err = authenticate(stream, sessionIdentity{enrollment: *enrollment, instanceID: instance, build: link.build}, true)
	return err
}
