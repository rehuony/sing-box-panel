// SPDX-License-Identifier: GPL-3.0-or-later

package telemetry

import (
	"context"
	"encoding/json"
	"time"

	"github.com/rehuony/sing-box-panel/internal/logredact"
)

// LogLevel is how much a panel event matters.
type LogLevel string

const (
	LogLevelInfo  LogLevel = "info"
	LogLevelWarn  LogLevel = "warn"
	LogLevelError LogLevel = "error"
)

// LogRecordRequest is one panel event: an operation outcome, or a lifecycle,
// node or security event. It carries only bounded identifiers and safe
// descriptions, never request bodies, configuration text or credentials.
type LogRecordRequest struct {
	Level    LogLevel
	Code     string
	Message  string
	Metadata json.RawMessage
}

// LogEntry is a sanitized panel event and when it happened.
type LogEntry struct {
	Time     time.Time
	Level    LogLevel
	Code     string
	Message  string
	Metadata json.RawMessage
}

// RecordEvent hands request, sanitized, to the observer the service was made
// with, such as the console of a running server, whose output the service
// manager keeps. The panel stores no events. Without an observer, or when
// request cannot be sanitized, the event is dropped: recording never changes
// the outcome it reports.
func (application *Service) RecordEvent(request LogRecordRequest) {
	if application == nil || application.logObserver == nil {
		return
	}
	message, err := logredact.Message(request.Message)
	if err != nil {
		return
	}
	metadata, err := logredact.Metadata(request.Metadata)
	if err != nil {
		metadata = nil
	}
	application.logObserver(LogEntry{
		Time:     application.now().UTC(),
		Level:    request.Level,
		Code:     request.Code,
		Message:  message,
		Metadata: metadata,
	})
}

// LogMetadata encodes log metadata, or an empty object if value cannot be
// encoded.
func LogMetadata(value map[string]any) json.RawMessage {
	encoded, err := json.Marshal(value)
	if err != nil {
		return json.RawMessage(`{}`)
	}
	return encoded
}

// RecordOperation records a completed action without exposing inputs or credentials.
func (application *Service) RecordOperation(_ context.Context, code, message string, operationErr error, details OperationLogContext) {
	level := LogLevelInfo
	if operationErr != nil {
		level = LogLevelError
		message += " failed"
		code += ".failed"
	} else {
		message += " completed"
		code += ".completed"
	}
	application.RecordEvent(LogRecordRequest{Level: level, Code: code, Message: message, Metadata: details.metadata(operationErr, application.classify)})
}
