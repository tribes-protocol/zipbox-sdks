package zipbox

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"path/filepath"
	"reflect"
	"sort"
	"strings"
	"sync"
	"testing"
	"time"
)

// The shared SDK conformance suite (sdks/conformance/README.md): every fixture
// is served by a mock that checks each request against the next exchange.

type fixture struct {
	Name        string `json:"name"`
	Description string `json:"description"`
	Call        struct {
		Op   string         `json:"op"`
		Args map[string]any `json:"args"`
	} `json:"call"`
	Exchanges []exchange `json:"exchanges"`
	Expect    struct {
		Result json.RawMessage `json:"result"`
		Error  map[string]any  `json:"error"`
	} `json:"expect"`
}

type exchange struct {
	Request struct {
		Method   string            `json:"method"`
		Path     string            `json:"path"`
		Headers  map[string]string `json:"headers"`
		Body     json.RawMessage   `json:"body"`
		BodyText *string           `json:"bodyText"`
	} `json:"request"`
	Response struct {
		Status   int               `json:"status"`
		Headers  map[string]string `json:"headers"`
		Body     json.RawMessage   `json:"body"`
		BodyText *string           `json:"bodyText"`
	} `json:"response"`
}

const testAPIKey = "zb_TTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTT"

func fixturesDir(t *testing.T) string {
	for _, dir := range []string{os.Getenv("ZIPBOX_CONFORMANCE_DIR"), "testdata/conformance", "../conformance/fixtures"} {
		if dir == "" {
			continue
		}
		if info, err := os.Stat(dir); err == nil && info.IsDir() {
			return dir
		}
	}
	t.Fatal("conformance fixtures not found (sdks/conformance/fixtures, or testdata/conformance in the zipbox-go mirror)")
	return ""
}

type mockServer struct {
	t         *testing.T
	mu        sync.Mutex
	exchanges []exchange
	next      int
	failures  []string
	// previous is the headers of the request before this one, for {{SAME}}.
	previous http.Header
}

func (m *mockServer) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	m.mu.Lock()
	if m.next >= len(m.exchanges) {
		m.failures = append(m.failures, fmt.Sprintf("unexpected request %s %s (all exchanges served)", r.Method, r.RequestURI))
		m.mu.Unlock()
		http.Error(w, "unexpected", 500)
		return
	}
	ex := m.exchanges[m.next]
	m.next++
	previous := m.previous
	m.previous = r.Header.Clone()
	m.mu.Unlock()
	body, _ := io.ReadAll(r.Body)
	if problem := matchRequest(ex, r, body, previous); problem != "" {
		m.mu.Lock()
		m.failures = append(m.failures, fmt.Sprintf("exchange %d: %s", m.next-1, problem))
		m.mu.Unlock()
		http.Error(w, problem, 500)
		return
	}
	for k, v := range ex.Response.Headers {
		w.Header().Set(k, v)
	}
	if ex.Response.BodyText != nil {
		w.WriteHeader(ex.Response.Status)
		_, _ = io.WriteString(w, *ex.Response.BodyText)
		return
	}
	if len(ex.Response.Body) > 0 {
		w.Header().Set("Content-Type", "application/json")
	}
	w.WriteHeader(ex.Response.Status)
	_, _ = w.Write(ex.Response.Body)
}

// matchRequest checks r against the exchange. previous is the headers of the
// fixture's previous request, which `{{SAME}}` compares against.
func matchRequest(ex exchange, r *http.Request, body []byte, previous http.Header) string {
	want := ex.Request
	if r.Method != want.Method {
		return fmt.Sprintf("method %s, want %s", r.Method, want.Method)
	}
	if r.RequestURI != want.Path {
		return fmt.Sprintf("path %s, want %s", r.RequestURI, want.Path)
	}
	for name, value := range want.Headers {
		got := r.Header.Get(name)
		// net/http moves Host out of the header map.
		if strings.EqualFold(name, "host") {
			got = r.Host
		}
		if value == "{{ANY}}" {
			if got == "" {
				return fmt.Sprintf("header %s missing", name)
			}
			continue
		}
		if value == "{{SAME}}" {
			if got == "" || previous == nil || got != previous.Get(name) {
				return fmt.Sprintf("header %s = %q, want the previous request's %q", name, got, previous.Get(name))
			}
			continue
		}
		if got != value {
			return fmt.Sprintf("header %s = %q, want %q", name, got, value)
		}
	}
	if len(want.Body) > 0 {
		var gotBody, wantBody any
		if err := json.Unmarshal(body, &gotBody); err != nil {
			return fmt.Sprintf("body is not JSON: %q", body)
		}
		_ = json.Unmarshal(want.Body, &wantBody)
		if !bodyMatches(wantBody, gotBody) {
			return fmt.Sprintf("body %s, want %s", body, want.Body)
		}
	}
	if want.BodyText != nil && string(body) != *want.BodyText {
		return fmt.Sprintf("body %q, want %q", body, *want.BodyText)
	}
	return ""
}

