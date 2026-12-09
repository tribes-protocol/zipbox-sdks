// Run one job in a box the server deletes by itself: the deadline holds even if this
// process crashes or is killed before it cleans up, and nothing is billed after it.
// Run: ZIPBOX_API_KEY=zb_… npx tsx ephemeral-job.ts
import { Zipbox } from '@zipbox/sdk'

const zb = new Zipbox()
// Reuse names, never mint one per job: an account holds 250 machine names and a deleted
// box keeps its name. https://zipbox.ai/docs/machine-limit
const box = await zb.sandboxes.create({
  name: 'ephemeral-job',
  ttlSeconds: 3600 // the server deletes it, for good, within a minute of this
})
console.log(`${box.id} is deleted at ${box.info?.deleteAt ?? 'its deadline'}`)

const { stdout, exitCode } = await box.exec('uname -a && nproc && df -h /root/workspace')
console.log(stdout, `exit ${exitCode ?? 'unknown'}`)

// The job is done: bring the deadline forward. No cleanup call is needed after this; the
// box is gone two minutes from now whether or not this process is still running.
const { deleteAt } = await box.setDeadline({ ttlSeconds: 120 })
console.log(`now deleted at ${deleteAt ?? '?'}`)
