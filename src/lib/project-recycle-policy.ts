import type { Prisma } from '@prisma/client'

export const PROJECT_RECYCLE_ITEM = 'PROJECT'

export const LIVE_PROJECT = {
  NOT: {
    isSystemSample: true,
    recycleBinItems: { some: { itemType: PROJECT_RECYCLE_ITEM } },
  },
} satisfies Prisma.ProjectWhereInput
