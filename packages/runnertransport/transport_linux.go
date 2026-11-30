// Package runnertransport restricts OTLP export to the enrolled runner's tailnet.
package runnertransport

import (
	"context"
	"errors"
	"fmt"
	"net"
	"net/http"
	"net/netip"
	"regexp"
	"strings"
	"syscall"

	"github.com/miekg/dns"
	"go.opentelemetry.io/collector/component"
	"go.opentelemetry.io/collector/extension"
	"go.opentelemetry.io/collector/extension/extensionmiddleware"
)

type config struct {
	Host string `mapstructure:"host"`
}

var serviceName = regexp.MustCompile(`^otel\.[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.ts\.net$`)
var tailnetIPv4 = netip.MustParsePrefix("100.64.0.0/10")

func NewFactory() extension.Factory {
	return extension.NewFactory(component.MustNewType("runner_tailnet"), func() component.Config { return &config{} }, create, component.StabilityLevelDevelopment)
}

func create(_ context.Context, _ extension.Settings, cfg component.Config) (extension.Extension, error) {
	host := cfg.(*config).Host
	if !serviceName.MatchString(host) {
		return nil, errors.New("expected the private OTel service hostname")
	}
	return &transport{host: host}, nil
}

type transport struct {
	component.StartFunc
	component.ShutdownFunc
	host string
}

func (t *transport) GetHTTPRoundTripper(context.Context) (extensionmiddleware.WrapHTTPRoundTripperFunc, error) {
	return func(_ context.Context, next http.RoundTripper) (http.RoundTripper, error) {
		base, ok := next.(*http.Transport)
		if !ok {
			return nil, errors.New("runner tailnet must wrap the native HTTP transport")
		}
		tr := base.Clone()
		tr.Proxy = nil
		tr.DialContext = t.dial
		return restricted{host: t.host, next: tr}, nil
	}, nil
}

// Bind both the MagicDNS query and the service socket. Using literal addresses
// for both dials leaves no OS resolver, proxy or default-route fallback.
func (t *transport) dial(ctx context.Context, network, address string) (net.Conn, error) {
	if network != "tcp" || address != net.JoinHostPort(t.host, "80") {
		return nil, errors.New("unexpected private export destination")
	}
	d := &net.Dialer{Control: func(_, _ string, raw syscall.RawConn) error {
		var bindErr error
		if err := raw.Control(func(fd uintptr) {
			bindErr = syscall.SetsockoptString(int(fd), syscall.SOL_SOCKET, syscall.SO_BINDTODEVICE, "tailscale0")
		}); err != nil {
			return err
		}
		return bindErr
	}}
	name := dns.Fqdn(t.host)
	client := dns.Client{Dialer: d}
	reply, _, err := client.ExchangeContext(ctx, new(dns.Msg).SetQuestion(name, dns.TypeA), "100.100.100.100:53")
	if err != nil {
		return nil, fmt.Errorf("runner MagicDNS: %w", err)
	}
	if reply.Rcode == dns.RcodeSuccess && !reply.Truncated {
		for _, rr := range reply.Answer {
			if a, ok := rr.(*dns.A); ok && strings.EqualFold(a.Hdr.Name, name) {
				if ip, ok := netip.AddrFromSlice(a.A); ok && tailnetIPv4.Contains(ip.Unmap()) {
					return d.DialContext(ctx, "tcp4", net.JoinHostPort(ip.Unmap().String(), "80"))
				}
			}
		}
	}
	return nil, errors.New("MagicDNS returned no tailnet IPv4 address for the OTel service")
}

type restricted struct {
	host string
	next http.RoundTripper
}

func (t restricted) RoundTrip(req *http.Request) (*http.Response, error) {
	if req.Method != http.MethodPost || req.URL.Scheme != "http" || req.URL.Host != t.host || req.URL.User != nil || req.URL.RawQuery != "" || (req.Host != "" && req.Host != t.host) {
		return nil, errors.New("unexpected private OTLP request")
	}
	switch req.URL.EscapedPath() {
	case "/otel/v1/traces", "/otel/v1/metrics", "/otel/v1/logs":
	default:
		return nil, errors.New("unexpected private OTLP path")
	}
	resp, err := t.next.RoundTrip(req)
	if err == nil && resp.StatusCode >= 300 && resp.StatusCode < 400 {
		resp.Body.Close()
		return nil, errors.New("private OTLP redirects are not allowed")
	}
	return resp, err
}
