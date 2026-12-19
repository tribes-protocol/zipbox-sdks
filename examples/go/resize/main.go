// Create or reuse a billable box. Run interactively with ZIPBOX_API_KEY set.
package main

import (
	"bufio"
	"context"
	"fmt"
	"os"

	zipbox "github.com/tribes-protocol/zipbox-go"
)

func main() {
	ctx := context.Background()
	size := zipbox.NewMachineSize(3, 4, 80)
	box, err := zipbox.New("").Sandboxes.GetOrCreate(ctx, "resize-demo", zipbox.CreateOptions{MachineSize: &size})
	if err != nil {
		panic(err)
	}
	p, err := box.PreviewResize(ctx, zipbox.ResizeTarget{Tier: "m"}) // Keeps the disk.
	if err != nil {
		panic(err)
	}
	fmt.Printf("Current: %+v\nTarget: %+v\n", p.Current, p.Target)
	info, err := os.Stdin.Stat()
	if p.Target.IsNoop || err != nil || info.Mode()&os.ModeCharDevice == 0 {
		return
	}
	input := bufio.NewScanner(os.Stdin)
	approve := func(question string) bool {
		fmt.Print(question, " [yes/no] ")
		return input.Scan() && input.Text() == "yes"
	}
	question := "Resize and restart at this rate? Files stay, running programs stop."
	if p.Starts {
		question = "Resize and start this box at this rate? It is not running now and bills once it starts."
	}
	if !approve(question) {
		return
	}
	if p.Target.EndsAllowance && !approve("Permanently give up free disk on this box?") {
		return
	}

	// Save this exact confirmation before sending if you need to retry.
	confirmation := zipbox.ResizeConfirmation{
		MachineSize:          p.Target.MachineSize,
		ExpectedRevision:     p.PricingRevision,
		PriceVersion:         p.PriceVersion,
		ExpectedMonthlyCents: p.Target.MonthlyCents,
		RequestID:            zipbox.NewResizeRequestID(),
		ConfirmRestart:       p.Restarts,
		AcknowledgeAllowance: p.Target.EndsAllowance,
	}
	result, err := box.Resize(ctx, confirmation)
	if err != nil {
		panic(err)
	}
	fmt.Printf("%+v\n", *result)
}
