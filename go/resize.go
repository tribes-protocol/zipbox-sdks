package zipbox

import (
	"context"
	"encoding/json"
	"net/url"
)

// ResizeTarget selects a compute preset (keep the current disk) or an exact target.
type ResizeTarget struct {
	Tier        string       `json:"tier,omitempty"`
	MachineSize *MachineSize `json:"machineSize,omitempty"`
}

// PendingResize - In-flight change. The committed shape and price remain in effect until success.
type PendingResize struct {
	RequestID      string      `json:"requestId"`
	SourceRevision int         `json:"sourceRevision"`
	Target         MachineSize `json:"target"`
	MonthlyCents   *int        `json:"monthlyCents"`
	USDPerHour     *string     `json:"usdPerHour"`
	PriceVersion   int         `json:"priceVersion"`
	EndsAllowance  bool        `json:"endsAllowance"`
	WasRunning     bool        `json:"wasRunning"`
}

// MachineQuote - Server quote. Monthly amounts are integer cents. Hourly USD is a six-place string.
type MachineQuote struct {
	MachineSize               MachineSize `json:"machineSize"`
	Label                     string      `json:"label"`
	IsNoop                    bool        `json:"isNoop"`
	EndsAllowance             bool        `json:"endsAllowance"`
	IncludedVCPUs             int         `json:"includedVcpus"`
	ExtraVCPUs                int         `json:"extraVcpus"`
	RamCents                  int         `json:"ramCents"`
	ExtraCPUCents             int         `json:"extraCpuCents"`
	DiskCents                 int         `json:"diskCents"`
	StoredRateAdjustmentCents int         `json:"storedRateAdjustmentCents"`
	MonthlyCents              int         `json:"monthlyCents"`
	USDPerHour                string      `json:"usdPerHour"`
	HoursPerDay               int         `json:"hoursPerDay"`
	EstimatedMonthlyCents     int         `json:"estimatedMonthlyCents"`
}

// CurrentPrice - Current committed shape, terms and rate.
type CurrentPrice struct {
	MachineSize  MachineSize `json:"machineSize"`
	PricingTerms string      `json:"pricingTerms"`
	USDPerHour   string      `json:"usdPerHour"`
	MonthlyCents int         `json:"monthlyCents"`
}

// ResizePreview - Read-only preview tied to one box and price version. Show it before asking for consent.
type ResizePreview struct {
	SandboxID       string       `json:"sandboxId"`
	PricingRevision int          `json:"pricingRevision"`
	PriceVersion    int          `json:"priceVersion"`
	Current         CurrentPrice `json:"current"`
	Target          MachineQuote `json:"target"`
	Starts          bool         `json:"starts"`
	Restarts        bool         `json:"restarts"`
}

// UnmarshalJSON rejects incomplete previews. A missing decision must never
// silently become false and suppress a prompt in the CLI.
func (p *ResizePreview) UnmarshalJSON(data []byte) error {
	var required struct {
		Starts          *bool
		Restarts        *bool
		PricingRevision *int
		PriceVersion    *int
		Target          struct {
			EndsAllowance *bool
			IsNoop        *bool
			DiskCents     *int
		}
	}
	if err := json.Unmarshal(data, &required); err != nil {
		return err
	}
	if required.Starts == nil || required.Restarts == nil || required.PricingRevision == nil || required.PriceVersion == nil ||
		required.Target.EndsAllowance == nil || required.Target.IsNoop == nil || required.Target.DiskCents == nil {
		return newError(CodeUnavailable, "incomplete resize preview")
	}
	type plain ResizePreview
	return json.Unmarshal(data, (*plain)(p))
}

// ResizeConfirmation - Echo the resolved target, revision, version and full monthly cents. Reuse the request ID only for the identical operation. Never infer consent.
type ResizeConfirmation struct {
	MachineSize          MachineSize `json:"machineSize"`
	ExpectedRevision     int         `json:"expectedRevision"`
	PriceVersion         int         `json:"priceVersion"`
	ExpectedMonthlyCents int         `json:"expectedMonthlyCents"`
	RequestID            string      `json:"requestId"`
	ConfirmRestart       bool        `json:"confirmRestart"`
	AcknowledgeAllowance bool        `json:"acknowledgeAllowance"`
}

// ResizeResult - Resize receipt. A pending change has yet to commit.
type ResizeResult struct {
	RequestID   string      `json:"requestId"`
	MachineSize MachineSize `json:"machineSize"`
	Status      string      `json:"status"`
}

// NewMachineSize converts RAM from GiB to MiB. New machines include 20 GB of disk.
func NewMachineSize(vcpus, memGiB, diskGB int) MachineSize {
	return MachineSize{VCPUs: vcpus, MemMiB: memGiB * 1024, DiskGB: diskGB}
}

// PresetSize expands a compute preset for an explicit disk.
func PresetSize(tier string, diskGB int) (MachineSize, error) {
	switch tier {
	case "xs":
		return NewMachineSize(1, 2, diskGB), nil
	case "s":
		return NewMachineSize(2, 4, diskGB), nil
	case "m":
		return NewMachineSize(4, 8, diskGB), nil
	case "l":
		return NewMachineSize(6, 16, diskGB), nil
	case "xl":
		return NewMachineSize(12, 32, diskGB), nil
	default:
		return MachineSize{}, newError(CodeInvalidRequest, "unknown machine preset")
	}
}

// PreviewResize reads the resolved target and the rate for this box without changing it.
func (s *SandboxesService) PreviewResize(ctx context.Context, id string, target ResizeTarget) (*ResizePreview, error) {
	var preview ResizePreview
	if err := s.client.api(ctx, "POST", "/sandbox/"+url.PathEscape(id)+"/resize/preview", target, &preview, false, nil); err != nil {
		return nil, err
	}
	if preview.SandboxID != id || preview.Current.USDPerHour == "" || preview.Target.USDPerHour == "" || preview.Target.MachineSize.DiskGB <= 0 || preview.Target.MonthlyCents <= 0 {
		return nil, newError(CodeUnavailable, "invalid resize preview")
	}
	return &preview, nil
}

// NewResizeRequestID returns a fresh UUID. Save it with the complete confirmation before submitting.
func NewResizeRequestID() string { return newID() }

// Resize submits the confirmation once. A pending receipt is not a committed price.
func (s *SandboxesService) Resize(ctx context.Context, id string, confirmation ResizeConfirmation) (*ResizeResult, error) {
	s.client.forget(id)
	var result ResizeResult
	if err := s.client.api(ctx, "POST", "/sandbox/"+url.PathEscape(id)+"/resize", confirmation, &result, false, nil); err != nil {
		return nil, err
	}
	if result.RequestID == "" || result.RequestID != confirmation.RequestID || result.Status == "" {
		return nil, newError(CodeUnavailable, "invalid resize receipt")
	}
	return &result, nil
}
