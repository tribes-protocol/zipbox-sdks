// Creates or reuses a billable box. Run interactively with ZIPBOX_API_KEY set.
import { randomUUID } from 'node:crypto'
import { createInterface } from 'node:readline/promises'
import { machineSize, Zipbox } from '@zipbox/sdk'

const box = await new Zipbox().sandboxes.getOrCreate('resize-demo', {
  machineSize: machineSize({ vcpus: 3, memGiB: 4, diskGiB: 80 })
})
const p = await box.previewResize({ tier: 'm' }) // Keeps the disk.
process.stdout.write(JSON.stringify(p, null, 2) + '\n')
async function confirmResize() {
  if (p.target.isNoop || !process.stdin.isTTY) return
  const prompt = createInterface({ input: process.stdin, output: process.stdout })
  try {
    const question = p.starts
      ? 'Resize and start this box at this rate? It is not running now and bills once it starts. [yes/no] '
      : 'Resize and restart at this rate? Files stay, running programs stop. [yes/no] '
    if ((await prompt.question(question)) !== 'yes') return
    if (
      p.target.endsAllowance &&
      (await prompt.question('Permanently give up free disk on this box? [yes/no] ')) !== 'yes'
    )
      return
    // Save this exact confirmation before sending if you need to retry.
    const confirmation = {
      machineSize: p.target.machineSize,
      expectedRevision: p.pricingRevision,
      priceVersion: p.priceVersion,
      expectedMonthlyCents: p.target.monthlyCents,
      requestId: randomUUID(),
      confirmRestart: p.restarts,
      acknowledgeAllowance: p.target.endsAllowance
    }
    process.stdout.write(JSON.stringify(await box.resize(confirmation)) + '\n')
  } finally {
    prompt.close()
  }
}

await confirmResize()