// bodyMatches is deep equality where the string "{{ANY}}" in want matches any
// non-null value (a freshly sealed envelope, for one).
func bodyMatches(want, got any) bool {
	switch w := want.(type) {
	case string:
		if w == "{{ANY}}" {
			return got != nil
		}
	case map[string]any:
		g, ok := got.(map[string]any)
		if !ok || len(g) != len(w) {
			return false
		}
		for k, v := range w {
			gv, present := g[k]
			if !present || !bodyMatches(v, gv) {
				return false
			}
		}
		return true
	case []any:
		g, ok := got.([]any)
		if !ok || len(g) != len(w) {
			return false
		}
		for i := range w {
			if !bodyMatches(w[i], g[i]) {
				return false
			}
		}
		return true
	}
	return reflect.DeepEqual(want, got)
}

func str(args map[string]any, key string) string {
	v, _ := args[key].(string)
	return v
}

func boolArg(args map[string]any, key string) bool {
	v, _ := args[key].(bool)
	return v
}

// deadlineOptions is a fixture's delete deadline, DeleteAt as a native time.Time
// (the SDK writes its ISO form).
func deadlineOptions(args map[string]any) DeadlineOptions {
	opts := DeadlineOptions{}
	if at := str(args, "deleteAt"); at != "" {
		opts.DeleteAt, _ = time.Parse(time.RFC3339Nano, at)
	}
	if ttl, ok := args["ttlSeconds"].(float64); ok {
		opts.TTLSeconds = int(ttl)
	}
	return opts
}

func createOptions(args map[string]any) CreateOptions {
	deadline := deadlineOptions(args)
	var target ResizeTarget
	raw, _ := json.Marshal(args)
	if err := json.Unmarshal(raw, &target); err != nil {
		panic(err)
	}
	return CreateOptions{MachineSize: target.MachineSize,
		Name: str(args, "name"), Tier: str(args, "tier"), SSHPublicKey: str(args, "sshPublicKey"), Mailbox: boolArg(args, "mailbox"), Private: boolArg(args, "private"), ImageURL: str(args, "imageUrl"),
		DeleteAt: deadline.DeleteAt, TTLSeconds: deadline.TTLSeconds,
	}
}

