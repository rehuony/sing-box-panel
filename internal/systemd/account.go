// SPDX-License-Identifier: GPL-3.0-or-later

package systemd

import (
	"context"
	"errors"
	"fmt"
	"strconv"
	"strings"
)

// A previous installer reserved a non-login identity for each service.
// Migration must never take files owned by a login account or a shared ID.
type systemAccount struct {
	uid string
	gid string
}

func (manager *Manager[T]) inspectSystemAccount(ctx context.Context) (systemAccount, error) {
	passwd, err := manager.runResult(ctx, "getent", "passwd")
	if err != nil {
		return systemAccount{}, err
	}
	groups, err := manager.runResult(ctx, "getent", "group")
	if err != nil {
		return systemAccount{}, err
	}
	serviceUser, serviceGroup := manager.definition.Name, manager.definition.Name
	var account systemAccount
	var primaryGroup string
	var userRecord, groupRecord string
	users := strings.FieldsFunc(string(passwd.Stdout), func(r rune) bool { return r == '\n' })
	groupLines := strings.FieldsFunc(string(groups.Stdout), func(r rune) bool { return r == '\n' })
	for _, line := range users {
		fields := strings.Split(line, ":")
		if fields[0] != serviceUser {
			continue
		}
		if len(fields) != 7 || account.uid != "" || !validServiceID(fields[2]) ||
			fields[4] != manager.definition.AccountDescription || fields[5] != "/var/lib/"+serviceUser || fields[6] != "/usr/sbin/nologin" {
			return account, accountConflict("user does not match the dedicated sysusers profile")
		}
		account.uid, primaryGroup = fields[2], fields[3]
		userRecord = line
	}
	for _, line := range groupLines {
		fields := strings.Split(line, ":")
		if fields[0] != serviceGroup {
			continue
		}
		if len(fields) != 4 || account.gid != "" || !validServiceID(fields[2]) {
			return account, accountConflict("invalid dedicated group")
		}
		for _, member := range strings.Split(fields[3], ",") {
			if member != "" && member != serviceUser {
				return account, accountConflict("service group has other members")
			}
		}
		account.gid = fields[2]
		groupRecord = line
	}
	if account.uid != "" && (account.gid == "" || primaryGroup != account.gid) {
		return account, accountConflict("user does not have the dedicated primary group")
	}
	for _, line := range users {
		fields := strings.Split(line, ":")
		if len(fields) != 7 {
			return account, accountConflict("cannot inspect passwd entries")
		}
		if fields[0] != serviceUser && ((account.uid != "" && fields[2] == account.uid) || (account.gid != "" && fields[3] == account.gid)) {
			return account, accountConflict("service UID or GID is shared by another user")
		}
	}
	for _, line := range groupLines {
		fields := strings.Split(line, ":")
		if len(fields) != 4 {
			return account, accountConflict("cannot inspect group entries")
		}
		if fields[0] != serviceGroup && account.gid != "" && fields[2] == account.gid {
			return account, accountConflict("service GID is shared by another group")
		}
	}
	// NSS enumeration can omit entries that resolve by name. Confirm the exact
	// names before adopting an identity or claiming that deletion succeeded.
	for _, entry := range []struct{ database, name, record string }{
		{"passwd", serviceUser, userRecord}, {"group", serviceGroup, groupRecord},
	} {
		result, err := manager.runResult(ctx, "getent", entry.database, entry.name)
		var status interface{ ExitCode() int }
		if entry.record == "" && errors.As(err, &status) && status.ExitCode() == 2 {
			continue // getent: the supplied key was not found.
		}
		if err != nil {
			return account, err
		}
		if strings.TrimSpace(string(result.Stdout)) != entry.record {
			return account, accountConflict("account lookup disagrees with account enumeration")
		}
	}
	return account, nil
}

func validServiceID(value string) bool {
	id, err := strconv.ParseUint(value, 10, 32)
	return err == nil && id > 0 && id < 1<<32-1 && strconv.FormatUint(id, 10) == value
}

func accountConflict(reason string) error {
	return fmt.Errorf("%w: %s; inspect the previous service account before migration", ErrConflict, reason)
}
