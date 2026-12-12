import { parseArgs } from 'node:util'
import { prisma } from '@/lib/db'
import { seedTeamOnboardingProject } from '@/lib/team-onboarding-project'
import { tutorialMediaAvailable } from '@/lib/onboarding-tutorial-media'

async function main() {
  const { values } = parseArgs({ options: {
    'dry-run': { type: 'boolean' },
    apply: { type: 'boolean' },
  } })
  if (values.apply && values['dry-run']) throw new Error('Choose either --dry-run or --apply.')
  const teams = await prisma.team.findMany({
    where: { projects: { none: { isSystemSample: true } } },
    select: {
      id: true, name: true, createdById: true, _count: { select: { projects: true } },
      members: {
        where: { role: 'OWNER', status: 'ACTIVE' },
        select: { userId: true },
        orderBy: { createdAt: 'asc' },
        take: 1,
      },
    },
    orderBy: { id: 'asc' },
  })
  console.log(`${teams.length} teams without an onboarding project.`)
  if (!values.apply) {
    for (const team of teams) console.log(JSON.stringify({ id: team.id, name: team.name, creatorUserId: team.members[0]?.userId ?? team.createdById, projects: team._count.projects }))
    return
  }
  if (teams.length && !await tutorialMediaAvailable()) throw new Error('Publish the tutorial media before applying the backfill.')
  const failures: string[] = []
  let seeded = 0
  for (const team of teams) {
    try {
      const project = await prisma.$transaction(tx => seedTeamOnboardingProject(tx, {
        teamId: team.id,
        creatorUserId: team.members[0]?.userId ?? team.createdById,
      }))
      if (project) seeded++
      else failures.push(team.id)
    } catch {
      failures.push(team.id)
    }
  }
  console.log(`Onboarding project available for ${seeded} teams in this run.`)
  if (failures.length) throw new Error(`Backfill did not finish for teams: ${failures.join(', ')}.`)
}

void main()
  .catch(error => { console.error(error instanceof Error ? error.message : String(error)); process.exitCode = 1 })
  .finally(() => prisma.$disconnect())