// invoke maps a fixture op onto the Go SDK and returns its result as JSON-ready data.
func invoke(ctx context.Context, c *Client, op string, args map[string]any) (any, error) {
	id := str(args, "id")
	box := c.Sandbox(id)
	switch op {
	case "sandboxes.list":
		return c.Sandboxes.List(ctx)
	case "sandboxes.get":
		return c.Sandboxes.Get(ctx, id)
	case "sandboxes.create":
		b, err := c.Sandboxes.Create(ctx, createOptions(args))
		if err != nil {
			return nil, err
		}
		return b.Detail, nil
	case "sandboxes.getOrCreate":
		opts := createOptions(args)
		opts.Name = ""
		b, err := c.Sandboxes.GetOrCreate(ctx, str(args, "name"), opts)
		if err != nil {
			return nil, err
		}
		return b.Detail, nil
	case "sandboxes.waitReady":
		b, err := c.Sandboxes.WaitReady(ctx, id)
		if err != nil {
			return nil, err
		}
		return b.Detail, nil
	case "sandboxes.pause", "sandboxes.stop":
		pause := c.Sandboxes.Pause
		if op == "sandboxes.stop" {
			pause = c.Sandboxes.Stop
		}
		b, err := pause(ctx, id)
		if err != nil {
			return nil, err
		}
		return b.Detail, nil
	case "sandboxes.resume", "sandboxes.start":
		resume := c.Sandboxes.Resume
		if op == "sandboxes.start" {
			resume = c.Sandboxes.Start
		}
		b, err := resume(ctx, id)
		if err != nil {
			return nil, err
		}
		return b.Detail, nil
	case "sandboxes.restart":
		return nil, c.Sandboxes.Restart(ctx, id)
	case "sandboxes.cancelTransition":
		outcome, err := c.Sandboxes.CancelTransition(ctx, id)
		if err != nil {
			return nil, err
		}
		return map[string]string{"text": string(outcome)}, nil
	case "sandboxes.fork":
		opts := ForkOptions{Name: str(args, "name"), SourcePolicy: ForkSourcePolicy(str(args, "sourcePolicy")), Private: boolArg(args, "private"), TailscaleAuthKey: str(args, "tailscaleAuthKey")}
		if wait, ok := args["wait"].(bool); ok {
			opts.NoWait = !wait
		}
		b, err := c.Sandboxes.Fork(ctx, id, opts)
		if err != nil {
			return nil, err
		}
		return b.Detail, nil
	case "sandboxes.getFork":
		return c.Sandboxes.GetFork(ctx, id)
	case "sandboxes.previewResize":
		opts := createOptions(args)
		return c.Sandboxes.PreviewResize(ctx, id, ResizeTarget{Tier: opts.Tier, MachineSize: opts.MachineSize})
	case "sandboxes.resize":
		raw, _ := json.Marshal(args)
		var confirmation ResizeConfirmation
		if err := json.Unmarshal(raw, &confirmation); err != nil {
			return nil, err
		}
		return c.Sandboxes.Resize(ctx, id, confirmation)
	case "sandboxes.delete":
		if wait, ok := args["wait"].(bool); ok && !wait {
			return nil, c.Sandboxes.Delete(ctx, id, WithoutWait())
		}
		return nil, c.Sandboxes.Delete(ctx, id)
	case "sandbox.exec":
		return box.Exec(ctx, str(args, "cmd"))
	case "sandbox.execBackground":
		return box.ExecBackground(ctx, str(args, "cmd"))
	case "commands.events":
		stream, err := box.Commands.Events(ctx, str(args, "commandId"), str(args, "since"))
		if err != nil {
			return nil, err
		}
		defer stream.Close()
		var events []ExecEvent
		for stream.Next() {
			events = append(events, stream.Event())
		}
		if err := stream.Err(); err != nil {
			return nil, err
		}
		return map[string]any{"events": events}, nil
	case "commands.closeStdin":
		return nil, box.Commands.CloseStdin(ctx, str(args, "commandId"))
	case "sandbox.logs":
		lines, _ := args["lines"].(float64)
		logs, err := box.Logs(ctx, LogOptions{Since: str(args, "since"), Lines: int(lines), Unit: str(args, "unit")})
		if err != nil {
			return nil, err
		}
		return map[string]string{"text": logs}, nil
	case "commands.signal":
		return nil, box.Commands.Signal(ctx, str(args, "commandId"), Signal(str(args, "signal")))
	case "files.read":
		data, err := box.Files.Read(ctx, str(args, "path"))
		if err != nil {
			return nil, err
		}
		return map[string]string{"text": string(data)}, nil
	case "files.write":
		return nil, box.Files.Write(ctx, str(args, "path"), strings.NewReader(str(args, "content")))
	case "files.list":
		return box.Files.List(ctx, str(args, "path"))
	case "files.stat":
		return box.Files.Stat(ctx, str(args, "path"))
	case "files.mkdir":
		return nil, box.Files.Mkdir(ctx, str(args, "path"))
	case "files.move":
		return nil, box.Files.Move(ctx, str(args, "path"), str(args, "destination"))
	case "files.copy":
		return nil, box.Files.Copy(ctx, str(args, "path"), str(args, "destination"))
	case "files.delete":
		return nil, box.Files.Delete(ctx, str(args, "path"))
	case "preview.create":
		port, _ := args["port"].(float64)
		return box.Preview.Create(ctx, int(port), str(args, "label"))
	case "account.balance":
		return c.Account.Balance(ctx)
	case "account.whoami":
		return c.Account.WhoAmI(ctx)
	case "sandbox.setPrivate":
		return nil, box.SetPrivate(ctx, boolArg(args, "enabled"))
	case "sandbox.setDeadline":
		return box.SetDeadline(ctx, deadlineOptions(args))
	case "sandbox.clearDeadline":
		return box.ClearDeadline(ctx)
	case "tailscale.status":
		return box.Tailscale.Status(ctx)
	case "tailscale.connect":
		return nil, box.Tailscale.Connect(ctx, str(args, "authKey"))
	case "tailscale.disconnect":
		return nil, box.Tailscale.Disconnect(ctx)
	}
	return nil, fmt.Errorf("unknown op %s", op)
}

