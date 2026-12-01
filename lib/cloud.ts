// Kliencka część chmurowej biblioteki (Vercel Blob) — ta sama biblioteka, wyniki AI i pozycja czytania na każdym urządzeniu.
import { upload } from '@vercel/blob/client';
import type { Book } from './book';
import type { ChapterResults, ReadingPosition } from './library';

/** Zapisywane w meta.json. */
export type CloudMeta = {
  id: string;
  title: string;
  author: string | null;
  chapterCount: number;
  fileName: string;
  size: number;
  addedAt: number;
  position: ReadingPosition | null;
  /** Kiedy pozycja została zapisana — nowsza wygrywa przy otwieraniu na innym urządzeniu. */
  positionAt: number | null;
};

/** Pozycja listy — serwer dokłada, które części książki są w magazynie. */
export type CloudBook = CloudMeta & { hasFile: boolean; hasResults: boolean };

type Part = 'file' | 'book.json' | 'results.json';
export type ResultsJson = Record<string, ChapterResults>;

async function check(res: Response): Promise<Response> {
  if (!res.ok) {
    const body = await res.json().catch(() => null);
    throw new Error(body?.error ?? `HTTP ${res.status}`);
  }
  return res;
}

export async function fetchCloudBooks(): Promise<CloudBook[]> {
  const res = await check(await fetch('/api/books', { cache: 'no-store' }));
  return (await res.json()).books;
}

/** Wysyła część prosto z przeglądarki do Blob (omija limit 4,5 MB funkcji). */
async function uploadPart(userId: string, id: string, part: Part, body: Blob, contentType: string): Promise<void> {
  await upload(`users/${userId}/books/${id}/${part}`, body, {
    access: 'private',
    handleUploadUrl: '/api/books/upload',
    contentType,
    multipart: body.size > 8 * 1024 * 1024,
  });
}

const json = (value: unknown) => new Blob([JSON.stringify(value)], { type: 'application/json' });

export async function saveCloudMeta(meta: CloudMeta): Promise<void> {
  await check(
    await fetch(`/api/books/${meta.id}`, {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(meta),
      // Pozycję zapisujemy też przy zamykaniu karty — keepalive pozwala żądaniu dokończyć się po jej zamknięciu.
      keepalive: true,
    }),
  );
}

/** Książka wczytana z pliku — do chmury trafia oryginał. Metadane na końcu, żeby lista nie pokazała niepełnej książki. */
export async function uploadCloudFile(userId: string, meta: CloudMeta, file: Blob): Promise<void> {
  await uploadPart(userId, meta.id, 'file', file, file.type || 'application/octet-stream');
  await saveCloudMeta(meta);
}

/** Książka z lokalnej biblioteki bez oryginału (migracja) — do chmury trafia przetworzona treść. */
export async function uploadCloudParsed(userId: string, meta: CloudMeta, book: Book, results: Map<string, ChapterResults>): Promise<void> {
  await uploadPart(userId, meta.id, 'book.json', json(book), 'application/json');
  if (results.size) await saveCloudResults(userId, meta.id, results);
  await saveCloudMeta(meta);
}

export async function saveCloudResults(userId: string, id: string, results: Map<string, ChapterResults>): Promise<void> {
  await uploadPart(userId, id, 'results.json', json(Object.fromEntries(results)), 'application/json');
}

async function download(id: string, part: Part): Promise<Response> {
  return check(await fetch(`/api/books/${id}/${part}`, { cache: part === 'results.json' ? 'no-store' : 'default' }));
}

export async function downloadCloudFile(book: CloudBook): Promise<File> {
  const blob = await (await download(book.id, 'file')).blob();
  return new File([blob], book.fileName, { type: blob.type });
}

export async function downloadCloudParsed(id: string): Promise<Book> {
  return (await download(id, 'book.json')).json();
}

export async function downloadCloudResults(id: string): Promise<ResultsJson> {
  return (await download(id, 'results.json')).json();
}

export async function deleteCloudBook(id: string): Promise<void> {
  await check(await fetch(`/api/books/${id}`, { method: 'DELETE' }));
}
