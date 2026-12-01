// Serwerowa część chmurowej biblioteki w prywatnym Vercel Blob. Każde konto ma własny katalog users/<userId>/books/<sha256>/:
//   file          — oryginalny EPUB (dla książek wczytanych z pliku),
//   book.json     — przetworzona treść (dla książek zmigrowanych z lokalnej biblioteki, bez oryginału),
//   results.json  — wyniki AI (streszczenia, tłumaczenia) per rozdział,
//   meta.json     — tytuł, autor, pozycja czytania.
import { auth } from '@clerk/nextjs/server';
import { del, get, list, put } from '@vercel/blob';
import type { CloudBook, CloudMeta } from './cloud';

const USER = /^user_[A-Za-z0-9]+$/;
export const isUserId = (id: unknown): id is string => typeof id === 'string' && USER.test(id);

/** Id zalogowanego użytkownika albo null — trasy API odpowiadają wtedy 401. */
export async function currentUserId(): Promise<string | null> {
  const { userId } = await auth();
  return isUserId(userId) ? userId : null;
}

export const unauthorized = () => Response.json({ error: 'Zaloguj się, aby korzystać z chmury.' }, { status: 401 });

const ID = /^[0-9a-f]{64}$/;
export const PARTS = ['file', 'book.json', 'results.json'] as const;
export type Part = (typeof PARTS)[number];

export const isBookId = (id: unknown): id is string => typeof id === 'string' && ID.test(id);
export const isPart = (part: unknown): part is Part => PARTS.includes(part as Part);
export const userPrefix = (userId: string) => `users/${userId}/books/`;
export const partPath = (userId: string, id: string, part: Part | 'meta.json') => `${userPrefix(userId)}${id}/${part}`;

export async function listCloudBooks(userId: string): Promise<CloudBook[]> {
  const present = new Map<string, Set<string>>();
  let cursor: string | undefined;
  do {
    const page = await list({ prefix: userPrefix(userId), cursor });
    for (const b of page.blobs) {
      const [id, name] = b.pathname.slice(userPrefix(userId).length).split('/');
      if (!present.has(id)) present.set(id, new Set());
      present.get(id)!.add(name);
    }
    cursor = page.hasMore ? page.cursor : undefined;
  } while (cursor);

  const books = await Promise.all(
    [...present]
      // Metadane bez treści to przerwany upload — pomijamy je.
      .filter(([, parts]) => parts.has('meta.json') && (parts.has('file') || parts.has('book.json')))
      .map(async ([id, parts]) => {
        const meta = await readMeta(userId, id);
        return meta && { ...meta, hasFile: parts.has('file'), hasResults: parts.has('results.json') };
      }),
  );
  return books.filter((b): b is CloudBook => b !== null).sort((a, b) => b.addedAt - a.addedAt);
}

async function readMeta(userId: string, id: string): Promise<CloudMeta | null> {
  const res = await get(partPath(userId, id, 'meta.json'), { access: 'private', useCache: false });
  if (res?.statusCode !== 200) return null;
  try {
    return { position: null, positionAt: null, ...JSON.parse(await new Response(res.stream).text()) } as CloudMeta;
  } catch {
    return null;
  }
}

export async function saveMeta(userId: string, meta: CloudMeta): Promise<void> {
  await put(partPath(userId, meta.id, 'meta.json'), JSON.stringify(meta), {
    access: 'private',
    contentType: 'application/json',
    allowOverwrite: true,
    addRandomSuffix: false,
  });
}

export async function deleteCloudBook(userId: string, id: string): Promise<void> {
  await del([...PARTS, 'meta.json' as const].map((p) => partPath(userId, id, p)));
}