// subset reports where actual departs from the expected subset.
func subset(path string, expected, actual any) string {
	switch exp := expected.(type) {
	case map[string]any:
		if length, ok := exp["length"]; ok {
			list, isList := actual.([]any)
			if !isList {
				return fmt.Sprintf("%s: want a list, got %T", path, actual)
			}
			if int(length.(float64)) != len(list) {
				return fmt.Sprintf("%s: length %d, want %v", path, len(list), length)
			}
			items, _ := exp["items"].([]any)
			for i, item := range items {
				if p := subset(fmt.Sprintf("%s[%d]", path, i), item, list[i]); p != "" {
					return p
				}
			}
			return ""
		}
		act, ok := actual.(map[string]any)
		if !ok {
			return fmt.Sprintf("%s: want an object, got %T (%v)", path, actual, actual)
		}
		keys := make([]string, 0, len(exp))
		for k := range exp {
			keys = append(keys, k)
		}
		sort.Strings(keys)
		for _, k := range keys {
			if p := subset(path+"."+k, exp[k], act[k]); p != "" {
				return p
			}
		}
		return ""
	case []any:
		act, ok := actual.([]any)
		if !ok || len(act) != len(exp) {
			return fmt.Sprintf("%s: %v, want %v", path, actual, expected)
		}
		for i := range exp {
			if p := subset(fmt.Sprintf("%s[%d]", path, i), exp[i], act[i]); p != "" {
				return p
			}
		}
		return ""
	default:
		if !reflect.DeepEqual(expected, actual) {
			return fmt.Sprintf("%s: %v, want %v", path, actual, expected)
		}
		return ""
	}
}

func toJSONValue(t *testing.T, v any) any {
	data, err := json.Marshal(v)
	if err != nil {
		t.Fatalf("marshal result: %v", err)
	}
	var out any
	_ = json.Unmarshal(data, &out)
	return out
}

// deadOrigin is {{DEAD}}: an origin on a port that was bound and closed, so every
// dial to it is refused and nothing is sent.
func deadOrigin(t *testing.T) string {
	t.Helper()
	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	addr := ln.Addr().String()
	if err := ln.Close(); err != nil {
		t.Fatal(err)
	}
	return "http://" + addr
}

func TestConformance(t *testing.T) {
	dir := fixturesDir(t)
	files, err := filepath.Glob(filepath.Join(dir, "*.json"))
	if err != nil || len(files) == 0 {
		t.Fatalf("no fixtures in %s", dir)
	}
	for _, file := range files {
		t.Run(strings.TrimSuffix(filepath.Base(file), ".json"), func(t *testing.T) {
			mock := &mockServer{t: t}
			server := httptest.NewServer(mock)
			defer server.Close()
			base := server.URL
			u, _ := url.Parse(base)
			raw, err := os.ReadFile(file)
			if err != nil {
				t.Fatal(err)
			}
			text := strings.NewReplacer("{{BASE}}", base, "{{HOST}}", u.Hostname(), "{{PORT}}", u.Port(), "{{DEAD}}", deadOrigin(t)).Replace(string(raw))
			var fx fixture
			if err := json.Unmarshal([]byte(text), &fx); err != nil {
				t.Fatalf("parse fixture: %v", err)
			}
			mock.exchanges = fx.Exchanges
			c := New(testAPIKey, WithBaseURL(base), WithBackoff(time.Millisecond, 5*time.Millisecond), WithPollInterval(time.Millisecond, 5*time.Millisecond))
			ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
			defer cancel()
			result, callErr := invoke(ctx, c, fx.Call.Op, fx.Call.Args)

			mock.mu.Lock()
			failures := append([]string(nil), mock.failures...)
			served := mock.next
			mock.mu.Unlock()
			for _, f := range failures {
				t.Errorf("mock: %s", f)
			}
			if served != len(fx.Exchanges) {
				t.Errorf("served %d of %d exchanges", served, len(fx.Exchanges))
			}

			if fx.Expect.Error != nil {
				var zerr *Error
				if !errors.As(callErr, &zerr) {
					t.Fatalf("want a *zipbox.Error, got %v (result %v)", callErr, result)
				}
				got := map[string]any{"code": string(zerr.Code), "message": zerr.Message, "requestId": zerr.RequestID, "docsUrl": zerr.DocsURL, "retryable": zerr.Retryable}
				if zerr.Preview != nil {
					got["preview"] = toJSONValue(t, zerr.Preview)
				}
				if zerr.Status != 0 {
					got["status"] = float64(zerr.Status)
				}
				if p := subset("error", fx.Expect.Error, got); p != "" {
					t.Error(p)
				}
				return
			}
			if callErr != nil {
				t.Fatalf("call failed: %v", callErr)
			}
			var expected any
			_ = json.Unmarshal(fx.Expect.Result, &expected)
			if expected == nil {
				if result != nil && !reflect.ValueOf(result).IsZero() {
					t.Errorf("want no result, got %v", result)
				}
				return
			}
			if p := subset("result", expected, toJSONValue(t, result)); p != "" {
				t.Error(p)
			}
		})
	}
}
