import type { Prisma } from '@prisma/client'

// A null commentId by itself is not proof that this is an ordinary asset.
// Comment attachments keep their upload ownership after the FK is set to null.
export const ordinaryVideoAsset = {
  commentId: null, uploadedBySessionId: null, uploadedBy: { not: 'client' },
  uploadCompletedAt: { not: null },
} satisfies Prisma.VideoAssetWhereInput

// Use the same predicate when listing, issuing a grant, downloading and
// consuming an existing grant. Project assets do not require comment access.
export function visibleVideoAssets(
  member: boolean,
  permissions: readonly string[] | undefined,
  videoId: string,
): Prisma.VideoAssetWhereInput {
  if (member) return { OR: [{ commentId: { not: null } }, { uploadedBySessionId: null }] }
  if (!permissions?.includes('comment')) return ordinaryVideoAsset
  return {
    OR: [
      ordinaryVideoAsset,
      {
        comment: {
          videoId,
          project: { hideFeedback: false },
          visibility: 'PUBLIC',
          OR: [{ parentId: null }, { parent: { videoId, visibility: 'PUBLIC' } }],
        },
      },
    ],
  }
}
