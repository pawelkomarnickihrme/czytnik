// Lokalna biblioteka w IndexedDB: wczytane książki, wyniki AI i miejsce, w którym czytelnik skończył.
import type { Book } from './book';
import type { Cover } from './epub';
import type { LanguageCode, ModelId, Task } from './models';

export type AiResult = { task: Task; lang: LanguageCode; model: ModelId; text: string };
/** Rozdział może mieć jednocześnie streszczenie i tłumaczenie. */
export type ChapterResults = Partial<Record<Task, AiResult>>;

export type ReadingPosition = {
  chapterId: string;
  chapterTitle: string;
  /** Indeks pierwszego widocznego bloku oryginału — niezależny od szerokości okna, w przeciwieństwie do scrollTop. */
  block: number;
};

export type BookMeta = {
  id: string;
  title: string;
  author: string | null;
  chapterCount: number;
  addedAt: number;
  openedAt: number;
  position: ReadingPosition | null;
  /** Pomniejszona okładka; null — książka jej nie ma, brak pola — jeszcze nie sprawdzaliśmy (zapis sprzed okładek). */
  cover?: Cover | null;
};

export type StoredBook = { meta: BookMeta; book: Book; results: Map<string, ChapterResults> };

type ResultRecord = AiResult & { bookId: string; chapterId: string; createdAt: number };

// Metadane trzymamy osobno od treści, żeby lista biblioteki nie wczytywała całych książek.
const BOOKS = 'books';
const CONTENTS = 'contents';
const RESULTS = 'results';
type StoreName = typeof BOOKS | typeof CONTENTS | typeof RESULTS;
/** Wersja 1 trzymała jeden wynik (streszczenie) na rozdział — w v2 jej rekordy przenosimy do RESULTS. */
const LEGACY_SUMMARIES = 'summaries';

let dbPromise: Promise<IDBDatabase> | null = null;

