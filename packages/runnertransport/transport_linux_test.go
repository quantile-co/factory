package runnertransport

import (
	"net/http"
	"testing"
)

type redirect struct{ calls int }

func (r *redirect) RoundTrip(*http.Request) (*http.Response, error) {
	r.calls++
	return &http.Response{StatusCode: http.StatusTemporaryRedirect, Body: http.NoBody, Header: http.Header{"Location": {"https://example.invalid/"}}}, nil
}

func TestPrivateExportDoesNotFollowRedirectsOrContactOtherDestinations(t *testing.T) {
	const host = "otel.test.ts.net"
	wire := new(redirect)
	client := http.Client{Transport: restricted{host: host, next: wire}}
	for _, url := range []string{"http://" + host + "/otel/v1/traces", "http://example.invalid/otel/v1/traces", "http://" + host + "/other"} {
		if _, err := client.Post(url, "application/x-protobuf", http.NoBody); err == nil {
			t.Fatalf("expected rejection: %s", url)
		}
	}
	if wire.calls != 1 {
		t.Fatalf("want only the initial OTLP request, got %d", wire.calls)
	}
}
