// SPDX-License-Identifier: GPL-3.0-or-later

package httpapi

import (
	"mime"
	"net/http"
	"net/http/httptest"
	"testing"
	"testing/fstest"

	"github.com/rehuony/sing-box-panel/internal/sing-box-panel/settings"
)

func TestFrontendAssetCachePolicy(t *testing.T) {
	config := settings.Defaults()
	config.DataDir = t.TempDir()
	config.Server.BasePath = "/panel"
	handler := newTestHandler(t, HandlerOptions{Settings: config, Assets: fstest.MapFS{
		"index.html":              &fstest.MapFile{Data: []byte(`<base href="/" data-sbp-runtime />`)},
		"assets/app-Abc123_-.js":  &fstest.MapFile{Data: []byte(`export default {}`)},
		"assets/app-Abc123_-.css": &fstest.MapFile{Data: []byte(`body{margin:0}`)},
		"assets/app.js":           &fstest.MapFile{Data: []byte(`export default {}`)},
	}})
	for _, tc := range []struct{ path, cache string }{
		{"/panel/assets/app-Abc123_-.js", "public, max-age=31536000, immutable"},
		{"/panel/assets/app-Abc123_-.css", "public, max-age=31536000, immutable"},
		{"/panel/assets/app.js", ""},
		{"/panel/configuration", "no-store"},
		{"/panel/assets/missing-Abc123_-.js", "no-store"},
	} {
		t.Run(tc.path, func(t *testing.T) {
			response := httptest.NewRecorder()
			request := httptest.NewRequest(http.MethodGet, tc.path, nil)
			request.Header.Set("Accept-Encoding", "gzip")
			handler.ServeHTTP(response, request)
			if response.Code != http.StatusOK || response.Header().Get("Cache-Control") != tc.cache || response.Header().Get("Content-Encoding") != "" {
				t.Fatalf("status=%d headers=%v, want 200 uncompressed with cache %q", response.Code, response.Header(), tc.cache)
			}
		})
	}
}

func TestFrontendAssetCompression(t *testing.T) {
	config := settings.Defaults()
	config.DataDir = t.TempDir()
	config.Server.BasePath = "/panel"
	handler := newTestHandler(t, HandlerOptions{Settings: config, Assets: fstest.MapFS{
		"assets/app-Abc123_-.js":     &fstest.MapFile{Data: []byte("original js")},
		"assets/app-Abc123_-.js.gz":  &fstest.MapFile{Data: []byte("gzip js")},
		"assets/app-Abc123_-.css":    &fstest.MapFile{Data: []byte("original css")},
		"assets/app-Abc123_-.css.gz": &fstest.MapFile{Data: []byte("gzip css")},
	}})
	for _, tc := range []struct {
		extension, accept, byteRange, encoding, body string
		status                                       int
	}{
		{".js", "gzip, deflate, br", "", "gzip", "gzip js", http.StatusOK},
		{".css", "br, GZip; q=0.5", "", "gzip", "gzip css", http.StatusOK},
		{".js", "", "", "", "original js", http.StatusOK},
		{".css", "br, gzip; q=0.000", "", "", "original css", http.StatusOK},
		{".js", "gzip", "bytes=0-3", "", "orig", http.StatusPartialContent},
	} {
		request := httptest.NewRequest(http.MethodGet, "/panel/assets/app-Abc123_-"+tc.extension, nil)
		request.Header.Set("Accept-Encoding", tc.accept)
		if tc.byteRange != "" {
			request.Header.Set("Range", tc.byteRange)
		}
		response := httptest.NewRecorder()
		handler.ServeHTTP(response, request)
		header := response.Header()
		if response.Code != tc.status || response.Body.String() != tc.body ||
			header.Get("Content-Encoding") != tc.encoding || header.Get("Content-Type") != mime.TypeByExtension(tc.extension) ||
			header.Get("Vary") != "Accept-Encoding" || header.Get("Cache-Control") != "public, max-age=31536000, immutable" {
			t.Errorf("%+v: got status=%d headers=%v body=%q", tc, response.Code, header, response.Body)
		}
	}
}
