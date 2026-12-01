import { connection } from 'next/server';
import { currentUserId, listCloudBooks, unauthorized } from '@/lib/blob-store';

export async function GET() {
  // Lista zmienia się przy każdym uploadzie — nie może zostać wyrenderowana przy buildzie.
  await connection();
  const userId = await currentUserId();
  if (!userId) return unauthorized();
  try {
    return Response.json({ books: await listCloudBooks(userId) });
  } catch (e) {
    console.error('[books]', e);
    return Response.json({ error: 'Nie udało się pobrać listy książek z chmury.' }, { status: 502 });
  }
}
