package zipbox

import (
	"context"
	"errors"
	"io"
	"net"
	"net/http"
	"net/url"
	"path"
	"strings"
	"time"
)

// Box is a handle to one box. It is cheap to create (Client.Sandbox makes no
// call) and safe for concurrent use. The box token it needs is fetched on first
// use and cached by the client.
type Box struct {
	// ID is the box id.
	ID string
	// Detail is the last box row this handle read, when it read one.
	Detail *SandboxDetail

	// Files reads and writes the box's filesystem.
	Files *FilesService
	// Commands manages commands started with ExecBackground.
	Commands *CommandsService
	// Pty opens interactive terminals on the box.
	Pty *PtyService
	// Preview publishes a local port at a public HTTPS URL.
	Preview *PreviewService
	// Tailscale joins the box to your own tailnet.
	Tailscale *TailscaleService

	client *Client
}

// Sandbox returns a handle to the box with this id. It makes no network call.
func (c *Client) Sandbox(id string) *Box {
	b := &Box{ID: id, client: c}
	b.Files = &FilesService{box: b}
	b.Commands = &CommandsService{box: b}
	b.Pty = &PtyService{box: b}
	b.Preview = &PreviewService{box: b}
	b.Tailscale = &TailscaleService{box: b}
	return b
}

// Refresh re-reads the box row.
func (b *Box) Refresh(ctx context.Context) (*SandboxDetail, error) {
	detail, err := b.client.Sandboxes.Get(ctx, b.ID)
	if err != nil {
		return nil, err
	}
	b.Detail = detail
	return detail, nil
}

// WaitReady waits until the box is ready (see SandboxesService.WaitReady).
func (b *Box) WaitReady(ctx context.Context) (*SandboxDetail, error) {
	ready, err := b.client.Sandboxes.WaitReady(ctx, b.ID)
	if err != nil {
		return nil, err
	}
	b.Detail = ready.Detail
	return b.Detail, nil
}

// Pause pauses the box (nothing billed while paused) and returns its row, paused
// (see SandboxesService.Pause).
func (b *Box) Pause(ctx context.Context) (*SandboxDetail, error) {
	paused, err := b.client.Sandboxes.Pause(ctx, b.ID)
	if err != nil {
		return nil, err
	}
	b.Detail = paused.Detail
	return b.Detail, nil
}

// Resume resumes the paused box and returns its row, ready. A box still stopping
// is resumed once its Pause lands (see SandboxesService.Resume).
func (b *Box) Resume(ctx context.Context) (*SandboxDetail, error) {
	ready, err := b.client.Sandboxes.Resume(ctx, b.ID)
	if err != nil {
		return nil, err
	}
	b.Detail = ready.Detail
	return b.Detail, nil
}

// Stop is an alias of Pause: the same request and the same result.
func (b *Box) Stop(ctx context.Context) (*SandboxDetail, error) { return b.Pause(ctx) }

// Start is an alias of Resume: the same request and the same result.
func (b *Box) Start(ctx context.Context) (*SandboxDetail, error) { return b.Resume(ctx) }

// Restart hard-restarts the box. Files survive; running processes do not.
func (b *Box) Restart(ctx context.Context) error { return b.client.Sandboxes.Restart(ctx, b.ID) }

// CancelTransition cancels the box's state change in flight (see
// SandboxesService.CancelTransition).
func (b *Box) CancelTransition(ctx context.Context) (TransitionCancelOutcome, error) {
	return b.client.Sandboxes.CancelTransition(ctx, b.ID)
}

// Delete deletes the box, permanently and at once (see SandboxesService.Delete).
func (b *Box) Delete(ctx context.Context, opts ...DeleteOption) error {
	return b.client.Sandboxes.Delete(ctx, b.ID, opts...)
}

// PreviewResize reads the price and consequences of this change.
func (b *Box) PreviewResize(ctx context.Context, target ResizeTarget) (*ResizePreview, error) {
	return b.client.Sandboxes.PreviewResize(ctx, b.ID, target)
}

