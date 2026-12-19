package cli

import (
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"reflect"
	"strings"
	"sync/atomic"
	"testing"
)

func fixtureResponse(t *testing.T, name string) []byte {
	t.Helper()
	// The standalone Go mirror ships the same fixtures under testdata.
	dir := "../../../conformance/fixtures"
	if _, err := os.Stat("../../testdata/conformance"); err == nil {
		dir = "../../testdata/conformance"
	}
	data, err := os.ReadFile(filepath.Join(dir, "sandboxes_"+name+".json"))
	if err != nil {
		t.Fatal(err)
	}
	var fixture struct {
		Exchanges []struct {
			Response struct{ Body json.RawMessage }
		}
	}
	if err = json.Unmarshal(data, &fixture); err != nil {
		t.Fatal(err)
	}
	return fixture.Exchanges[0].Response.Body
}

func TestSizeFlags(t *testing.T) {
	body := fixtureResponse(t, "create_with_machine_size")
	for _, tc := range []struct{ flags, want string }{
		{"--size xs", `{"tier":"xs"}`},
		{"--vcpus 3 --mem 4 --disk 80", `{"machineSize":{"vcpus":3,"memMib":4096,"diskGb":80}}`},
		{"--vcpus 8 --mem 32 --disk 20", `{"machineSize":{"vcpus":8,"memMib":32768,"diskGb":20}}`},
		{"--vcpus 9 --mem 32 --disk 20", ""}, {"--vcpus 8 --mem 34 --disk 20", ""},
		{"--tier s", ""}, {"--size xxl", ""}, {"--size s --vcpus 2 --mem 4 --disk 80", ""},
		{"--mem 2", ""}, {"--vcpus 2 --mem 3 --disk 20", ""}, {"--vcpus 2 --mem 4 --disk 320", ""},
	} {
		t.Run(tc.flags, func(t *testing.T) {
			server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				var got, want map[string]interface{}
				if r.URL.Path != "/sandbox/identity/claim" || json.NewDecoder(r.Body).Decode(&got) != nil || json.Unmarshal([]byte(tc.want), &want) != nil || !reflect.DeepEqual(got, want) {
					t.Errorf("unexpected claim: %v", got)
				}
				w.Write(body)
			}))
			defer server.Close()
			h := newHarness(t, server.URL, "")
			h.env["ZIPBOX_API_KEY"] = testKey
			code := h.run(strings.Fields("sandbox create " + tc.flags)...)
			if (code == 0) != (tc.want != "") {
				t.Fatalf("exit %d: %s", code, h.err)
			}
		})
	}
}

func TestResizeConsent(t *testing.T) {
	const id = "83eb8c82-077b-44b8-abf6-9a450ee11ab1"
	const yes = " --yes --expected-revision 2 --price-version 1 --expected-monthly-cents 1400 --request-id " + id
	const all = yes + " --confirm-restart --acknowledge-allowance"
	preview := fixtureResponse(t, "resize_preview")
	receipt := fixtureResponse(t, "resize_confirmed")
	stale := fixtureResponse(t, "resize_stale")
	for _, tc := range []struct {
		name, flags, input string
		submit, success    bool
	}{
		{"preview", " --preview --json", "", false, true}, {"no tty", "", "", false, false},
		{"cancel", "", "n\n", false, false}, {"keep free disk", "", "y\nn\n", false, false},
		{"consent", " --request-id " + id, "y\ny\n", true, true},
		{"missing restart", yes + " --acknowledge-allowance", "", false, false},
		{"missing consent", yes + " --confirm-restart", "", false, false},
		{"price changed", strings.Replace(all, "1400", "1500", 1), "", false, false},
		{"revision changed", strings.Replace(all, "revision 2", "revision 1", 1), "", false, false},
		{"version changed", strings.Replace(all, "version 1", "version 0", 1), "", false, false},
		{"confirmed", all, "", true, true}, {"stale", all, "", true, false},
	} {
		t.Run(tc.name, func(t *testing.T) {
			var submitted atomic.Int32
			server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				switch r.URL.Path {
				case "/sandbox":
					io.WriteString(w, `[{"id":"sbx_1","status":"running"}]`)
				case "/sandbox/sbx_1/resize/preview":
					w.Write(preview)
				case "/sandbox/sbx_1/resize":
					submitted.Add(1)
					var got, want map[string]interface{}
					if json.NewDecoder(r.Body).Decode(&got) != nil || json.Unmarshal([]byte(`{"requestId":"`+id+`","machineSize":{"vcpus":2,"memMib":4096,"diskGb":100},"expectedRevision":2,"priceVersion":1,"expectedMonthlyCents":1400,"confirmRestart":true,"acknowledgeAllowance":true}`), &want) != nil || !reflect.DeepEqual(got, want) {
						t.Errorf("confirmation %v", got)
					}
					if tc.name == "stale" {
						w.WriteHeader(409)
						w.Write(stale)
						return
					}
					w.WriteHeader(202)
					w.Write(receipt)
				default:
					t.Errorf("unexpected %s", r.URL.Path)
					w.WriteHeader(400)
				}
			}))
			defer server.Close()
			h := newHarness(t, server.URL, tc.input)
			h.env["ZIPBOX_API_KEY"] = testKey
			h.app.stdinIsTerminal = func() bool { return tc.input != "" }
			code := h.run(strings.Fields("sandbox resize sbx_1 --vcpus 2 --mem 4 --disk 100" + tc.flags)...)
			if (code == 0) != tc.success || submitted.Load() > 1 || (submitted.Load() == 1) != tc.submit {
				t.Fatalf("exit %d, submitted %d: %s", code, submitted.Load(), h.err)
			}
			if tc.name == "preview" {
				if !json.Valid(h.out.Bytes()) {
					t.Errorf("invalid preview: %s", h.out)
				}
			} else {
				for _, word := range []string{"Grandfathered disk", "$0.013699/hour", "$0.019178/hour", "$14.00/month", "Running programs stop"} {
					if !strings.Contains(h.err.String(), word) {
						t.Errorf("missing %s in %s", word, h.err)
					}
				}
			}
		})
	}
}

