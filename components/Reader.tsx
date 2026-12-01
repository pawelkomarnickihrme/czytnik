'use client';

import { SignInButton, UserButton, useAuth } from '@clerk/nextjs';
import { useEffect, useMemo, useRef, useState } from 'react';
import { ChapterList } from '@/components/ChapterList';
import { ChapterView, VIEWS, type View } from '@/components/ChapterView';
import { Library, type LibraryEntry } from '@/components/Library';
import {
  deleteCloudBook,
  downloadCloudFile,
  downloadCloudParsed,
  downloadCloudResults,
  fetchCloudBooks,
  saveCloudMeta,
  saveCloudResults,
  uploadCloudFile,
  uploadCloudParsed,
  type CloudBook,
  type CloudMeta,
} from '@/lib/cloud';
import { BookError, type Book } from '@/lib/book';
import {
  bookIdFor,
  deleteBook,
  listBooks,
  loadBook,
  saveBook,
  saveCover,
  savePosition,
  saveResult,
  type ChapterResults,
  type BookMeta,
  type ReadingPosition,
} from '@/lib/library';
import {
  DEFAULT_LANGUAGE,
  DEFAULT_MODEL,
  isLanguageCode,
  isModelId,
  isTask,
  type LanguageCode,
  type ModelId,
  type Task,
} from '@/lib/models';
import { lookupCover } from '@/lib/cover-lookup';
import { extractCover, type Cover } from '@/lib/epub';
import { ACCEPT, parseBook } from '@/lib/parse';

const FONT_SIZES = [16, 17, 18, 19, 20, 22, 24, 27];
const DEFAULT_FONT_SIZE = 19;

/** Ustawienia czytania żyją w localStorage — to wygoda jednego czytelnika, nie dane do synchronizacji. */
function readSetting<T>(key: string, fallback: T): T {
  if (typeof window === 'undefined') return fallback;
  try {
    const raw = localStorage.getItem(key);
    return raw == null ? fallback : (JSON.parse(raw) as T);
  } catch {
    return fallback;
  }
}

function writeSetting(key: string, value: unknown) {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {}
}

