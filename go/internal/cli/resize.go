package cli

import (
	"bufio"
	"errors"
	"fmt"
	"io"
	"strings"

	"github.com/spf13/cobra"
	zipbox "github.com/tribes-protocol/zipbox-go"
)

type sizeFlags struct {
	preset string
	vcpus  int
	memGiB int
	disk   int
}

func (f *sizeFlags) bind(cmd *cobra.Command) {
	cmd.Flags().StringVar(&f.preset, "size", "", "compute preset: xs, s, m, l or staff xl")
	cmd.Flags().IntVar(&f.vcpus, "vcpus", 0, "vCPUs (1 to 6)")
	cmd.Flags().IntVar(&f.memGiB, "mem", 0, "RAM in GiB (2 to 16 in steps of 2)")
	cmd.Flags().IntVar(&f.disk, "disk", 0, "total disk in GB (20 to 300 in steps of 20, or keep a larger disk)")
	cmd.MarkFlagsRequiredTogether("vcpus", "mem", "disk")
	cmd.MarkFlagsMutuallyExclusive("size", "vcpus")
}

func (f sizeFlags) resolve(cmd *cobra.Command, resize bool) (zipbox.ResizeTarget, error) {
	if cmd.Flags().Changed("size") {
		if _, err := zipbox.PresetSize(f.preset, 20); err != nil {
			return zipbox.ResizeTarget{}, err
		}
		return zipbox.ResizeTarget{Tier: f.preset}, nil
	}
	if !cmd.Flags().Changed("vcpus") {
		if resize {
			return zipbox.ResizeTarget{}, errors.New("give --size or --vcpus, --mem and --disk")
		}
		return zipbox.ResizeTarget{}, nil
	}
	if f.vcpus < 1 || f.vcpus > 6 || f.memGiB < 2 || f.memGiB > 16 || f.memGiB%2 != 0 || f.disk < 20 || f.disk%20 != 0 || (!resize && f.disk > 300) {
		return zipbox.ResizeTarget{}, errors.New("use 1–6 vCPUs, 2–16 GiB RAM in steps of 2 and 20 GB disk steps up to 300 GB (larger disks can only be kept)")
	}
	size := zipbox.NewMachineSize(f.vcpus, f.memGiB, f.disk)
	return zipbox.ResizeTarget{MachineSize: &size}, nil
}

func specLine(size zipbox.MachineSize) string {
	return fmt.Sprintf("%d vCPU · %d GiB RAM · %d GiB disk", size.VCPUs, size.MemMiB/1024, size.DiskGB)
}

func usd(cents int) string { return fmt.Sprintf("$%d.%02d", cents/100, cents%100) }

func printResize(w io.Writer, p *zipbox.ResizePreview) {
	fmt.Fprintf(w, "Box %s · revision %d · price version %d\n", p.SandboxID, p.PricingRevision, p.PriceVersion)
	fmt.Fprintf(w, "Current: %s · $%s/hour · %s/month\n", specLine(p.Current.MachineSize), p.Current.USDPerHour, usd(p.Current.MonthlyCents))
	q := p.Target
	fmt.Fprintf(w, "Target:  %s · $%s/hour · %s/month (%d cents)\n", specLine(q.MachineSize), q.USDPerHour, usd(q.MonthlyCents), q.MonthlyCents)
	fmt.Fprintf(w, "At 730 running hours: RAM %s includes %d vCPU, extra CPU %s, disk %s. Paused time is free.\n", usd(q.RamCents), q.IncludedVCPUs, usd(q.ExtraCPUCents), usd(q.DiskCents))
	if q.IsNoop {
		fmt.Fprintln(w, "Already this size. Your rate and terms stay unchanged.")
		return
	}
	if q.EndsAllowance {
		fmt.Fprintln(w, "Grandfathered disk: this change permanently ends free disk above 20 GB for this box, even if you later change back.")
	}
	if p.Restarts {
		fmt.Fprintln(w, "Save your work. Resizing restarts the box from disk. Running programs stop and files survive.")
	} else if p.Starts {
		fmt.Fprintln(w, "The box is not running. Resizing starts it from disk and billing begins at the target rate. Files survive.")
	}
}