// Resize submits an explicit confirmation.
func (b *Box) Resize(ctx context.Context, confirmation ResizeConfirmation) (*ResizeResult, error) {
	return b.client.Sandboxes.Resize(ctx, b.ID, confirmation)
}

// SetDeadline sets or moves the box's delete deadline (see
// SandboxesService.SetDeadline).
func (b *Box) SetDeadline(ctx context.Context, opts DeadlineOptions) (*SandboxDeadline, error) {
	return b.client.Sandboxes.SetDeadline(ctx, b.ID, opts)
}

// ClearDeadline removes the box's delete deadline (see
// SandboxesService.ClearDeadline).
func (b *Box) ClearDeadline(ctx context.Context) (*SandboxDeadline, error) {
	return b.client.Sandboxes.ClearDeadline(ctx, b.ID)
}

type boxCreds struct {
	baseURL string
	token   string
	detail  *SandboxDetail
	// reachable records a private box that answered the reachability probe.
	reachable bool
}

// storeCreds caches the box target a ready detail names and returns it, or nil
// when the detail names none. A private box keeps its reachability while its
// origin stays the same.
func (c *Client) storeCreds(id string, detail *SandboxDetail) *boxCreds {
	if !detail.Ready || detail.BaseURL == nil || detail.BoxToken == nil || *detail.BoxToken == "" {
		return nil
	}
	creds := &boxCreds{baseURL: strings.TrimRight(*detail.BaseURL, "/"), token: *detail.BoxToken, detail: detail}
	c.mu.Lock()
	if previous := c.creds[id]; previous != nil && previous.baseURL == creds.baseURL && detail.PrivateMode {
		creds.reachable = previous.reachable
	}
	c.creds[id] = creds
	c.lastOrigins[id] = creds
	c.rememberAddress(creds.baseURL, detail.DirectIPv4)
	c.mu.Unlock()
	return creds
}

func (c *Client) forget(id string) {
	c.mu.Lock()
	delete(c.creds, id)
	c.mu.Unlock()
}

// boxCreds returns the cached origin and token for a box, fetching them when
// absent or when refresh is set. A box that is not ready is box_not_running.
func (c *Client) boxCreds(ctx context.Context, id string, refresh bool) (*boxCreds, error) {
	if !refresh {
		c.mu.Lock()
		cached := c.creds[id]
		c.mu.Unlock()
		if cached != nil {
			return c.ensureReachable(ctx, id, cached)
		}
	}
	detail, err := c.Sandboxes.Get(ctx, id)
	if err != nil {
		return nil, err
	}
	return c.credsFor(ctx, id, detail)
}

// credsFor caches and returns the box target a detail read names. A box that is
// not ready is box_not_running.
func (c *Client) credsFor(ctx context.Context, id string, detail *SandboxDetail) (*boxCreds, error) {
	if !detail.Ready || detail.BaseURL == nil {
		c.forget(id)
		return nil, boxNotReadyError(id, detail)
	}
	creds := c.storeCreds(id, detail)
	if creds == nil {
		return nil, newError(CodeUnauthorized, "the control plane returned no box token; box APIs need an API key")
	}
	return c.ensureReachable(ctx, id, creds)
}

// reresolve drops a box's cached target and re-reads the box with the readiness
// wait Create uses, after a request to it was never sent: a box's origin can move (a
// claimed box leaves its boot name once). The wait's verdict on a box that will not
// become ready by itself is returned as it is.
func (c *Client) reresolve(ctx context.Context, id string) (*boxCreds, error) {
	c.forget(id)
	detail, err := c.Sandboxes.waitSettled(ctx, id)
	if err != nil {
		return nil, err
	}
	return c.credsFor(ctx, id, detail)
}

// defaultPrivateProbeTimeout bounds the reachability probe of a private box. It is a
// probe, not a call: the box-direct call itself still has no deadline.
const defaultPrivateProbeTimeout = 5 * time.Second

