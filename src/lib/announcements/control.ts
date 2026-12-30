import { prisma } from '@/lib/db'

export interface PublicAnnouncementControl {
  bannerModalPaused: boolean
  modalMaxPerDay: number
  modalCooldownMinutes: number
  modalMaxShowsPerUser: number
  toastMaxPriority: number
}

export async function getAnnouncementControl() {
  const where = { id: 'global' }
  const current = await prisma.announcementControl.findUnique({ where })
  if (current) return current

  // The inbox and release feed may initialize the same row concurrently.
  // Leave the winning configuration and its audit timestamp untouched.
  const [created] = await prisma.announcementControl.createManyAndReturn({
    data: [where],
    skipDuplicates: true,
  })
  return created ?? prisma.announcementControl.findUniqueOrThrow({ where })
}

export function toPublicControl(control: {
  bannerModalPaused: boolean
  modalMaxPerDay: number
  modalCooldownMinutes: number
  modalMaxShowsPerUser: number
  toastMaxPriority: number
}): PublicAnnouncementControl {
  return {
    bannerModalPaused: control.bannerModalPaused,
    modalMaxPerDay: control.modalMaxPerDay,
    modalCooldownMinutes: control.modalCooldownMinutes,
    modalMaxShowsPerUser: control.modalMaxShowsPerUser,
    toastMaxPriority: control.toastMaxPriority,
  }
}
