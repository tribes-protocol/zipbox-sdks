package zipbox

import (
	"bytes"
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"testing"
)

func TestMachineQuotes(t *testing.T) {
	data, err := os.ReadFile(filepath.Join(fixturesDir(t), "../vectors/machine_quote.json"))
	if err != nil {
		t.Fatal(err)
	}
	var vectors struct {
		Cases []struct {
			Name  string
			Input struct {
				MachineSize
				Preset      string
				HoursPerDay int
			}
			Context struct {
				Current *struct {
					MachineSize
					PricingTerms string
					USDPerHour   string
				}
			}
			Expected MachineQuote
		}
	}
	if err = json.Unmarshal(data, &vectors); err != nil || len(vectors.Cases) == 0 {
		t.Fatal("invalid vectors", err)
	}
	for _, v := range vectors.Cases {
		t.Run(v.Name, func(t *testing.T) {
			q, cur, size := v.Expected, v.Context.Current, v.Input.MachineSize
			if v.Input.Preset != "" {
				disk := size.DiskGB
				if disk == 0 {
					disk = 20
					if cur != nil {
						disk = cur.DiskGB
					}
				}
				resolved, err := PresetSize(v.Input.Preset, disk)
				if err != nil {
					t.Fatal(err)
				}
				size = resolved
			}
			same := cur != nil && cur.MachineSize == size
			allowance := cur != nil && cur.PricingTerms == "allowance"
			extra := max(0, size.VCPUs-size.MemMiB/2048)
			disk := (size.DiskGB - 20) * 5
			if same && allowance {
				disk = 0
			}
			hours := v.Input.HoursPerDay
			if hours == 0 {
				hours = 24
			}
			micro := (q.MonthlyCents*10000 + 365) / 730
			if q.MachineSize != size || q.IsNoop != same || q.EndsAllowance != (allowance && !same) || q.IncludedVCPUs != size.MemMiB/2048 ||
				q.ExtraVCPUs != extra || q.RamCents != size.MemMiB/1024*250 || q.ExtraCPUCents != extra*250 || q.DiskCents != disk ||
				q.MonthlyCents != q.RamCents+q.ExtraCPUCents+disk+q.StoredRateAdjustmentCents || q.HoursPerDay != hours ||
				q.EstimatedMonthlyCents != (q.MonthlyCents*hours+12)/24 || q.USDPerHour != fmt.Sprintf("%d.%06d", micro/1000000, micro%1000000) ||
				same && q.USDPerHour != cur.USDPerHour {
				t.Errorf("quote mismatch: %+v", q)
			}
		})
	}
}

func TestResizePreviewRequiresDecisions(t *testing.T) {
	data, err := os.ReadFile(filepath.Join(fixturesDir(t), "sandboxes_resize_preview.json"))
	if err != nil {
		t.Fatal(err)
	}
	var fixture struct {
		Expect struct{ Result json.RawMessage }
	}
	if err := json.Unmarshal(data, &fixture); err != nil {
		t.Fatal(err)
	}
	var preview ResizePreview
	if err := json.Unmarshal(fixture.Expect.Result, &preview); err != nil {
		t.Fatal(err)
	}
	for _, key := range []string{"endsAllowance", "starts", "restarts", "isNoop", "pricingRevision", "priceVersion", "diskCents"} {
		incomplete := bytes.Replace(fixture.Expect.Result, []byte(key), []byte("missing"), 1)
		if err := json.Unmarshal(incomplete, &preview); err == nil {
			t.Errorf("accepted preview without %s", key)
		}
	}
}