export function Reader() {
  // Biblioteka w chmurze należy do zalogowanego konta; bez logowania czytnik działa tylko lokalnie.
  const { isLoaded: authLoaded, userId } = useAuth();
  const [book, setBook] = useState<Book | null>(null);
  // Widok czytania renderuje się dopiero po otwarciu książki, więc odczyt localStorage w inicjalizatorze nie psuje hydracji.
  const [fontSize, setFontSize] = useState(() => {
    const stored = readSetting('czytnik:fontSize', DEFAULT_FONT_SIZE);
    return FONT_SIZES.includes(stored) ? stored : DEFAULT_FONT_SIZE;
  });
  const [showToc, setShowToc] = useState(() => readSetting('czytnik:showToc', true));
  // Tryb skupienia chowa całe „chrome” aplikacji — zostaje tylko treść rozdziału.
  const [focus, setFocus] = useState(false);
  const [bookId, setBookId] = useState<string | null>(null);
  const [bookCover, setBookCover] = useState<Cover | null>(null);
  const [library, setLibrary] = useState<BookMeta[]>([]);
  // Oryginalne pliki w Vercel Blob — ta sama biblioteka na każdym urządzeniu. null = jeszcze nie wiemy.
  const [cloudBooks, setCloudBooks] = useState<CloudBook[] | null>(null);
  const [syncNote, setSyncNote] = useState<string | null>(null);
  // Czy listy biblioteki zostały już wczytane — dopiero wtedy da się otworzyć książkę z adresu.
  const [libraryReady, setLibraryReady] = useState(false);
  const [cloudReady, setCloudReady] = useState(false);
  // Pozycja, od której wznawiamy lekturę po otwarciu książki.
  const [resume, setResume] = useState<ReadingPosition | null>(null);
  // Rozdział otwarty przyciskiem „następny/poprzedni” streszcza/tłumaczy się sam (wg ostatniego zadania); wybór ze spisu — nie.
  const [autoRun, setAutoRun] = useState(false);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [dragging, setDragging] = useState(false);
  const [lang, setLang] = useState<LanguageCode>(() => {
    const stored = readSetting<unknown>('czytnik:lang', DEFAULT_LANGUAGE);
    return isLanguageCode(stored) ? stored : DEFAULT_LANGUAGE;
  });
  const [model, setModel] = useState<ModelId>(() => {
    const stored = readSetting<unknown>('czytnik:model', DEFAULT_MODEL);
    return isModelId(stored) ? stored : DEFAULT_MODEL;
  });
  const [task, setTask] = useState<Task>(() => {
    const stored = readSetting<unknown>('czytnik:task', 'summary');
    return isTask(stored) ? stored : 'summary';
  });
  const [view, setView] = useState<View>(() => {
    const stored = readSetting<unknown>('czytnik:view', 'original');
    return VIEWS.includes(stored as View) ? (stored as View) : 'original';
  });
  // Wyniki AI (streszczenie i tłumaczenie) dla każdego rozdziału — przełączanie rozdziałów nie wymaga ponownego wywołania modelu.
  const [results, setResults] = useState<Map<string, ChapterResults>>(new Map());

  const selectedIndex = book?.chapters.findIndex((c) => c.id === selectedId) ?? -1;
  const selected = book?.chapters[selectedIndex] ?? null;
  const doneIds = useMemo(() => new Set(results.keys()), [results]);

  const synced = useRef(new Set<string>());
  const refreshLibrary = () => {
    listBooks()
      .then(setLibrary)
      .catch((e) => console.error('[library]', e))
      .finally(() => setLibraryReady(true));
    if (!authLoaded) return;
    (userId ? fetchCloudBooks() : Promise.resolve(null))
      .then(setCloudBooks)
      .catch((e) => console.error('[cloud]', e))
      .finally(() => setCloudReady(true));
  };

  // Książki z obu źródeł: lokalne (z pozycją czytania i wynikami AI) i te, które są tylko w chmurze.
  const entries = useMemo<LibraryEntry[]>(() => {
    const cloudById = new Map(cloudBooks?.map((b) => [b.id, b]));
    const local: LibraryEntry[] = library.map((m) => ({ ...m, local: true, cloud: cloudById.has(m.id) }));
    const localIds = new Set(library.map((m) => m.id));
    const remote: LibraryEntry[] = (cloudBooks ?? [])
      .filter((b) => !localIds.has(b.id))
      .map((b) => ({ ...b, openedAt: b.positionAt ?? b.addedAt, local: false, cloud: true }));
    return [...local, ...remote];
  }, [library, cloudBooks]);

  // Po zalogowaniu (albo zmianie konta) wczytujemy bibliotekę tego konta i od nowa sprawdzamy, czego w niej brakuje.
  useEffect(() => {
    synced.current = new Set();
    refreshLibrary();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [authLoaded, userId]);

  // Migracja lokalnej biblioteki do chmury: książki, których tam nie ma, idą jako przetworzona treść (oryginału już nie mamy),
  // razem z wynikami AI i pozycją. Każdą książkę sprawdzamy raz na sesję.
  // Id książki, którą właśnie otwieramy z adresu — żeby nie otwierać jej dwa razy.
  const opening = useRef<string | null>(null);
  useEffect(() => {
    if (!cloudBooks || !userId) return;
    const cloudById = new Map(cloudBooks.map((b) => [b.id, b]));
    const pending = library.filter((m) => !synced.current.has(m.id));
    if (!pending.length) return;
    for (const m of pending) synced.current.add(m.id);
    (async () => {
      let sent = 0;
      let failed = 0;
      for (const [i, m] of pending.entries()) {
        const remote = cloudById.get(m.id);
        if (remote?.hasResults && remote.position) continue;
        try {
          const stored = await loadBook(m.id, false);
          if (!stored) continue;
          const position = stored.meta.position;
          if (!remote) {
            setSyncNote(`Wysyłanie biblioteki do chmury (${i + 1}/${pending.length}): ${m.title}`);
            await uploadCloudParsed(
              userId,
              {
                id: m.id,
                title: m.title,
                author: m.author,
                chapterCount: m.chapterCount,
                fileName: m.title,
                size: 0,
                addedAt: m.addedAt,
                position,
                positionAt: position ? m.openedAt : null,
              },
              stored.book,
              stored.results,
            );
            sent++;
          } else {
            if (stored.results.size && !remote.hasResults) await saveCloudResults(userId, m.id, stored.results);
            if (position && !remote.position) await saveCloudMeta({ ...toMeta(remote), position, positionAt: m.openedAt });
            sent++;
          }
        } catch (e) {
          console.error('[cloud]', e);
          failed++;
        }
      }
      setSyncNote(failed ? `Nie udało się wysłać do chmury ${failed} z ${pending.length} książek (szczegóły w konsoli).` : null);
      if (sent) fetchCloudBooks().then(setCloudBooks).catch((e) => console.error('[cloud]', e));
    })();
  }, [library, cloudBooks, userId]);

  // Okładki dla książek, które jej jeszcze nie mają: z oryginału w chmurze, a gdy go nie ma — z katalogu.
  // Każdą książkę sprawdzamy raz (lista w localStorage), żeby nie pytać katalogu przy każdym wejściu.
  useEffect(() => {
    if (!libraryReady || (userId && !cloudBooks)) return;
    const tried = new Set(readSetting<string[]>('czytnik:coverTried', []));
    const missing = library.filter((m) => m.cover == null && !tried.has(m.id));
    if (!missing.length) return;
    for (const m of missing) tried.add(m.id);
    writeSetting('czytnik:coverTried', [...tried]);
    (async () => {
      for (const m of missing) {
        try {
          const remote = cloudBooks?.find((b) => b.id === m.id && b.hasFile);
          const own = remote ? await extractCover(await downloadCloudFile(remote)) : null;
          const cover = own ?? (await lookupCover(m.title, m.author));
          if (!cover) continue;
          await saveCover(m.id, cover);
          setLibrary((prev) => prev.map((b) => (b.id === m.id ? { ...b, cover } : b)));
        } catch (e) {
          console.error('[cover]', e);
        }
      }
    })();
  }, [library, cloudBooks, libraryReady, userId]);

  /** Dociąga z chmury wyniki AI, których nie ma lokalnie, i pozycję — jeśli zapisano ją po ostatnim otwarciu na tym urządzeniu. */
  const pullFromCloud = async (remote: CloudBook, localOpenedAt: number) => {
    const writes: Promise<unknown>[] = [];
    if (remote.position && (remote.positionAt ?? 0) > localOpenedAt) writes.push(savePosition(remote.id, remote.position));
    if (remote.hasResults) {
      const [cloud, local] = await Promise.all([downloadCloudResults(remote.id), loadBook(remote.id, false)]);
      for (const [chapterId, byTask] of Object.entries(cloud)) {
        for (const result of Object.values(byTask)) {
          if (result && !local?.results.get(chapterId)?.[result.task]) writes.push(saveResult(remote.id, chapterId, result));
        }
      }
    }
    await Promise.all(writes);
  };

  const show = (
    id: string,
    next: Book,
    position: ReadingPosition | null,
    stored: Map<string, ChapterResults>,
    cover: Cover | null,
  ) => {
    setBookCover(cover);
    const start = position && next.chapters.some((c) => c.id === position.chapterId) ? position : null;
    setBookId(id);
    setBook(next);
    setResume(start);
    setSelectedId(start?.chapterId ?? next.chapters[0].id);
    setAutoRun(false);
    setResults(stored);
    opening.current = null;
    if (bookIdFromPath() !== id) window.history.pushState(null, '', bookPath(id));
  };

  const openFile = async (file: File | undefined) => {
    if (!file) return;
    setLoading(true);
    setError(null);
    try {
      const [parsed, id, own] = await Promise.all([parseBook(file), bookIdFor(file), extractCover(file)]);
      // Plik bez okładki: szukamy jej w katalogu po tytule i autorze.
      const cover = own ?? (await lookupCover(parsed.title, parsed.author));
      const remote = cloudBooks?.find((b) => b.id === id);
      const openedBefore = library.find((m) => m.id === id)?.openedAt ?? 0;
      // Zapis jest „best effort” — bez IndexedDB (np. tryb prywatny) czytnik nadal działa, tylko nic nie pamięta.
      const stored = await saveBook(id, parsed, cover)
        .then(async () => {
          if (remote) await pullFromCloud(remote, openedBefore).catch((e) => console.error('[cloud]', e));
          return loadBook(id);
        })
        .catch((e) => {
          console.error('[library]', e);
          return null;
        });
      show(id, parsed, stored?.meta.position ?? null, stored?.results ?? new Map(), stored?.meta.cover ?? cover);
      if (!remote && userId) {
        synced.current.add(id);
        const meta: CloudMeta = {
          id,
          title: parsed.title,
          author: parsed.author,
          chapterCount: parsed.chapters.length,
          fileName: file.name,
          size: file.size,
          addedAt: stored?.meta.addedAt ?? Date.now(),
          position: null,
          positionAt: null,
        };
        // W tle — czytać można od razu, a gdy chmura zawiedzie, książka i tak zostaje lokalnie.
        uploadCloudFile(userId, meta, file)
          .then(() =>
            setCloudBooks((prev) => [
              { ...meta, hasFile: true, hasResults: false },
              ...(prev ?? []).filter((b) => b.id !== id),
            ]),
          )
          .catch((e) => {
            console.error('[cloud]', e);
            setError('Nie udało się zapisać książki w chmurze — jest dostępna tylko na tym urządzeniu.');
          });
      }
    } catch (e) {
      console.error(e);
      setError(e instanceof BookError ? e.message : 'Nie udało się odczytać pliku.');
    } finally {
      setLoading(false);
    }
  };

  const openStored = async (id: string) => {
    opening.current = id;
    setError(null);
    const remote = cloudBooks?.find((b) => b.id === id);
    const local = library.find((m) => m.id === id);
    try {
      if (!local) {
        // Nie ma jej na tym urządzeniu — pobieramy z chmury oryginał (albo przetworzoną treść, jeśli to książka zmigrowana).
        if (!remote) throw new Error('missing');
        setLoading(true);
        try {
          if (remote.hasFile) return await openFile(await downloadCloudFile(remote));
          await saveBook(id, await downloadCloudParsed(id));
        } finally {
          setLoading(false);
        }
      }
      if (remote) await pullFromCloud(remote, local?.openedAt ?? 0).catch((e) => console.error('[cloud]', e));
      const stored = await loadBook(id);
      if (!stored) throw new Error('missing');
      show(id, stored.book, stored.meta.position, stored.results, stored.meta.cover ?? null);
    } catch (e) {
      console.error('[library]', e);
      opening.current = null;
      setError('Nie udało się otworzyć książki z biblioteki.');
      if (bookIdFromPath() === id) window.history.replaceState(null, '', '/');
      refreshLibrary();
    }
  };

  const removeStored = async (id: string) => {
    await Promise.all([
      deleteBook(id).catch((e) => console.error('[library]', e)),
      cloudBooks?.some((b) => b.id === id) &&
        deleteCloudBook(id).catch((e) => {
          console.error('[cloud]', e);
          setError('Nie udało się usunąć książki z chmury.');
        }),
    ]);
    refreshLibrary();
  };

  // Pozycja w chmurze: zapisujemy ją rzadko (zmiana rozdziału, zamknięcie książki, ukrycie karty), nie przy każdym przewinięciu.
  const cloudPosition = useRef<{ id: string; position: ReadingPosition } | null>(null);
  const pushPosition = () => {
    const pending = cloudPosition.current;
    cloudPosition.current = null;
    const remote = pending && cloudBooks?.find((b) => b.id === pending.id);
    if (!pending || !remote) return;
    const meta: CloudMeta = { ...toMeta(remote), position: pending.position, positionAt: Date.now() };
    setCloudBooks((prev) => prev?.map((b) => (b.id === meta.id ? { ...b, ...meta } : b)) ?? prev);
    saveCloudMeta(meta).catch((e) => console.error('[cloud]', e));
  };
  useEffect(() => {
    const onHide = () => {
      if (document.visibilityState === 'hidden') pushPosition();
    };
    document.addEventListener('visibilitychange', onHide);
    return () => document.removeEventListener('visibilitychange', onHide);
  });

  const closeBook = () => {
    pushPosition();
    if (bookIdFromPath()) window.history.pushState(null, '', '/');
    setBook(null);
    setFocus(false);
    setBookId(null);
    setSelectedId(null);
    setResume(null);
    refreshLibrary();
  };

  // Każda książka ma własny adres (/ksiazka/<id>): wejście na niego, „wstecz” i „dalej” otwierają lub zamykają książkę.
  const syncWithUrl = () => {
    const target = bookIdFromPath();
    if (target && target !== bookId && target !== opening.current) openStored(target);
    if (!target && book) closeBook();
  };
  useEffect(() => {
    if (!libraryReady || !cloudReady) return;
    // Tylko po wczytaniu list; kolejne zmiany adresu obsługuje popstate poniżej.
    const t = setTimeout(syncWithUrl);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [libraryReady, cloudReady]);
  useEffect(() => {
    window.addEventListener('popstate', syncWithUrl);
    return () => window.removeEventListener('popstate', syncWithUrl);
  });

  // Przewijanie generuje dużo zdarzeń — zapisujemy pozycję dopiero, gdy czytelnik na chwilę się zatrzyma.
  const positionTimer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const storePosition = (position: ReadingPosition, delay: number) => {
    if (!bookId) return;
    cloudPosition.current = { id: bookId, position };
    clearTimeout(positionTimer.current);
    positionTimer.current = setTimeout(() => {
      savePosition(bookId, position).catch((e) => console.error('[library]', e));
    }, delay);
  };
  useEffect(() => () => clearTimeout(positionTimer.current), []);

  // „F” przełącza tryb skupienia, Esc z niego wychodzi. Pomijamy skróty podczas pisania w polach formularza.
  useEffect(() => {
    if (!book) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      const target = e.target as HTMLElement | null;
      if (target?.closest('input, textarea, select, [contenteditable="true"]')) return;
      if (e.key === 'Escape') setFocus(false);
      else if (e.key === 'f' || e.key === 'F') {
        e.preventDefault();
        setFocus((f) => !f);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [book]);

  const changeFontSize = (step: -1 | 1) => {
    const next = FONT_SIZES[FONT_SIZES.indexOf(fontSize) + step];
    if (!next) return;
    setFontSize(next);
    writeSetting('czytnik:fontSize', next);
  };

  const toggleToc = () => {
    setShowToc(!showToc);
    writeSetting('czytnik:showToc', !showToc);
  };

  const selectChapter = (id: string) => {
    const chapter = book?.chapters.find((c) => c.id === id);
    if (!chapter) return;
    setSelectedId(id);
    setResume(null);
    setAutoRun(false);
    storePosition({ chapterId: id, chapterTitle: chapter.title, block: 0 }, 0);
    pushPosition();
  };

  return (
    <div
      className="flex h-dvh flex-col bg-stone-50 text-stone-900 dark:bg-stone-950 dark:text-stone-100"
      onDragOver={(e) => {
        e.preventDefault();
        setDragging(true);
      }}
      onDragLeave={(e) => {
        if (e.currentTarget === e.target) setDragging(false);
      }}
      onDrop={(e) => {
        e.preventDefault();
        setDragging(false);
        openFile(e.dataTransfer.files[0]);
      }}
    >
      <header hidden={focus} className="flex items-center gap-2 border-b border-stone-200 px-3 py-3 sm:gap-4 sm:px-4 dark:border-stone-800">
        {book ? (
          <button
            type="button"
            onClick={closeBook}
            title="Wróć do biblioteki"
            className="font-serif text-xl font-semibold tracking-tight hover:text-amber-700"
          >
            Czytnik
          </button>
        ) : (
          <span className="font-serif text-xl font-semibold tracking-tight">Czytnik</span>
        )}
        {book && (
          <p className="min-w-0 truncate text-sm text-stone-500">
            <span className="font-medium text-stone-800 dark:text-stone-200">{book.title}</span>
            {book.author && <> · {book.author}</>}
          </p>
        )}
        {book && (
          <div className="ml-auto flex shrink-0 items-center gap-2">
            <button
              type="button"
              onClick={toggleToc}
              aria-pressed={showToc}
              title={showToc ? 'Ukryj spis rozdziałów' : 'Pokaż spis rozdziałów'}
              className={headerButton}
            >
              Rozdziały
            </button>
            <button
              type="button"
              onClick={() => setFocus(true)}
              title="Tryb skupienia — sama treść (F, wyjście: Esc)"
              className={headerButton}
            >
              Skupienie
            </button>
            <div role="group" aria-label="Rozmiar tekstu" className="flex rounded-md border border-stone-300 dark:border-stone-700">
              <button
                type="button"
                onClick={() => changeFontSize(-1)}
                disabled={fontSize === FONT_SIZES[0]}
                aria-label="Zmniejsz tekst"
                className="rounded-l-md px-2.5 py-1.5 text-xs hover:bg-stone-100 disabled:opacity-30 dark:hover:bg-stone-800"
              >
                A−
              </button>
              <button
                type="button"
                onClick={() => changeFontSize(1)}
                disabled={fontSize === FONT_SIZES.at(-1)}
                aria-label="Powiększ tekst"
                className="rounded-r-md border-l border-stone-300 px-2.5 py-1.5 text-base leading-none hover:bg-stone-100 disabled:opacity-30 dark:border-stone-700 dark:hover:bg-stone-800"
              >
                A+
              </button>
            </div>
          </div>
        )}
        <label className={`${book ? '' : 'ml-auto'} ${headerButton} cursor-pointer`}>
          {book ? 'Otwórz inną' : 'Dodaj książkę'}
          <input
            type="file"
            accept={ACCEPT}
            className="sr-only"
            onChange={(e) => {
              openFile(e.target.files?.[0]);
              e.target.value = '';
            }}
          />
        </label>
        {authLoaded &&
          (userId ? (
            <UserButton />
          ) : (
            <SignInButton mode="modal">
              <button type="button" className={headerButton}>
                Zaloguj się
              </button>
            </SignInButton>
          ))}
      </header>

      {error && (
        <p role="alert" className="border-b border-red-200 bg-red-50 px-4 py-2 text-sm text-red-800 dark:border-red-900 dark:bg-red-950 dark:text-red-200">
          {error}
        </p>
      )}

      {!book ? (
        <main className="flex flex-1 flex-col items-center overflow-y-auto pb-10">
          <Library
            books={entries}
            ready={libraryReady && !loading}
            onOpen={openStored}
            onDelete={removeStored}
            empty={
              <>
                <p className="font-serif text-3xl leading-tight font-semibold text-balance sm:text-4xl">
                  Ta półka czeka na pierwszą książkę
                </p>
                <p className="max-w-md pt-3 text-[15px] leading-relaxed opacity-75">
                  Przeciągnij tu plik EPUB albo wybierz go z dysku. Książka otwiera się w przeglądarce, a do modelu AI
                  trafia tylko rozdział, który każesz streścić lub przetłumaczyć.
                </p>
                <label className="mt-6 cursor-pointer rounded-full bg-amber-500 px-6 py-2.5 text-sm font-semibold text-stone-950 transition-colors hover:bg-amber-400 has-focus-visible:outline-2 has-focus-visible:outline-offset-2 has-focus-visible:outline-amber-300">
                  Wybierz plik EPUB
                  <input type="file" accept={ACCEPT} className="sr-only" onChange={(e) => openFile(e.target.files?.[0])} />
                </label>
              </>
            }
          />
          <div className="flex max-w-xl flex-col items-center gap-2 px-6 pt-10 text-center text-sm text-stone-500">
            {loading && <p className="font-medium text-stone-800 dark:text-stone-200">Wczytywanie książki…</p>}
            {entries.length > 0 && <p>Żeby dodać kolejną książkę, przeciągnij plik EPUB w dowolne miejsce strony.</p>}
            {authLoaded && !userId && (
              <p>Po zalogowaniu książki, miejsce, w którym skończyłeś, i streszczenia będą na każdym urządzeniu.</p>
            )}
            {syncNote && <p>{syncNote}</p>}
          </div>
          {dragging && (
            <div className="pointer-events-none fixed inset-0 z-50 grid place-items-center bg-stone-950/70 p-6 backdrop-blur-sm">
              <p className="rounded-3xl border-2 border-dashed border-amber-400 px-10 py-14 text-center font-serif text-3xl font-semibold text-stone-50">
                Upuść, żeby postawić książkę na półce
              </p>
            </div>
          )}
        </main>
      ) : (
        <div
          className="flex min-h-0 flex-1 flex-col md:flex-row"
          style={{ '--reading-size': `${fontSize}px` } as React.CSSProperties}
        >
          <aside hidden={!showToc || focus} className="max-h-56 shrink-0 overflow-y-auto border-b border-stone-200 p-2 md:max-h-none md:w-72 md:border-r md:border-b-0 dark:border-stone-800">
            {bookCover && (
              <div className="hidden px-3 pt-3 pb-5 md:block">
                {/* eslint-disable-next-line @next/next/no-img-element -- data URL z IndexedDB */}
                <img
                  src={bookCover.src}
                  alt={`Okładka: ${book.title}`}
                  className="w-32 rounded-[2px_5px_5px_2px] shadow-[-6px_10px_22px_-8px_rgb(0_0_0/0.45)]"
                />
                <p className="pt-4 font-serif leading-snug font-semibold text-balance">{book.title}</p>
                {book.author && <p className="pt-0.5 text-sm text-stone-500">{book.author}</p>}
              </div>
            )}
            <p className="px-3 pt-1 pb-2 text-xs font-medium tracking-wide text-stone-500 uppercase">
              Rozdziały ({book.chapters.length})
            </p>
            <ChapterList
              chapters={book.chapters}
              selectedId={selectedId}
              doneIds={doneIds}
              onSelect={selectChapter}
            />
          </aside>
          <main className="flex min-h-0 min-w-0 flex-1 flex-col">
            {selected && (
              <ChapterView
                key={selected.id}
                chapter={selected}
                bookLang={book.language ?? null}
                lang={lang}
                model={model}
                onLangChange={(next) => {
                  setLang(next);
                  writeSetting('czytnik:lang', next);
                }}
                onModelChange={(next) => {
                  setModel(next);
                  writeSetting('czytnik:model', next);
                }}
                task={task}
                onTaskChange={(next) => {
                  setTask(next);
                  writeSetting('czytnik:task', next);
                }}
                view={view}
                onViewChange={(next) => {
                  setView(next);
                  writeSetting('czytnik:view', next);
                }}
                prev={book.chapters[selectedIndex - 1] ?? null}
                next={book.chapters[selectedIndex + 1] ?? null}
                onNavigate={(id) => {
                  selectChapter(id);
                  setAutoRun(true);
                }}
                autoRun={autoRun}
                cached={results.get(selected.id) ?? {}}
                onResult={(result) => {
                  const next = new Map(results).set(selected.id, { ...results.get(selected.id), [result.task]: result });
                  setResults(next);
                  if (!bookId) return;
                  saveResult(bookId, selected.id, result).catch((e) => console.error('[library]', e));
                  if (userId && cloudBooks?.some((b) => b.id === bookId)) {
                    saveCloudResults(userId, bookId, next)
                      .then(() => setCloudBooks((prev) => prev?.map((b) => (b.id === bookId ? { ...b, hasResults: true } : b)) ?? prev))
                      .catch((e) => console.error('[cloud]', e));
                  }
                }}
                initialBlock={resume?.chapterId === selected.id ? resume.block : 0}
                onPositionChange={(block) =>
                  storePosition({ chapterId: selected.id, chapterTitle: selected.title, block }, 500)
                }
                focus={focus}
              />
            )}
          </main>
          {focus && (
            <button
              type="button"
              onClick={() => setFocus(false)}
              title="Wyjdź z trybu skupienia (Esc)"
              className="fixed top-3 right-3 z-10 rounded-md bg-stone-100/80 px-3 py-1.5 text-sm text-stone-600 opacity-40 backdrop-blur transition-opacity hover:opacity-100 focus-visible:opacity-100 dark:bg-stone-900/80 dark:text-stone-300"
            >
              Wyjdź ze skupienia
            </button>
          )}
        </div>
      )}
    </div>
  );
}

const headerButton =
  'shrink-0 rounded-md border border-stone-300 px-3 py-1.5 text-sm hover:bg-stone-100 aria-pressed:bg-stone-200 dark:border-stone-700 dark:hover:bg-stone-800 dark:aria-pressed:bg-stone-800';

/** Same pola meta.json — bez flag, które dokłada lista z serwera. */
function toMeta(b: CloudBook): CloudMeta {
  return {
    id: b.id,
    title: b.title,
    author: b.author,
    chapterCount: b.chapterCount,
    fileName: b.fileName,
    size: b.size,
    addedAt: b.addedAt,
    position: b.position,
    positionAt: b.positionAt,
  };
}

const BOOK_PATH = /^\/ksiazka\/([0-9a-f]{64})\/?$/;
const bookPath = (id: string) => `/ksiazka/${id}`;
function bookIdFromPath(): string | null {
  return typeof window === 'undefined' ? null : (BOOK_PATH.exec(window.location.pathname)?.[1] ?? null);
}
