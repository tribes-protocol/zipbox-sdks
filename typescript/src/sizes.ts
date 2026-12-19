import type { MachinePreset, MachineSize } from './types.js'

export interface MachineSizeSpec {
  vcpus: number
  memGiB: number
  diskGiB?: number
}

export const INCLUDED_DISK_GIB = 20
const MIB_PER_GIB = 1024

export const MACHINE_PRESETS: Readonly<
  Record<MachinePreset, Readonly<Omit<MachineSizeSpec, 'diskGiB'>>>
> = {
  xs: { vcpus: 1, memGiB: 2 },
  s: { vcpus: 2, memGiB: 4 },
  m: { vcpus: 4, memGiB: 8 },
  l: { vcpus: 6, memGiB: 16 },
  xl: { vcpus: 12, memGiB: 32 }
}

/** Build a custom size in wire units. The default disk is for creates. */
export function machineSize(spec: MachineSizeSpec): MachineSize {
  return {
    vcpus: spec.vcpus,
    memMib: spec.memGiB * MIB_PER_GIB,
    diskGb: spec.diskGiB ?? INCLUDED_DISK_GIB
  }
}

/** Expand a preset for a new disk. Pass a tier directly to preview to keep an existing disk. */
export function presetSize(
  preset: MachinePreset,
  diskGiB: number = INCLUDED_DISK_GIB
): MachineSize {
  return machineSize({ ...MACHINE_PRESETS[preset], diskGiB })
}
