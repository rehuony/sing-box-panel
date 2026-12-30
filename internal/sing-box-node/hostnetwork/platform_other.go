// SPDX-License-Identifier: GPL-3.0-or-later

//go:build !linux

package hostnetwork

import (
	"context"
	"errors"
	"syscall"
)

type unsupported struct{}

func (unsupported) read(string) (string, error) { return "", errors.ErrUnsupported }
func (unsupported) writable(string) error       { return errors.ErrUnsupported }
func (unsupported) write(string, string) error  { return errors.ErrUnsupported }

func platform(local bool) (*Manager, string) {
	return &Manager{sys: unsupported{}, unavailable: "linux_required"}, ""
}

func preflight(context.Context) error                      { return errors.ErrUnsupported }
func inspectNetwork(context.Context) (*reservation, error) { return nil, errors.ErrUnsupported }
func cleanNetwork(context.Context, *reservation) error     { return errors.ErrUnsupported }
func verifyNetwork(context.Context, *reservation) error    { return errors.ErrUnsupported }
func directSocket(string, string, syscall.RawConn) error   { return nil }

func checkTunIPv6() error { return errors.ErrUnsupported }
