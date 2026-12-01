import { currentUserId, deleteCloudBook, isBookId, saveMeta, unauthorized } from '@/lib/blob-store';
import type { CloudMeta } from '@/lib/cloud';

export async function PUT(req: Request, ctx: RouteContext<'/api/books/[id]'>) {
  const userId = await currentUserId();
  if (!userId) return unauthorized();
  const { id } = await ctx.params;
  const body = await req.json().catch(() => null);
  if (!isBookId(id) || body?.id !== id || typeof body.title !== 'string') {
    return Response.json({ error: 'Nieprawidłowe dane książki.' }, { status: 400 });
  }
  const meta: CloudMeta = {
    id,
    title: body.title.slice(0, 500),
    author: typeof body.author === 'string' ? body.author.slice(0, 500) : null,
    chapterCount: Number(body.chapterCount) || 0,
    fileName: typeof body.fileName === 'string' ? body.fileName.slice(0, 300) : 'ksiazka',
    size: Number(body.size) || 0,
    addedAt: Number(body.addedAt) || Date.now(),
    position: parsePosition(body.position),
    positionAt: Number(body.positionAt) || null,
  };
  await saveMeta(userId, meta);
  return Response.json({ ok: true });
}

function parsePosition(p: unknown): CloudMeta['position'] {
  if (!p || typeof p !== 'object') return null;
  const { chapterId, chapterTitle, block } = p as Record<string, unknown>;
  if (typeof chapterId !== 'string' || typeof chapterTitle !== 'string' || typeof block !== 'number') return null;
  return { chapterId: chapterId.slice(0, 500), chapterTitle: chapterTitle.slice(0, 500), block: Math.max(0, Math.floor(block)) };
}

export async function DELETE(_req: Request, ctx: RouteContext<'/api/books/[id]'>) {
  const userId = await currentUserId();
  if (!userId) return unauthorized();
  const { id } = await ctx.params;
  if (!isBookId(id)) return Response.json({ error: 'Nieprawidłowy identyfikator.' }, { status: 400 });
  await deleteCloudBook(userId, id);
  return Response.json({ ok: true });
}