// unroutable reports a failure to reach the box's address at all: DNS, a failed
// dial, or the probe deadline. A TLS failure is not one: the box answered.
func unroutable(err error) bool {
	var opErr *net.OpError
	var dnsErr *net.DNSError
	return errors.Is(err, context.DeadlineExceeded) || errors.As(err, &dnsErr) ||
		(errors.As(err, &opErr) && opErr.Op == "dial")
}

// ensureReachable checks, once per box, that a private box answers from this
// device. A private box answers only devices on its owner's tailnet; off the
// tailnet its address does not route and a call would hang, so a network
// failure is box_private_unreachable instead. Any HTTP answer counts as
// reachable, and only success is cached.
func (c *Client) ensureReachable(ctx context.Context, id string, creds *boxCreds) (*boxCreds, error) {
	if creds.detail == nil || !creds.detail.PrivateMode {
		return creds, nil
	}
	c.mu.Lock()
	reachable := creds.reachable
	c.mu.Unlock()
	if reachable {
		return creds, nil
	}
	probeCtx, cancel := context.WithTimeout(ctx, c.privateProbeTimeout)
	defer cancel()
	req, err := http.NewRequestWithContext(probeCtx, "GET", creds.baseURL+"/challenge", nil)
	if err != nil {
		return nil, err
	}
	req.Header.Set("User-Agent", "zipbox-sdk-go/"+Version)
	resp, err := c.httpClient.Do(req)
	if err != nil {
		if ctx.Err() != nil {
			return nil, ctx.Err()
		}
		if unroutable(err) {
			name := id
			if creds.detail.Name != nil && *creds.detail.Name != "" {
				name = *creds.detail.Name
			}
			return nil, newError(CodeBoxPrivateUnreachable, name+" is private: it can only be reached from devices on your tailnet. "+
				"Turn on Tailscale on this device (https://tailscale.com/download).")
		}
	} else {
		_ = resp.Body.Close()
	}
	c.mu.Lock()
	creds.reachable = true
	c.mu.Unlock()
	return creds, nil
}

// A preview can need multiple execs. Its ID lives outside both retry loops.
type operationIDKey struct{}

// do sends a request to the box. A 401 re-fetches the box token once and
// retries; a second 401 is returned as unauthorized.
//
// A request that was never sent (connect, DNS, TLS handshake) sleeps one rung of
// the backoff ladder, then re-reads the box with reresolve and retries on the
// target it returns, with no attempt ceiling: ctx is the only bound. The ladder
// grows across re-reads and resets only when the box answers.
func (b *Box) do(ctx context.Context, req *request, boxPath string) (*boxResponse, error) {
	creds, err := b.client.boxCreds(ctx, b.ID, false)
	if err != nil {
		return nil, err
	}
	operationID, ok := ctx.Value(operationIDKey{}).(string)
	if !ok {
		operationID = newID()
	}
	refetched := false
	unsent := 0
	for {
		r := *req
		r.box = true
		r.url = creds.baseURL + boxPath
		r.headers = map[string]string{"Authorization": "Bearer " + creds.token, "Zipbox-Operation-Id": operationID}
		for k, v := range req.headers {
			r.headers[k] = v
		}
		resp, sendErr := b.client.do(ctx, &r)
		if sendErr == nil {
			return &boxResponse{Response: resp, creds: creds}, nil
		}
		if zerr, ok := asError(sendErr); ok && zerr.unsent {
			if sleepErr := sleep(ctx, b.client.backoff(unsent)); sleepErr != nil {
				return nil, sleepErr
			}
			unsent++
			fresh, resolveErr := b.client.reresolve(ctx, b.ID)
			if resolveErr != nil {
				return nil, resolveErr
			}
			creds = fresh
			continue
		}
		if !refetched && IsCode(sendErr, CodeUnauthorized) {
			refetched = true
			unsent = 0
			fresh, refetchErr := b.client.boxCreds(ctx, b.ID, true)
			if refetchErr != nil {
				return nil, refetchErr
			}
			creds = fresh
			continue
		}
		if IsCode(sendErr, CodeUnauthorized) {
			// Not a deleted key: that fails the re-read above, at the control plane.
			// The control plane just vouched for this key, so the box has not
			// received its token yet.
			zerr := newError(CodeUnauthorized, "box "+b.ID+" has not received this API key's token yet: "+
				"the control plane accepts the key, the box does not. A key created moments ago "+
				"reaches its running boxes within seconds; retry then")
			zerr.Status = http.StatusUnauthorized
			zerr.Retryable = true
			return nil, zerr
		}
		return nil, sendErr
	}
}