func (a *app) resizeCommand() *cobra.Command {
	var size sizeFlags
	var previewOnly, yes bool
	var confirm zipbox.ResizeConfirmation
	cmd := &cobra.Command{
		Use: "resize <box>", Short: "Preview a size change and confirm the server price",
		Args: cobra.ExactArgs(1),
		RunE: func(cmd *cobra.Command, args []string) error {
			target, err := size.resolve(cmd, true)
			if err != nil {
				return err
			}
			_, box, err := a.boxFor(cmd.Context(), args[0])
			if err != nil {
				return err
			}
			p, err := box.PreviewResize(cmd.Context(), target)
			if err != nil {
				return err
			}
			if previewOnly || p.Target.IsNoop {
				return a.emit(p, func() { printResize(a.out, p) })
			}
			printResize(a.err, p)
			if yes {
				if confirm.RequestID == "" || p.PricingRevision != confirm.ExpectedRevision || p.PriceVersion != confirm.PriceVersion || p.Target.MonthlyCents != confirm.ExpectedMonthlyCents {
					return errors.New("supply --request-id and the exact --expected-revision, --price-version and --expected-monthly-cents from --preview")
				}
				if p.Restarts && !confirm.ConfirmRestart {
					return errors.New("restart requires --confirm-restart")
				}
				if !p.Restarts && confirm.ConfirmRestart {
					return errors.New("this resize starts a stopped box, omit --confirm-restart")
				}
				if p.Target.EndsAllowance && !confirm.AcknowledgeAllowance {
					return errors.New("free disk ends permanently, supply --acknowledge-allowance separately")
				}
			} else {
				if !a.stdinIsTerminal() {
					return errors.New("use --preview, then --yes with the exact confirmation fields")
				}
				reader := bufio.NewReader(a.in)
				ask := func(question string) bool {
					fmt.Fprint(a.err, question+" [y/N] ")
					answer, err := reader.ReadString('\n')
					return err == nil && (strings.EqualFold(strings.TrimSpace(answer), "y") || strings.EqualFold(strings.TrimSpace(answer), "yes"))
				}
				question := "Resize and restart at the displayed price?"
				if p.Starts {
					question = "Resize and start this box at this rate? It is not running now and bills once it starts."
				}
				if !ask(question) {
					return errors.New("resize cancelled")
				}
				if p.Target.EndsAllowance && !ask("Permanently give up grandfathered free disk?") {
					return errors.New("resize cancelled")
				}
				confirm.ExpectedRevision, confirm.PriceVersion, confirm.ExpectedMonthlyCents = p.PricingRevision, p.PriceVersion, p.Target.MonthlyCents
				confirm.ConfirmRestart, confirm.AcknowledgeAllowance = p.Restarts, p.Target.EndsAllowance
				if confirm.RequestID == "" {
					confirm.RequestID = zipbox.NewResizeRequestID()
				}
			}
			confirm.MachineSize = p.Target.MachineSize
			fmt.Fprintf(a.err, "Resize request %s\n", confirm.RequestID)
			result, err := box.Resize(cmd.Context(), confirm)
			if err != nil {
				var conflict *zipbox.Error
				if errors.As(err, &conflict) && conflict.Preview != nil {
					fmt.Fprintln(a.err, "Price or size changed. Review again.")
					printResize(a.err, conflict.Preview)
				}
				return err
			}
			return a.emit(result, func() {
				fmt.Fprintf(a.out, "Resize %s: %s · %s\n", result.RequestID, result.Status, specLine(result.MachineSize))
			})
		}}
	size.bind(cmd)
	f := cmd.Flags()
	f.BoolVar(&previewOnly, "preview", false, "show the server preview and stop")
	f.BoolVarP(&yes, "yes", "y", false, "submit the explicitly confirmed preview without prompting")
	cmd.MarkFlagsMutuallyExclusive("preview", "yes")
	f.StringVar(&confirm.RequestID, "request-id", "", "stable UUID for this exact operation (required with --yes)")
	f.IntVar(&confirm.ExpectedRevision, "expected-revision", -1, "pricing revision shown by --preview")
	f.IntVar(&confirm.PriceVersion, "price-version", -1, "version shown by --preview")
	f.IntVar(&confirm.ExpectedMonthlyCents, "expected-monthly-cents", -1, "full monthly cents shown by --preview")
	f.BoolVar(&confirm.ConfirmRestart, "confirm-restart", false, "accept stopping running programs")
	f.BoolVar(&confirm.AcknowledgeAllowance, "acknowledge-allowance", false, "permanently give up this box's grandfathered free disk")
	return cmd
}