function openDb(): Promise<IDBDatabase> {
  dbPromise ??= new Promise<IDBDatabase>((resolve, reject) => {
    const req = indexedDB.open('czytnik', 2);
    req.onupgradeneeded = (e) => {
      const db = req.result;
      if (e.oldVersion < 1) {
        db.createObjectStore(BOOKS, { keyPath: 'id' });
        db.createObjectStore(CONTENTS, { keyPath: 'id' });
      }
      const results = db.createObjectStore(RESULTS, { keyPath: ['bookId', 'chapterId', 'task'] });
      results.createIndex('bookId', 'bookId');
      if (db.objectStoreNames.contains(LEGACY_SUMMARIES)) {
        const legacy = req.transaction!.objectStore(LEGACY_SUMMARIES);
        legacy.getAll().onsuccess = (ev) => {
          for (const record of (ev.target as IDBRequest<Omit<ResultRecord, 'task'>[]>).result) {
            results.put({ ...record, task: 'summary' });
          }
          db.deleteObjectStore(LEGACY_SUMMARIES);
        };
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  }).catch((e) => {
    dbPromise = null;
    throw e;
  });
  return dbPromise;
}

/** Uruchamia transakcję i czeka na jej zatwierdzenie; zwraca wynik żądania zwróconego przez `fn`. */
async function transact<T = void>(
  stores: StoreName[],
  mode: IDBTransactionMode,
  fn: (tx: IDBTransaction) => IDBRequest<T> | void,
): Promise<T> {
  const db = await openDb();
  return new Promise<T>((resolve, reject) => {
    const tx = db.transaction(stores, mode);
    const req = fn(tx);
    tx.oncomplete = () => resolve(req?.result as T);
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error);
  });
}

/** Identyfikator książki to skrót zawartości pliku — ponowne wczytanie tego samego pliku trafia w zapisane dane. */
export async function bookIdFor(file: Blob): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', await file.arrayBuffer());
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

export async function listBooks(): Promise<BookMeta[]> {
  const books = await transact<BookMeta[]>([BOOKS], 'readonly', (tx) => tx.objectStore(BOOKS).getAll());
  return books.sort((a, b) => b.openedAt - a.openedAt);
}

/** Zapisuje (lub odświeża) treść książki, zachowując datę dodania, pozycję czytania i — gdy nie podano nowej — okładkę. */
export async function saveBook(id: string, book: Book, cover?: Cover | null): Promise<BookMeta> {
  const now = Date.now();
  let meta!: BookMeta;
  await transact([BOOKS, CONTENTS], 'readwrite', (tx) => {
    const books = tx.objectStore(BOOKS);
    books.get(id).onsuccess = (e) => {
      const prev = (e.target as IDBRequest<BookMeta | undefined>).result;
      const position = prev?.position && book.chapters.some((c) => c.id === prev.position!.chapterId) ? prev.position : null;
      meta = {
        id,
        title: book.title,
        author: book.author,
        chapterCount: book.chapters.length,
        addedAt: prev?.addedAt ?? now,
        openedAt: now,
        position,
        cover: cover !== undefined ? cover : prev?.cover,
      };
      books.put(meta);
    };
    tx.objectStore(CONTENTS).put({ id, book });
  });
  // Bez tego przeglądarka może po cichu wyczyścić dane przy braku miejsca.
  navigator.storage?.persist?.().catch(() => {});
  return meta;
}

/** Wczytuje książkę z biblioteki razem z wynikami AI; `touch` oznacza ją jako ostatnio otwartą (synchronizacja w tle tego nie robi). */
export async function loadBook(id: string, touch = true): Promise<StoredBook | null> {
  let meta: BookMeta | undefined;
  let book: Book | undefined;
  let records: ResultRecord[] = [];
  await transact([BOOKS, CONTENTS, RESULTS], 'readwrite', (tx) => {
    const books = tx.objectStore(BOOKS);
    books.get(id).onsuccess = (e) => {
      meta = (e.target as IDBRequest<BookMeta | undefined>).result;
      if (meta && touch) books.put((meta = { ...meta, openedAt: Date.now() }));
    };
    tx.objectStore(CONTENTS).get(id).onsuccess = (e) => {
      book = (e.target as IDBRequest<{ book: Book } | undefined>).result?.book;
    };
    tx.objectStore(RESULTS).index('bookId').getAll(id).onsuccess = (e) => {
      records = (e.target as IDBRequest<ResultRecord[]>).result;
    };
  });
  if (!meta || !book) return null;
  const results = new Map<string, ChapterResults>();
  for (const { chapterId, task, lang, model, text } of records) {
    results.set(chapterId, { ...results.get(chapterId), [task]: { task, lang, model, text } });
  }
  return { meta, book, results };
}

export async function savePosition(id: string, position: ReadingPosition): Promise<void> {
  await transact([BOOKS], 'readwrite', (tx) => {
    const books = tx.objectStore(BOOKS);
    books.get(id).onsuccess = (e) => {
      const meta = (e.target as IDBRequest<BookMeta | undefined>).result;
      if (meta) books.put({ ...meta, position });
    };
  });
}

export async function saveCover(id: string, cover: Cover | null): Promise<void> {
  await transact([BOOKS], 'readwrite', (tx) => {
    const books = tx.objectStore(BOOKS);
    books.get(id).onsuccess = (e) => {
      const meta = (e.target as IDBRequest<BookMeta | undefined>).result;
      if (meta) books.put({ ...meta, cover });
    };
  });
}

export async function saveResult(bookId: string, chapterId: string, result: AiResult): Promise<void> {
  const record: ResultRecord = { ...result, bookId, chapterId, createdAt: Date.now() };
  await transact([RESULTS], 'readwrite', (tx) => {
    tx.objectStore(RESULTS).put(record);
  });
}

export async function deleteBook(id: string): Promise<void> {
  await transact([BOOKS, CONTENTS, RESULTS], 'readwrite', (tx) => {
    tx.objectStore(BOOKS).delete(id);
    tx.objectStore(CONTENTS).delete(id);
    const results = tx.objectStore(RESULTS);
    results.index('bookId').getAllKeys(id).onsuccess = (e) => {
      for (const key of (e.target as IDBRequest<IDBValidKey[]>).result) results.delete(key);
    };
  });
}
