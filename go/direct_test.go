package zipbox

import (
	"context"
	"crypto/ecdsa"
	"crypto/elliptic"
	"crypto/rand"
	"crypto/tls"
	"crypto/x509"
	"crypto/x509/pkix"
	"errors"
	"fmt"
	"io"
	"math/big"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/coder/websocket"
)

// Direct dial (sdks/conformance/README.md rule 14).

const directBoxHost = "box--direct.test"

// headerServer is a control plane that records the Zipbox-Connect header of every request.
func headerServer(t *testing.T) (*httptest.Server, func() []string) {
	t.Helper()
	var mu sync.Mutex
	var seen []string
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		mu.Lock()
		seen = append(seen, r.Header.Get("Zipbox-Connect"))
		mu.Unlock()
		w.Header().Set("Content-Type", "application/json")
		io.WriteString(w, "[]")
	}))
	t.Cleanup(server.Close)
	return server, func() []string {
		mu.Lock()
		defer mu.Unlock()
		return append([]string(nil), seen...)
	}
}

func TestDirectConnectHeader(t *testing.T) {
	fixed, _ := url.Parse("http://proxy.invalid:3128")
	cases := []struct {
		name string
		env  string
		opts func(base string) []Option
		want string
	}{
		{name: "default", want: "direct", opts: func(string) []Option { return nil }},
		{name: "an *http.Transport", want: "direct", opts: func(string) []Option {
			return []Option{WithHTTPClient(&http.Client{Transport: &http.Transport{}})}
		}},
		{name: "option off", opts: func(string) []Option { return []Option{WithDirectConnect(false)} }},
		{name: "HTTPS_PROXY", env: "HTTPS_PROXY", opts: func(string) []Option { return nil }},
		{name: "all_proxy", env: "all_proxy", opts: func(string) []Option { return nil }},
		{name: "a transport of its own", opts: func(string) []Option {
			return []Option{WithHTTPClient(&http.Client{Transport: roundTripFunc(http.DefaultTransport.RoundTrip)})}
		}},
		{name: "a transport with a proxy", opts: func(string) []Option {
			return []Option{WithHTTPClient(&http.Client{Transport: &http.Transport{Proxy: func(r *http.Request) (*url.URL, error) {
				if r.URL.Hostname() == "127.0.0.1" {
					return nil, nil
				}
				return fixed, nil
			}}})}
		}},
		{name: "a transport that dials TLS itself", opts: func(string) []Option {
			return []Option{WithHTTPClient(&http.Client{Transport: &http.Transport{DialTLSContext: (&tls.Dialer{}).DialContext}})}
		}},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			if tc.env != "" {
				t.Setenv(tc.env, "http://proxy.invalid:3128")
			}
			server, seen := headerServer(t)
			c := New(testAPIKey, append([]Option{WithBaseURL(server.URL)}, tc.opts(server.URL)...)...)
			if _, err := c.Sandboxes.List(context.Background()); err != nil {
				t.Fatalf("list: %v", err)
			}
			if got := seen(); len(got) != 1 || got[0] != tc.want {
				t.Fatalf("Zipbox-Connect = %q, want %q", got, tc.want)
			}
		})
	}
}

func TestDirectConnectLeavesTheCallersClientAlone(t *testing.T) {
	transport := &http.Transport{}
	hc := &http.Client{Transport: transport}
	c := New(testAPIKey, WithHTTPClient(hc))
	if !c.direct || c.httpClient == hc || hc.Transport != transport || transport.DialContext != nil {
		t.Fatalf("the caller's client or transport changed")
	}
}

