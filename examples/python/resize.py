"""Create or reuse a billable box. Run interactively with ZIPBOX_API_KEY set."""

import sys
from uuid import uuid4

from zipbox import ResizeConfirmation, Zipbox, machine_size

box = Zipbox().sandboxes.get_or_create("resize-demo", machine_size=machine_size(3, 4, 80))
p = box.preview_resize(tier="m")  # Keeps the disk.
print(p)
if p.target.is_noop or not sys.stdin.isatty():
    sys.exit()
question = (
    "Resize and start this box at this rate? It is not running now and bills once it starts."
    if p.starts
    else "Resize and restart at this rate? Files stay, running programs stop."
)
if input(f"{question} [yes/no] ") != "yes":
    sys.exit()
if (
    p.target.ends_allowance
    and input("Permanently give up free disk on this box? [yes/no] ") != "yes"
):
    sys.exit()

# Save this exact confirmation before sending if you need to retry.
confirmation = ResizeConfirmation(
    machine_size=p.target.machine_size,
    expected_revision=p.pricing_revision,
    price_version=p.price_version,
    expected_monthly_cents=p.target.monthly_cents,
    request_id=str(uuid4()),
    confirm_restart=p.restarts,
    acknowledge_allowance=p.target.ends_allowance,
)
print(box.resize(confirmation))
