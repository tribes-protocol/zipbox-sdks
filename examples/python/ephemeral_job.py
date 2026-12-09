"""Run one job in a box the server deletes by itself.

The deadline holds even if this process crashes or is killed before it cleans up, and
nothing is billed after it. Run: ZIPBOX_API_KEY=zb_… python ephemeral_job.py
"""

from zipbox import Zipbox

zb = Zipbox()  # ZIPBOX_API_KEY
# Reuse names, never mint one per job: an account holds 250 machine names and a deleted
# box keeps its name. https://zipbox.ai/docs/machine-limit
box = zb.sandboxes.create(
    name="ephemeral-job",
    ttl_seconds=3600,  # the server deletes it, for good, within a minute of this
)
print(f"{box.id} is deleted at {box.info.delete_at if box.info else 'its deadline'}")

result = box.exec("uname -a && nproc && df -h /root/workspace")
print(result.stdout, f"exit {result.exit_code}")

# The job is done: bring the deadline forward. No cleanup call is needed after this; the
# box is gone two minutes from now whether or not this process is still running.
deadline = box.set_deadline(ttl_seconds=120)
print(f"now deleted at {deadline.delete_at}")
