package runnertransport

import (
	"net/http"
	"slices"
	"testing"
)

type redirect struct{ destinations []string }

func (r *redirect) RoundTrip(req *http.Request) (*http.Response, error) {
	r.destinations = append(r.destinations, req.URL.String())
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
	if want := []string{"http://" + host + "/otel/v1/traces"}; !slices.Equal(wire.destinations, want) {
		t.Fatalf("destinations = %v, want %v", wire.destinations, want)
	}
}