// throwawayCA mints a CA and a certificate it signs for name.
func throwawayCA(t *testing.T, name string) (*x509.CertPool, tls.Certificate) {
	t.Helper()
	caKey, err := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	now := time.Now()
	caTemplate := &x509.Certificate{
		SerialNumber:          big.NewInt(1),
		Subject:               pkix.Name{CommonName: "zipbox direct-dial test CA"},
		NotBefore:             now.Add(-time.Minute),
		NotAfter:              now.Add(time.Hour),
		IsCA:                  true,
		BasicConstraintsValid: true,
		KeyUsage:              x509.KeyUsageCertSign,
	}
	caDER, err := x509.CreateCertificate(rand.Reader, caTemplate, caTemplate, &caKey.PublicKey, caKey)
	if err != nil {
		t.Fatal(err)
	}
	ca, _ := x509.ParseCertificate(caDER)
	leafKey, err := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	leafTemplate := &x509.Certificate{
		SerialNumber: big.NewInt(2),
		Subject:      pkix.Name{CommonName: name},
		DNSNames:     []string{name},
		NotBefore:    now.Add(-time.Minute),
		NotAfter:     now.Add(time.Hour),
		KeyUsage:     x509.KeyUsageDigitalSignature,
		ExtKeyUsage:  []x509.ExtKeyUsage{x509.ExtKeyUsageServerAuth},
	}
	leafDER, err := x509.CreateCertificate(rand.Reader, leafTemplate, ca, &leafKey.PublicKey, caKey)
	if err != nil {
		t.Fatal(err)
	}
	pool := x509.NewCertPool()
	pool.AddCert(ca)
	return pool, tls.Certificate{Certificate: [][]byte{leafDER}, PrivateKey: leafKey}
}

// directBox is a box host serving TLS with a certificate for certName: /exec, and a
// terminal on /. It records the server name of every handshake and the Host of every
// request.
type directBox struct {
	mu          sync.Mutex
	serverNames []string
	hosts       []string
}

func (b *directBox) start(t *testing.T, cert tls.Certificate) *httptest.Server {
	t.Helper()
	server := httptest.NewUnstartedServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		b.mu.Lock()
		b.hosts = append(b.hosts, r.Host)
		b.mu.Unlock()
		if r.URL.Path == "/exec" {
			w.Header().Set("Content-Type", "text/event-stream")
			io.WriteString(w, "event: start\ndata: {\"id\":\"cmd_1\"}\n\nevent: exit\ndata: {\"state\":\"exited\",\"exitCode\":0,\"timedOut\":false}\n\n")
			return
		}
		conn, err := websocket.Accept(w, r, &websocket.AcceptOptions{Subprotocols: []string{ptySubprotocol}})
		if err != nil {
			return
		}
		exitAt(conn, 1)
	}))
	server.TLS = &tls.Config{
		Certificates: []tls.Certificate{cert},
		GetConfigForClient: func(hello *tls.ClientHelloInfo) (*tls.Config, error) {
			b.mu.Lock()
			b.serverNames = append(b.serverNames, hello.ServerName)
			b.mu.Unlock()
			return nil, nil
		},
	}
	server.StartTLS()
	t.Cleanup(server.Close)
	return server
}

func (b *directBox) seen() ([]string, []string) {
	b.mu.Lock()
	defer b.mu.Unlock()
	return append([]string(nil), b.serverNames...), append([]string(nil), b.hosts...)
}

// directClient is a client whose control plane names the TLS box at
// https://box--direct.test:<port> and its address 127.0.0.1. It trusts pool.
func directClient(t *testing.T, box *httptest.Server, pool *x509.CertPool) (*Client, string) {
	t.Helper()
	port := box.Listener.Addr().String()
	port = port[strings.LastIndex(port, ":")+1:]
	origin := fmt.Sprintf("https://%s:%s", directBoxHost, port)
	control := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		fmt.Fprintf(w, `{"id":"sbx_1","status":"running","createdAt":"2026-12-10T00:00:00Z","updatedAt":"2026-12-10T00:00:00Z","ready":true,"readiness":"ready","baseUrl":%q,"boxToken":"bt_direct","directIpv4":"127.0.0.1"}`, origin)
	}))
	t.Cleanup(control.Close)
	transport := &http.Transport{TLSClientConfig: &tls.Config{RootCAs: pool}}
	c := New(testAPIKey, WithBaseURL(control.URL), WithHTTPClient(&http.Client{Transport: transport}),
		WithBackoff(time.Millisecond, 5*time.Millisecond), WithPollInterval(time.Millisecond, 5*time.Millisecond),
		WithPtyBackoff(time.Millisecond, 5*time.Millisecond))
	return c, fmt.Sprintf("%s:%s", directBoxHost, port)
}

