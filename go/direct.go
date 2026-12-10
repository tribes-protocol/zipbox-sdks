package zipbox

import (
	"context"
	"net"
	"net/http"
	"net/url"
	"os"
	"time"
)

// Direct dial (sdks/conformance/README.md rule 14): a box whose detail names its host
// address (directIpv4) is connected to at that address, with the TLS server name, the
// certificate check and Host still its origin's host, so a fresh or moved box answers
// before any resolver knows its name.

// directConnectHeader tells the control plane this client dials box addresses itself.
const directConnectHeader = "Zipbox-Connect"

// proxyVariables are the variables that route this client through a proxy, which would
// resolve the box's name itself.
var proxyVariables = []string{"HTTPS_PROXY", "https_proxy", "ALL_PROXY", "all_proxy"}

// directHTTPClient returns a copy of hc whose transport connects to a box's address
// in place of resolving its host, or nil when the SDK does not own the dial: a
// transport that is not an *http.Transport, one that dials TLS itself, or a proxy.
// hc itself is never changed.
func (c *Client) directHTTPClient(hc *http.Client) *http.Client {
	var transport *http.Transport
	switch t := hc.Transport.(type) {
	case nil:
		transport = http.DefaultTransport.(*http.Transport).Clone()
	case *http.Transport:
		transport = t.Clone()
	default:
		return nil
	}
	if transport.DialTLSContext != nil || transport.DialTLS != nil || proxied(transport) {
		return nil
	}
	dial := transport.DialContext
	if dial == nil {
		dial = (&net.Dialer{Timeout: 30 * time.Second, KeepAlive: 30 * time.Second}).DialContext
	}
	transport.DialContext = func(ctx context.Context, network, addr string) (net.Conn, error) {
		if host, port, err := net.SplitHostPort(addr); err == nil {
			if address := c.address(host); address != "" {
				addr = net.JoinHostPort(address, port)
			}
		}
		return dial(ctx, network, addr)
	}
	direct := *hc
	direct.Transport = transport
	return &direct
}

// proxied reports whether a request to a box would go through a proxy.
func proxied(transport *http.Transport) bool {
	for _, name := range proxyVariables {
		if os.Getenv(name) != "" {
			return true
		}
	}
	if transport.Proxy == nil {
		return false
	}
	probe := &http.Request{URL: &url.URL{Scheme: "https", Host: "box--direct.zbox.sh"}, Header: http.Header{}}
	proxy, err := transport.Proxy(probe)
	return err != nil || proxy != nil
}

// address is the address a detail named for host, or "" when it named none.
func (c *Client) address(host string) string {
	c.mu.Lock()
	defer c.mu.Unlock()
	return c.addresses[host]
}

// rememberAddress records the address a ready detail named for its origin's host, or
// forgets the host's address when it named none. c.mu is held.
func (c *Client) rememberAddress(baseURL string, address *string) {
	if !c.direct {
		return
	}
	u, err := url.Parse(baseURL)
	if err != nil {
		return
	}
	if address == nil || *address == "" {
		delete(c.addresses, u.Hostname())
		return
	}
	c.addresses[u.Hostname()] = *address
}
