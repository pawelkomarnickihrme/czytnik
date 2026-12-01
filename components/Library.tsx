'use client';

import { useState } from 'react';
import type { BookMeta } from '@/lib/library';

/** Pozycja biblioteki: `local` — treść jest na tym urządzeniu, `cloud` — oryginał jest w chmurze. */
export type LibraryEntry = Pick<BookMeta, 'id' | 'title' | 'author' | 'chapterCount' | 'openedAt' | 'position'> & {
  local: boolean;
  cloud: boolean;
};

type Props = {
  books: LibraryEntry[];
  onOpen: (id: string) => void;
  onDelete: (id: string) => void;
};

export function Library({ books, onOpen, onDelete }: Props) {
  // Usuwanie wymaga drugiego kliknięcia — kasuje też zapisane streszczenia.
  const [confirmId, setConfirmId] = useState<string | null>(null);

  if (books.length === 0) return null;

  return (
    <section aria-labelledby="library-heading" className="w-full max-w-lg">
      <h2 id="library-heading" className="px-1 pb-2 text-xs font-medium tracking-wide text-stone-500 uppercase">
        Twoja biblioteka ({books.length})
      </h2>
      <ul className="divide-y divide-stone-200 rounded-xl border border-stone-200 bg-white dark:divide-stone-800 dark:border-stone-800 dark:bg-stone-900">
        {books.map((book) => (
          <li key={book.id} className="flex items-center gap-3 px-4 py-3">
            <button type="button" onClick={() => onOpen(book.id)} className="min-w-0 flex-1 text-left">
              <span className="block truncate font-serif font-semibold">{book.title}</span>
              {book.author && <span className="block truncate text-sm text-stone-500">{book.author}</span>}
              <span className="block truncate text-xs text-stone-400">
                {book.position ? <>Czytasz: {book.position.chapterTitle}</> : <>{book.chapterCount} rozdziałów</>} ·{' '}
                {new Date(book.openedAt).toLocaleDateString('pl')}
                {!book.cloud && <> · tylko na tym urządzeniu</>}
                {!book.local && <> · w chmurze</>}
              </span>
            </button>
            <button
              type="button"
              onClick={() => onOpen(book.id)}
              className="shrink-0 rounded-md bg-amber-600 px-3 py-1.5 text-sm font-medium text-white hover:bg-amber-700"
            >
              {book.position ? 'Kontynuuj' : book.local ? 'Otwórz' : 'Pobierz'}
            </button>
            <button
              type="button"
              onClick={() => (confirmId === book.id ? onDelete(book.id) : setConfirmId(book.id))}
              onBlur={() => setConfirmId(null)}
              className={`shrink-0 rounded-md px-2 py-1.5 text-sm ${
                confirmId === book.id
                  ? 'bg-red-600 text-white hover:bg-red-700'
                  : 'text-stone-500 hover:bg-stone-100 dark:hover:bg-stone-800'
              }`}
            >
              {confirmId === book.id ? 'Na pewno?' : 'Usuń'}
            </button>
          </li>
        ))}
      </ul>
    </section>
  );
}
