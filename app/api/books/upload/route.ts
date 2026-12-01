import { handleUpload, type HandleUploadBody } from '@vercel/blob/client';
import { currentUserId, isBookId, isPart } from '@/lib/blob-store';

// Wydaje przeglądarce krótkotrwały token do wysłania części książki bezpośrednio do Blob (omija limit 4,5 MB funkcji).
// Token dostaje tylko zalogowany użytkownik i tylko na ścieżkę we własnym katalogu users/<userId>/books/.
export async function POST(req: Request) {
  const body = (await req.json()) as HandleUploadBody;
  try {
    const result = await handleUpload({
      request: req,
      body,
      onBeforeGenerateToken: async (pathname) => {
        const userId = await currentUserId();
        if (!userId) throw new Error('Zaloguj się, aby korzystać z chmury.');
        const [users, owner, books, id, part, ...rest] = pathname.split('/');
        if (users !== 'users' || owner !== userId || books !== 'books' || !isBookId(id) || !isPart(part) || rest.length) {
          throw new Error('Nieprawidłowa ścieżka.');
        }
        return {
          allowedContentTypes:
            part === 'file'
              ? ['application/epub+zip', 'application/octet-stream']
              : ['application/json'],
          maximumSizeInBytes: 300 * 1024 * 1024,
          addRandomSuffix: false,
          allowOverwrite: true,
        };
      },
    });
    return Response.json(result);
  } catch (e) {
    console.error('[books/upload]', e);
    return Response.json({ error: e instanceof Error ? e.message : 'Błąd uploadu.' }, { status: 400 });
  }
}