func (b *Box) json(ctx context.Context, method, boxPath string, query url.Values, in any, out any) error {
	req := &request{method: method, query: query, retry: method == "GET"}
	if in != nil {
		body, err := jsonBody(in)
		if err != nil {
			return err
		}
		req.body = body
		req.contentType = "application/json"
	}
	resp, err := b.do(ctx, req, boxPath)
	if err != nil {
		return err
	}
	defer resp.Body.Close()
	if out == nil {
		_, _ = io.Copy(io.Discard, resp.Body)
		return nil
	}
	return decodeJSON(resp.Body, out)
}

// host is the custom preview apex, without the transport prefix or port: `box--` on
// a public box (box--demo.zbox.sh), `box.` on a private one (box.demo.zbox.sh). Only
// one prefix is ever dropped.
func (b *Box) host(ctx context.Context) (string, error) {
	creds, err := b.client.boxCreds(ctx, b.ID, false)
	if err != nil {
		return "", err
	}
	u, err := url.Parse(creds.baseURL)
	if err != nil {
		return "", err
	}
	host := u.Hostname()
	for _, prefix := range []string{"box--", "box."} {
		if strings.HasPrefix(host, prefix) {
			return strings.TrimPrefix(host, prefix), nil
		}
	}
	return host, nil
}

// WorkspaceDir is where relative paths resolve and commands start by default.
const WorkspaceDir = "/root/workspace"

// ResolvePath joins a relative path to WorkspaceDir; an absolute path is cleaned.
func ResolvePath(p string) string {
	if strings.HasPrefix(p, "/") {
		return path.Clean(p)
	}
	return path.Join(WorkspaceDir, p)
}

type boxResponse struct {
	*http.Response
	creds *boxCreds
}

// preconnectPath is the box's health route: unauthenticated and cheap, and what its
// host itself probes. A resume pre-connects with it.
const preconnectPath = "/healthz"

// preconnect opens a connection to the box's last known origin on the client's own
// pool: one GET of its health route, its body drained so the connection returns to
// the pool. It runs in the background and is never waited for or retried; a failure
// changes nothing. It returns that origin and a func that drops the request, or ""
// and nil when this client never saw the box ready or the box is private (off its
// tailnet the connect would hang).
//
// Safe to dial early, unlike a create's placed origin: it is the origin a ready answer
// already named for this box, an existing name whose DNS record is live and proven,
// never a fresh name.
func (c *Client) preconnect(id string) (string, context.CancelFunc) {
	c.mu.Lock()
	last := c.lastOrigins[id]
	c.mu.Unlock()
	if last == nil || last.detail == nil || last.detail.PrivateMode {
		return "", nil
	}
	return last.baseURL, c.preconnectOrigin(last.baseURL)
}

// preconnectOrigin opens a connection to origin the same way. It returns the func that
// drops the request.
func (c *Client) preconnectOrigin(origin string) context.CancelFunc {
	ctx, cancel := context.WithCancel(context.Background())
	go func() {
		defer cancel()
		req, err := http.NewRequestWithContext(ctx, http.MethodGet, origin+preconnectPath, nil)
		if err != nil {
			return
		}
		req.Header.Set("User-Agent", "zipbox-sdk-go/"+Version)
		resp, err := c.httpClient.Do(req)
		if err != nil {
			return
		}
		_, _ = io.Copy(io.Discard, resp.Body)
		_ = resp.Body.Close()
	}()
	return cancel
}
