// Ephemeral job: run one job in a box the server deletes by itself. The deadline
// holds even if this process crashes or is killed before it cleans up, and nothing
// is billed after it.
//
//	export ZIPBOX_API_KEY=zb_…
//	go run .
package main

import (
	"context"
	"fmt"
	"log"

	zipbox "github.com/tribes-protocol/zipbox-go"
)

func main() {
	ctx := context.Background()
	c := zipbox.New("")

	// Reuse names, never mint one per job: an account holds 250 machine names and a
	// deleted box keeps its name. https://zipbox.ai/docs/machine-limit
	box, err := c.Sandboxes.Create(ctx, zipbox.CreateOptions{
		Name:       "ephemeral-job",
		TTLSeconds: 3600, // the server deletes it, for good, within a minute of this
	})
	if err != nil {
		log.Fatal(err)
	}
	if box.Detail != nil && box.Detail.DeleteAt != nil {
		fmt.Println(box.ID, "is deleted at", box.Detail.DeleteAt)
	}

	res, err := box.Exec(ctx, "uname -a && nproc && df -h /root/workspace")
	if err != nil {
		log.Fatal(err)
	}
	fmt.Print(res.Stdout)

	// The job is done: bring the deadline forward. No cleanup call is needed after
	// this; the box is gone two minutes from now whether or not this process is
	// still running.
	deadline, err := box.SetDeadline(ctx, zipbox.DeadlineOptions{TTLSeconds: 120})
	if err != nil {
		log.Fatal(err)
	}
	fmt.Println("now deleted at", deadline.DeleteAt)
}
