// SPDX-License-Identifier: GPL-3.0-or-later

package httpapi

import (
	"compress/gzip"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"io"
	"net/http"
	"sync"
)

// Fleet pages and subscription node lists use the same validator over their
// JSON. Write the bytes we already hashed instead of encoding the list twice.
func writeSnapshotJSON(w http.ResponseWriter, request *http.Request, body []byte) {
	digest := sha256.Sum256(body)
	etag := quoteETag(hex.EncodeToString(digest[:16]))
	writeBulkResponse(w, request, etag, func(out io.Writer) {
		_, _ = out.Write(append(body, '\n'))
	})
}

func writeBulkJSON(w http.ResponseWriter, request *http.Request, value any) {
	writeBulkResponse(w, request, "", func(out io.Writer) {
		_ = json.NewEncoder(out).Encode(value)
	})
}

// Reuse the compression buffers for concurrent list reads and periodic samples.
var jsonCompressors = sync.Pool{New: func() any { return gzip.NewWriter(io.Discard) }}

// Only opt in read-only collections and schemas, never credentials, editor
// contents or streams. A validator describes the same JSON in both encodings,
// but only the original representation keeps the strong tag.
func writeBulkResponse(w http.ResponseWriter, request *http.Request, etag string, encode func(io.Writer)) {
	header := w.Header()
	header.Add("Vary", "Accept-Encoding")
	compress := acceptsGzip(request)
	if etag != "" {
		if compress {
			etag = "W/" + etag
		}
		header.Set("ETag", etag)
		header.Set("Cache-Control", "private, no-cache")
		if noneMatchHits(request.Header.Get("If-None-Match"), etag) {
			w.WriteHeader(http.StatusNotModified)
			return
		}
	} else {
		header.Set("Cache-Control", "no-store")
	}
	header.Set("Content-Type", "application/json; charset=utf-8")
	if !compress {
		encode(w)
		return
	}
	header.Set("Content-Encoding", "gzip")
	compressed := jsonCompressors.Get().(*gzip.Writer)
	compressed.Reset(w)
	encode(compressed)
	_ = compressed.Close()
	compressed.Reset(io.Discard)
	jsonCompressors.Put(compressed)
}