func TestResizeStoppedBox(t *testing.T) {
	approved := []string{
		"--yes", "--request-id", "83eb8c82-077b-44b8-abf6-9a450ee11ab1",
		"--price-version", "1", "--expected-revision", "2", "--expected-monthly-cents", "800",
		"--acknowledge-allowance",
	}
	for _, tc := range []struct {
		name, preview, size, input string
		flags                      []string
		success, submit            bool
	}{
		{"no-op", "resize_preview_noop", "m", "", nil, true, false},
		{"decline start", "resize_preview_preset", "xs", "n\n", nil, false, false},
		{"approve start", "resize_preview_preset", "xs", "y\ny\n", nil, true, true},
		{"approved flags", "resize_preview_preset", "xs", "", approved, true, true},
		{"unexpected restart approval", "resize_preview_preset", "xs", "", append(approved, "--confirm-restart"), false, false},
	} {
		t.Run(tc.name, func(t *testing.T) {
			preview := fixtureResponse(t, tc.preview)
			var submitted atomic.Int32
			server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				switch r.URL.Path {
				case "/sandbox":
					io.WriteString(w, `[{"id":"sbx_1","status":"paused"}]`)
				case "/sandbox/sbx_1/resize/preview":
					w.Write(preview)
				case "/sandbox/sbx_1/resize":
					submitted.Add(1)
					var body struct {
						RequestID            string
						ConfirmRestart       *bool
						AcknowledgeAllowance bool
					}
					if json.NewDecoder(r.Body).Decode(&body) != nil || body.ConfirmRestart == nil || *body.ConfirmRestart || !body.AcknowledgeAllowance {
						t.Error("expected explicit false for restart and separate allowance consent")
					}
					w.WriteHeader(202)
					io.WriteString(w, `{"requestId":"`+body.RequestID+`","machineSize":{"vcpus":1,"memMib":2048,"diskGb":80},"status":"pending"}`)
				default:
					t.Errorf("unexpected %s", r.URL.Path)
					w.WriteHeader(400)
				}
			}))
			defer server.Close()
			h := newHarness(t, server.URL, tc.input)
			h.env["ZIPBOX_API_KEY"] = testKey
			h.app.stdinIsTerminal = func() bool { return tc.input != "" }
			code := h.run(append([]string{"sandbox", "resize", "sbx_1", "--size", tc.size}, tc.flags...)...)
			if (code == 0) != tc.success || submitted.Load() > 1 || (submitted.Load() == 1) != tc.submit {
				t.Fatalf("exit %d, submitted %d: %s", code, submitted.Load(), h.err)
			}
			if tc.name == "no-op" {
				if !strings.Contains(h.out.String(), "Already this size") || strings.Contains(h.out.String(), "billing begins") {
					t.Errorf("incorrect no-op: %s", h.out)
				}
			} else if !strings.Contains(h.err.String(), "billing begins at the target rate") || (tc.input != "" && !strings.Contains(h.err.String(), "Resize and start this box at this rate? It is not running now and bills once it starts.")) {
				t.Errorf("missing start warning: %s", h.err)
			}
		})
	}
}
