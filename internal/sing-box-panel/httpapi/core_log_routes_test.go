// SPDX-License-Identifier: GPL-3.0-or-later
package httpapi

import (
	"bytes"
	"context"
	"fmt"
	"math/rand/v2"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"testing/synctest"
	"time"

	"github.com/rehuony/sing-box-panel/internal/sing-box-panel/fleet"
)

type cancelingLogRecorder struct {
	*httptest.ResponseRecorder
	cancel context.CancelFunc
}

func (r *cancelingLogRecorder) Flush() { r.ResponseRecorder.Flush(); r.cancel() }

// coreLogFile is an append-only core log file with the node's read rules.
type coreLogFile struct {
	generation string
	content    []byte
	// generations holds each generation's content, which only grows.
	generations map[string][]byte
}

func (file *coreLogFile) read(cursor coreLogCursor) fleet.CoreLogChunk {
	offset, reset := cursor.offset, cursor.generation != "" && cursor.generation != file.generation
	if reset {
		offset = 0
	}
	data := file.content[offset:min(len(file.content), int(offset)+48)]
	if end := bytes.LastIndexByte(data, '\n'); end >= 0 {
		data = data[:end+1]
	} else {
		data = nil
	}
	return fleet.CoreLogChunk{
		File: "core.log", Text: strings.ToValidUTF8(string(data), "�"), NextOffset: offset + int64(len(data)),
		Size: int64(len(file.content)), Generation: file.generation, Reset: reset,
	}
}

// Streams that take the shared reads late, miss some or read for themselves
// assemble the file as the node holds it, across clears.
func TestCoreLogStreamsAssembleTheFileFromSharedReads(t *testing.T) {
	random := rand.New(rand.NewPCG(7, 11))
	file := &coreLogFile{generation: "g0", generations: map[string][]byte{}}
	type stream struct {
		cursor  coreLogCursor
		text    string
		pending *coreLogRead
	}
	streams := []*stream{{cursor: coreLogCursor{generation: "g0"}}, {cursor: coreLogCursor{generation: "g0"}}, {cursor: coreLogCursor{generation: "g0"}}}
	shared := coreLogCursor{generation: "g0"}
	apply := func(target *stream, chunk fleet.CoreLogChunk) {
		if chunk.Reset {
			target.text = ""
		}
		target.text += chunk.Text
		target.cursor = coreLogCursor{offset: chunk.NextOffset, generation: chunk.Generation}
		if want := strings.ToValidUTF8(string(file.generations[target.cursor.generation][:target.cursor.offset]), "�"); target.text != want {
			t.Fatalf("stream text=%q, want %q", target.text, want)
		}
	}
	follow := func(target *stream, read coreLogRead) {
		next, ok := read.continuation(target.cursor)
		if !ok {
			next = file.read(target.cursor)
		}
		apply(target, next)
	}
	pieces := []string{"a", "bc", "é", "\n", "\xff", "\xf8\xf9\xfa\xfb\xfc", "line\n", "\n\n"}
	for range 5000 {
		switch step := random.IntN(20); {
		case step < 10:
			file.content = append(file.content, pieces[random.IntN(len(pieces))]...)
		case step == 10 && random.IntN(10) == 0:
			file.generation, file.content = fmt.Sprint("g", random.Uint64()), nil
		case step < 15:
			read := coreLogRead{from: shared, chunk: file.read(shared)}
			shared = coreLogCursor{offset: read.chunk.NextOffset, generation: read.chunk.Generation}
			for _, target := range streams {
				// A stream that has not taken the last read misses it.
				target.pending = &read
			}
		default:
			target := streams[random.IntN(len(streams))]
			if target.pending != nil {
				follow(target, *target.pending)
				target.pending = nil
			}
		}
		file.generations[file.generation] = file.content
	}
	for index, target := range streams {
		for range 1000 {
			next := file.read(target.cursor)
			if next.Text == "" && !next.Reset {
				break
			}
			apply(target, next)
		}
		if complete := bytes.LastIndexByte(file.content, '\n') + 1; target.cursor != (coreLogCursor{offset: int64(complete), generation: file.generation}) {
			t.Fatalf("stream %d ended at %+v, want offset %d of %s", index, target.cursor, complete, file.generation)
		}
	}
}

// Streams of one file share one reader, which stops with the last of them.
func TestCoreLogStreamsShareOneReader(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		registry := coreLogRegistry{readers: map[coreLogKey]*coreLogReader{}}
		key := coreLogKey{nodeID: "node_edge", file: "core.log"}
		var reads atomic.Int32
		read := func(_ context.Context, cursor coreLogCursor) (fleet.CoreLogChunk, error) {
			reads.Add(1)
			return fleet.CoreLogChunk{File: "core.log", NextOffset: cursor.offset, Generation: cursor.generation}, nil
		}
		first, leaveFirst := registry.join(key, coreLogCursor{generation: "g0"}, read)
		second, leaveSecond := registry.join(key, coreLogCursor{generation: "g0"}, read)
		time.Sleep(3 * coreLogReadInterval)
		synctest.Wait()
		if reads.Load() != 3 || len(first) != 1 || len(second) != 1 {
			t.Fatalf("reads=%d for two streams over three intervals; want one reader", reads.Load())
		}
		leaveFirst()
		leaveSecond()
		time.Sleep(3 * coreLogReadInterval)
		synctest.Wait()
		if reads.Load() != 3 || len(registry.readers) != 0 {
			t.Fatalf("reads=%d readers=%d after the last stream left", reads.Load(), len(registry.readers))
		}
	})
}

// Every stream of an empty file, one that joins late included, gets its own
// first frame and no other until the file grows; then each gets the output.
func TestCoreLogStreamsOfAnEmptyFileOpenWithOneFrame(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		var mu sync.Mutex
		file := &coreLogFile{generation: "g0"}
		read := func(_ context.Context, cursor coreLogCursor) (fleet.CoreLogChunk, error) {
			mu.Lock()
			defer mu.Unlock()
			return file.read(cursor), nil
		}
		key := coreLogKey{nodeID: "node_empty", file: "core.log"}
		ctx, cancel := context.WithCancel(t.Context())
		var streams sync.WaitGroup
		open := func() *streamRecorder {
			response := &streamRecorder{header: http.Header{}}
			first, _ := read(ctx, coreLogCursor{})
			streams.Go(func() { followCoreLog(ctx, response, key, first, read) })
			return response
		}
		frames := func(response *streamRecorder) int { return strings.Count(response.String(), "event: output\n") }
		early := open()
		time.Sleep(3 * coreLogReadInterval)
		late := open()
		time.Sleep(3 * coreLogReadInterval)
		synctest.Wait()
		if frames(early) != 1 || frames(late) != 1 {
			t.Fatalf("frames early=%d late=%d; want each stream's first frame only", frames(early), frames(late))
		}
		mu.Lock()
		file.content = append(file.content, "started\n"...)
		mu.Unlock()
		time.Sleep(coreLogReadInterval)
		synctest.Wait()
		for _, response := range []*streamRecorder{early, late} {
			if frames(response) != 2 || !strings.Contains(response.String(), `"text":"started\n"`) {
				t.Fatalf("stream after output: %s", response.String())
			}
		}
		cancel()
		streams.Wait()
	})
}