func TestDirectDialVerifiesTheBoxHostAtItsAddress(t *testing.T) {
	pool, cert := throwawayCA(t, directBoxHost)
	box := &directBox{}
	server := box.start(t, cert)
	c, host := directClient(t, server, pool)

	res, err := c.Sandbox("sbx_1").Exec(context.Background(), "true")
	if err != nil {
		t.Fatalf("exec: %v", err)
	}
	if res.ExitCode != 0 {
		t.Fatalf("exit code = %d", res.ExitCode)
	}
	serverNames, hosts := box.seen()
	if len(serverNames) != 1 || serverNames[0] != directBoxHost {
		t.Fatalf("server names = %q, want [%q]", serverNames, directBoxHost)
	}
	if len(hosts) != 1 || hosts[0] != host {
		t.Fatalf("hosts = %q, want [%q]", hosts, host)
	}
}

func TestDirectDialRefusesACertificateForAnotherName(t *testing.T) {
	pool, cert := throwawayCA(t, "other.test")
	box := &directBox{}
	server := box.start(t, cert)
	c, _ := directClient(t, server, pool)

	ctx, cancel := context.WithTimeout(context.Background(), 300*time.Millisecond)
	defer cancel()
	_, err := c.Sandbox("sbx_1").Exec(ctx, "true")
	if !errors.Is(err, context.DeadlineExceeded) {
		t.Fatalf("exec: %v, want the unsent ladder to run until the deadline", err)
	}
	serverNames, hosts := box.seen()
	if len(serverNames) == 0 || serverNames[0] != directBoxHost {
		t.Fatalf("server names = %q, want %q", serverNames, directBoxHost)
	}
	if len(hosts) != 0 {
		t.Fatalf("a request reached the box: %q", hosts)
	}
}

func TestDirectDialOpensThePtyAtTheAddress(t *testing.T) {
	pool, cert := throwawayCA(t, directBoxHost)
	box := &directBox{}
	server := box.start(t, cert)
	c, host := directClient(t, server, pool)

	pty, err := c.Sandbox("sbx_1").Pty.Create(context.Background(), PtyOptions{})
	if err != nil {
		t.Fatalf("create: %v", err)
	}
	defer pty.Detach()
	io.Copy(io.Discard, pty)
	serverNames, hosts := box.seen()
	if len(serverNames) != 1 || serverNames[0] != directBoxHost || len(hosts) != 1 || hosts[0] != host {
		t.Fatalf("server names %q, hosts %q; want %q at %q", serverNames, hosts, directBoxHost, host)
	}
}

func TestDirectDialRefusesThePtyOnACertificateForAnotherName(t *testing.T) {
	pool, cert := throwawayCA(t, "other.test")
	box := &directBox{}
	server := box.start(t, cert)
	c, _ := directClient(t, server, pool)

	ctx, cancel := context.WithTimeout(context.Background(), 300*time.Millisecond)
	defer cancel()
	_, err := c.Sandbox("sbx_1").Pty.Create(ctx, PtyOptions{})
	if err == nil {
		t.Fatal("the PTY opened on a certificate for another name")
	}
	serverNames, hosts := box.seen()
	if len(serverNames) == 0 || serverNames[0] != directBoxHost || len(hosts) != 0 {
		t.Fatalf("server names %q, hosts %q", serverNames, hosts)
	}
}
