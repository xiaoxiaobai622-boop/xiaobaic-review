import type { Prisma } from '@prisma/client'
import { getTeamQuota } from './platform-access'

export class SeatLimitError extends Error {
  readonly code = 'SEAT_LIMIT_REACHED'

  constructor() {
    super('Team seat limit reached')
    this.name = 'SeatLimitError'
  }
}

export async function lockTeamSeats(tx: Prisma.TransactionClient, teamId: string) {
  // Serialises every activation for this team. The count below is then stable
  // until the transaction commits, so two concurrent accepts cannot both pass.
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${teamId}))`
}

export async function assertSeatAvailable(tx: Prisma.TransactionClient, teamId: string) {
  const { maxMembers } = await getTeamQuota(teamId, tx)
  if (maxMembers <= 0) return

  const active = await tx.teamMember.count({ where: { teamId, status: 'ACTIVE' } })
  if (active >= maxMembers) throw new SeatLimitError()
}
