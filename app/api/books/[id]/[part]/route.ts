import { get } from '@vercel/blob';
import { currentUserId, isBookId, isPart, partPath, unauthorized } from '@/lib/blob-store';

// Strumieniujemy część książki z prywatnego Blob — przeglądarka nie dostaje żadnego tokenu do magazynu.
export async function GET(_req: Request, ctx: RouteContext<'/api/books/[id]/[part]'>) {
  const userId = await currentUserId();
  if (!userId) return unauthorized();
  const { id, part } = await ctx.params;
  if (!isBookId(id) || !isPart(part)) return Response.json({ error: 'Nieprawidłowa ścieżka.' }, { status: 400 });

  // Oryginał się nie zmienia (id to skrót zawartości), ale wyniki AI tak — dla nich bez cache.
  const res = await get(partPath(userId, id, part), { access: 'private', useCache: part !== 'results.json' });
  if (res?.statusCode !== 200) return Response.json({ error: 'Nie ma takiej książki.' }, { status: 404 });

  return new Response(res.stream, {
    headers: {
      'content-type': res.blob.contentType || 'application/octet-stream',
      'cache-control': part === 'results.json' ? 'no-store' : 'private, max-age=31536000, immutable',
    },
  });
}
