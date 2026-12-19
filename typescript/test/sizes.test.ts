import { readFileSync } from 'node:fs'
import { expect, it } from 'vitest'
import { isMachineQuote, isRecord, isResizePreview } from '../src/guards.js'
import { machineSize, presetSize } from '../src/index.js'

const vectors: unknown = JSON.parse(
  readFileSync(new URL('../../conformance/vectors/machine_quote.json', import.meta.url), 'utf8')
)
if (!isRecord(vectors) || !Array.isArray(vectors.cases) || !vectors.cases.length)
  throw new Error('Missing quote vectors')
const cases: unknown[] = vectors.cases
for (const row of cases) {
  if (!isRecord(row) || typeof row.name !== 'string') throw new Error('Invalid quote case')
  it(row.name, () => {
    const { input, context, expected: q } = row
    if (!isRecord(input) || !isRecord(context) || !isMachineQuote(q))
      throw new Error('Invalid quote')
    const { vcpus, memMib, diskGb } = q.machineSize
    const current = isRecord(context.current) ? context.current : null
    const preset = input.preset
    if (preset === 'xs' || preset === 's' || preset === 'm' || preset === 'l' || preset === 'xl') {
      const disk = input.diskGb ?? current?.diskGb
      expect(presetSize(preset, typeof disk === 'number' ? disk : undefined)).toEqual(q.machineSize)
    } else {
      expect(input).toMatchObject({ vcpus, memMib, diskGb })
      expect(machineSize({ vcpus, memGiB: memMib / 1024, diskGiB: diskGb })).toEqual(q.machineSize)
    }
    const same = vcpus === current?.vcpus && memMib === current.memMib && diskGb === current.diskGb
    const allowance = current?.pricingTerms === 'allowance'
    expect(q.isNoop).toBe(same)
    expect(q.endsAllowance).toBe(allowance && !same)
    expect(q.includedVcpus).toBe(memMib / 2048)
    expect(q.extraVcpus).toBe(Math.max(0, vcpus - q.includedVcpus))
    expect(q.ramCents).toBe((memMib / 1024) * 250)
    expect(q.extraCpuCents).toBe(q.extraVcpus * 250)
    expect(q.diskCents).toBe(same && allowance ? 0 : (diskGb - 20) * 5)
    expect(q.monthlyCents).toBe(
      q.ramCents + q.extraCpuCents + q.diskCents + q.storedRateAdjustmentCents
    )
    expect(q.hoursPerDay).toBe(input.hoursPerDay ?? 24)
    const cents = BigInt(q.monthlyCents)
    expect(BigInt(q.estimatedMonthlyCents)).toBe((cents * BigInt(q.hoursPerDay) + 12n) / 24n)
    if (same) expect(q.usdPerHour).toBe(current.usdPerHour)
    expect(BigInt(q.usdPerHour.replace('.', ''))).toBe((cents * 10000n + 365n) / 730n)
  })
}

it('rejects a preview without the server start or allowance decision', () => {
  const data: unknown = JSON.parse(
    readFileSync(
      new URL('../../conformance/fixtures/sandboxes_resize_preview.json', import.meta.url),
      'utf8'
    )
  )
  if (!isRecord(data) || !isRecord(data.expect) || !isResizePreview(data.expect.result)) {
    throw new Error('Invalid preview fixture')
  }
  const preview = data.expect.result
  expect(isResizePreview({ ...preview, starts: undefined })).toBe(false)
  expect(
    isResizePreview({ ...preview, target: { ...preview.target, endsAllowance: undefined } })
  ).toBe(false)
})
