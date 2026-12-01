'use client';

import { useCompletion } from '@ai-sdk/react';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import type { Chapter } from '@/lib/book';
import type { AiResult, ChapterResults } from '@/lib/library';
import {
  LANGUAGES,
  MAX_CHAPTER_CHARS,
  MODELS,
  estimateCost,
  formatPrice,
  formatUsd,
  TASKS,
  type LanguageCode,
  type ModelId,
  type Task,
} from '@/lib/models';

type Props = {
  chapter: Chapter;
  /** Język książki — ustawiany jako `lang`, żeby przeglądarka dzieliła wyrazy według właściwych reguł. */
  bookLang: string | null;
  lang: LanguageCode;
  model: ModelId;
  onLangChange: (lang: LanguageCode) => void;
  onModelChange: (model: ModelId) => void;
  /** Zadanie, którego wynik pokazujemy; wg niego liczymy też koszt w liście modeli i działa automat przy „następnym rozdziale”. */
  task: Task;
  onTaskChange: (task: Task) => void;
  view: View;
  onViewChange: (view: View) => void;
  prev: Chapter | null;
  next: Chapter | null;
  onNavigate: (chapterId: string) => void;
  /** Wykonaj `task` od razu po otwarciu (przejście „następny rozdział”), jeśli nie ma jeszcze wyniku. */
  autoRun: boolean;
  cached: ChapterResults;
  onResult: (result: AiResult) => void;
  /** Blok oryginału, od którego zaczynamy czytanie (wznowienie lektury). */
  initialBlock: number;
  onPositionChange: (block: number) => void;
  /** Tryb skupienia: bez paska narzędzi — zostaje sama treść. */
  focus: boolean;
};

export type View = 'split' | 'original' | 'result';
export const VIEWS: readonly View[] = ['original', 'split', 'result'];

export function ChapterView({
  chapter,
  bookLang,
  lang,
  model,
  onLangChange,
  onModelChange,
  task,
  onTaskChange,
  view,
  onViewChange,
  prev,
  next,
  onNavigate,
  autoRun,
  cached,
  onResult,
  initialBlock,
  onPositionChange,
  focus,
}: Props) {
  // Model generuje naraz jeden wynik; `streaming` opisuje ostatnie żądanie (także przerwane lub nieudane).
  const [streaming, setStreaming] = useState<Omit<AiResult, 'text'> | null>(null);
  const streamingRef = useRef(streaming);
  const [copied, setCopied] = useState(false);

  const { completion, complete, isLoading, stop, error } = useCompletion({
    api: '/api/process',
    onFinish: (_prompt, text) => {
      if (streamingRef.current && text) onResult({ ...streamingRef.current, text });
    },
  });

  // Dla oglądanego zadania: strumień, jeśli to jego dotyczyło ostatnie żądanie, a inaczej zapisany wynik.
  const live = streaming?.task === task;
  const meta = live ? streaming : (cached[task] ?? null);
  const text = live ? completion : (cached[task]?.text ?? '');
  const busy = live && isLoading;
  const shownError = live ? error : undefined;

  // Przy zmianie rozdziału komponent jest montowany od nowa (key), więc przerywamy trwające żądanie.
  const stopRef = useRef(stop);
  useEffect(() => {
    stopRef.current = stop;
  });
  useEffect(() => () => stopRef.current(), []);

  const tooLong = chapter.charCount > MAX_CHAPTER_CHARS;

  // Pozycja czytania = pierwszy widoczny blok oryginału.
  const originalRef = useRef<HTMLElement>(null);
  const blockRef = useRef(initialBlock);
  const frameRef = useRef(0);

  // Przewijamy do zapamiętanego bloku przy montowaniu i za każdym razem, gdy oryginał wraca na ekran.
  useLayoutEffect(() => {
    const section = originalRef.current;
    const el = section?.querySelector(`[data-block="${blockRef.current}"]`);
    if (!section || !el || blockRef.current === 0) return;
    section.scrollTop += el.getBoundingClientRect().top - section.getBoundingClientRect().top;
  }, [view]);

  useEffect(() => () => cancelAnimationFrame(frameRef.current), []);

  const trackPosition = () => {
    if (frameRef.current) return;
    frameRef.current = requestAnimationFrame(() => {
      frameRef.current = 0;
      const section = originalRef.current;
      if (!section) return;
      const top = section.getBoundingClientRect().top;
      let block = 0;
      for (const el of section.querySelectorAll<HTMLElement>('[data-block]')) {
        if (el.getBoundingClientRect().bottom > top + 1) {
          block = Number(el.dataset.block);
          break;
        }
      }
      if (block !== blockRef.current) {
        blockRef.current = block;
        onPositionChange(block);
      }
    });
  };

  const start = (task: Task) => {
    const next = { task, lang, model };
    streamingRef.current = next;
    setStreaming(next);
    setCopied(false);
    complete(chapter.text, { body: { task, title: chapter.title, targetLang: lang, model } });
  };

  /** Pokazuje zadanie bez wywoływania modelu. */
  const showTask = (next: Task) => {
    onTaskChange(next);
    setCopied(false);
    if (view === 'original') onViewChange('result');
  };

  // Gotowy wynik w tym samym języku i modelu tylko pokazujemy — ponowne wygenerowanie jest pod „Wygeneruj ponownie”.
  const run = (next: Task) => {
    showTask(next);
    const existing = cached[next];
    if (existing && existing.lang === lang && existing.model === model) {
      // Przerwany lub nieudany strumień tego zadania nie może zasłaniać zapisanego wyniku.
      if (streaming?.task === next) setStreaming(null);
      return;
    }
    start(next);
  };

  // Tylko gdy panel wyniku jest na ekranie — w widoku „Oryginał” płacilibyśmy za wynik, którego nikt nie widzi.
  // W StrictMode efekt odpala się dwa razy: pierwsze żądanie przerywa sprzątanie z efektu wyżej, drugie zostaje.
  const autoRunRef = useRef(autoRun && !cached[task] && !tooLong && view !== 'original');
  useEffect(() => {
    if (!autoRunRef.current) return;
    start(task);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- tylko przy montowaniu
  }, []);

  const copy = async () => {
    await navigator.clipboard.writeText(text);
    setCopied(true);
  };

  const langLabel = (code: LanguageCode) => LANGUAGES.find((l) => l.code === code)?.label;
  const modelLabel = (id: ModelId) => MODELS.find((m) => m.id === id)?.label;

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div hidden={focus} className="flex flex-wrap items-center gap-2 border-b border-stone-200 bg-stone-50/80 px-4 py-3 backdrop-blur dark:border-stone-800 dark:bg-stone-900/80">
        <div className="mr-auto flex min-w-0 items-center gap-1">
          <button
            type="button"
            disabled={!prev}
            onClick={() => prev && onNavigate(prev.id)}
            aria-label="Poprzedni rozdział"
            title={prev ? `Poprzedni: ${prev.title}` : undefined}
            className={arrowClass}
          >
            ‹
          </button>
          <h2 className="min-w-0 truncate font-serif text-lg font-semibold">{chapter.title}</h2>
          <button
            type="button"
            disabled={!next}
            onClick={() => next && onNavigate(next.id)}
            aria-label="Następny rozdział"
            title={next ? `Następny: ${next.title}` : undefined}
            className={arrowClass}
          >
            ›
          </button>
        </div>

        <select
          aria-label="Język docelowy"
          value={lang}
          disabled={isLoading}
          onChange={(e) => onLangChange(e.target.value as LanguageCode)}
          className={selectClass}
        >
          {LANGUAGES.map((l) => (
            <option key={l.code} value={l.code}>
              {l.label}
            </option>
          ))}
        </select>
        <select
          aria-label="Model AI"
          value={model}
          disabled={isLoading}
          onChange={(e) => onModelChange(e.target.value as ModelId)}
          title={`Szacowany koszt (${TASK_LABEL[task].toLowerCase()}) tego rozdziału · cena wejście / wyjście za 1M tokenów`}
          className={`${selectClass} max-w-[22rem]`}
        >
          {PROVIDERS.map((provider) => (
            <optgroup key={provider} label={provider}>
              {MODELS.filter((m) => m.provider === provider).map((m) => (
                <option key={m.id} value={m.id}>
                  {m.label} — ~{formatUsd(estimateCost(m, chapter.charCount, task))} · {formatPrice(m)} za 1M tok.
                </option>
              ))}
            </optgroup>
          ))}
        </select>

        {isLoading ? (
          <button type="button" onClick={stop} className={`${buttonClass} bg-stone-700 text-white hover:bg-stone-800`}>
            Zatrzymaj
          </button>
        ) : (
          <div className="flex gap-1">
            {(['summary', 'translation'] as const).map((t) => (
              <button
                key={t}
                type="button"
                disabled={tooLong}
                onClick={() => run(t)}
                title={
                  cached[t]?.lang === lang && cached[t]?.model === model
                    ? `Pokaż zapisany wynik (${TASK_LABEL[t].toLowerCase()})`
                    : `Szacowany koszt: ~${formatUsd(estimateCost(MODELS.find((m) => m.id === model)!, chapter.charCount, t))}`
                }
                className={`${buttonClass} ${
                  t === task
                    ? 'bg-amber-600 text-white hover:bg-amber-700'
                    : 'border border-amber-600 text-amber-700 hover:bg-amber-50 dark:text-amber-400 dark:hover:bg-amber-950/40'
                }`}
              >
                {t === 'summary' ? 'Streść' : 'Przetłumacz'}
              </button>
            ))}
          </div>
        )}

        <div role="tablist" aria-label="Układ" className="flex rounded-md border border-stone-300 text-xs dark:border-stone-700">
          {VIEWS.map((v) => (
            <button
              key={v}
              type="button"
              role="tab"
              aria-selected={view === v}
              onClick={() => onViewChange(v)}
              className={`px-2.5 py-1.5 first:rounded-l-md last:rounded-r-md ${
                view === v ? 'bg-stone-800 text-white dark:bg-stone-200 dark:text-stone-900' : ''
              }`}
            >
              {v === 'original' ? 'Oryginał' : v === 'split' ? 'Obok siebie' : 'Wynik AI'}
            </button>
          ))}
        </div>
      </div>

      {tooLong && !focus && (
        <p className="border-b border-red-200 bg-red-50 px-4 py-2 text-sm text-red-800 dark:border-red-900 dark:bg-red-950 dark:text-red-200">
          Ten rozdział ma {chapter.charCount.toLocaleString('pl')} znaków — więcej niż limit{' '}
          {MAX_CHAPTER_CHARS.toLocaleString('pl')} dla jednego żądania.
        </p>
      )}

      <div className={`grid min-h-0 flex-1 ${view === 'split' ? 'lg:grid-cols-2' : ''}`}>
        {view !== 'result' && (
          <section
            ref={originalRef}
            onScroll={trackPosition}
            aria-label="Oryginał"
            className="overflow-y-auto px-5 pt-10 pb-[30vh] sm:px-8 sm:pt-14"
          >
            {focus && <FocusTitle title={chapter.title} />}
            <article lang={bookLang ?? undefined} className="reading">
              {chapter.blocks.map((block, i) =>
                block.kind === 'heading' ? (
                  <h3 key={i} data-block={i}>
                    {block.text}
                  </h3>
                ) : (
                  <p key={i} data-block={i}>
                    {block.text}
                  </p>
                ),
              )}
            </article>
            <ChapterNav prev={prev} next={next} onNavigate={onNavigate} />
          </section>
        )}

        {view !== 'original' && (
          <section
            aria-label="Wynik AI"
            aria-busy={busy}
            className={`overflow-y-auto bg-amber-50/40 px-5 pt-10 pb-[30vh] sm:px-8 sm:pt-14 dark:bg-stone-900/40 ${
              view === 'split' ? 'border-t border-stone-200 lg:border-t-0 lg:border-l dark:border-stone-800' : ''
            }`}
          >
            {/* W widoku „obok siebie” tytuł jest już nad oryginałem; nowe wyniki AI zaczynają się od przetłumaczonego tytułu. */}
            {focus && view === 'result' && !hasTitle(text) && <FocusTitle title={chapter.title} />}
            <div className="reading-width">
              <div className="mb-6 flex flex-wrap items-center gap-x-3 gap-y-2 text-xs text-stone-500">
                <div role="tablist" aria-label="Wynik AI" className="flex rounded-full bg-amber-100/70 p-0.5 dark:bg-amber-900/30">
                  {TASKS.map((t) => (
                    <button
                      key={t}
                      type="button"
                      role="tab"
                      aria-selected={task === t}
                      onClick={() => showTask(t)}
                      className={`rounded-full px-2.5 py-0.5 font-medium ${
                        task === t
                          ? 'bg-amber-600 text-white'
                          : 'text-amber-800 hover:bg-amber-200/60 dark:text-amber-200 dark:hover:bg-amber-900/60'
                      }`}
                    >
                      {TASK_LABEL[t]}
                      {!cached[t] && !(streaming?.task === t && isLoading) && <span className="opacity-60"> · brak</span>}
                      {streaming?.task === t && isLoading && <span className="animate-pulse"> …</span>}
                    </button>
                  ))}
                </div>
                {meta && (text || busy || shownError) && (
                  <span>
                    {langLabel(meta.lang)} · {modelLabel(meta.model)}
                  </span>
                )}
                {text && !busy && (
                  <span className="ml-auto flex gap-3">
                    {!isLoading && !tooLong && (
                      <button type="button" onClick={() => start(task)} title={`${langLabel(lang)} · ${modelLabel(model)}`} className="underline-offset-2 hover:underline">
                        Wygeneruj ponownie
                      </button>
                    )}
                    <button type="button" onClick={copy} className="underline-offset-2 hover:underline">
                      {copied ? 'Skopiowano' : 'Kopiuj'}
                    </button>
                  </span>
                )}
              </div>

              {shownError && (
                <p role="alert" className="mb-4 rounded-md border border-red-200 bg-red-50 p-3 text-sm text-red-800 dark:border-red-900 dark:bg-red-950 dark:text-red-200">
                  {errorMessage(shownError)}
                </p>
              )}

              {text ? (
                <div lang={meta?.lang} className="reading prose prose-stone dark:prose-invert">
                  <ReactMarkdown remarkPlugins={[remarkGfm]}>{text}</ReactMarkdown>
                </div>
              ) : busy ? (
                <p className="animate-pulse text-sm text-stone-500">
                  {task === 'translation' ? 'Model tłumaczy rozdział…' : 'Model czyta rozdział…'}
                </p>
              ) : (
                !shownError && (
                  <p className="text-sm text-stone-500">
                    {task === 'translation' ? (
                      <>Kliknij <strong>Przetłumacz</strong>, aby przeczytać cały rozdział w wybranym języku.</>
                    ) : (
                      <>Kliknij <strong>Streść</strong> — dostaniesz streszczenie rozdziału w wybranym języku, z zachowaniem jego podrozdziałów.</>
                    )}
                  </p>
                )
              )}
            </div>
            {/* W widoku „obok siebie” nawigacja jest już pod oryginałem. */}
            {view === 'result' && text && !busy && (
              <ChapterNav prev={prev} next={next} onNavigate={onNavigate} />
            )}
          </section>
        )}
      </div>
    </div>
  );
}

/** Błędy walidacji przychodzą z route handlera jako JSON `{ error }`. */
function errorMessage(error: Error): string {
  try {
    const parsed = JSON.parse(error.message);
    if (typeof parsed?.error === 'string') return parsed.error;
  } catch {}
  return error.message || 'Coś poszło nie tak. Spróbuj ponownie.';
}

const selectClass =
  'rounded-md border border-stone-300 bg-white px-2 py-1.5 text-sm disabled:opacity-50 dark:border-stone-700 dark:bg-stone-900';
const buttonClass = 'rounded-md px-3 py-1.5 text-sm font-medium transition-colors disabled:cursor-not-allowed disabled:opacity-40';
const TASK_LABEL: Record<Task, string> = { summary: 'Streszczenie', translation: 'Tłumaczenie' };
const PROVIDERS = [...new Set(MODELS.map((m) => m.provider))];

const arrowClass =
  'shrink-0 rounded-md px-2 py-0.5 text-xl leading-none text-stone-500 hover:bg-stone-200 hover:text-stone-900 disabled:invisible dark:hover:bg-stone-800 dark:hover:text-stone-100';

/** Wyniki generowane po dodaniu tłumaczenia tytułu zaczynają się od nagłówka „# ”. */
function hasTitle(markdown: string): boolean {
  return /^\s*# /.test(markdown);
}

/** W trybie skupienia pasek z tytułem jest schowany, więc tytuł rozdziału przewija się razem z treścią. */
function FocusTitle({ title }: { title: string }) {
  return (
    <h2 className="reading-width mb-10 text-center font-serif leading-tight font-semibold text-balance text-stone-800 sm:mb-14 dark:text-stone-200" style={{ fontSize: 'calc(var(--reading-size) * 1.6)' }}>
      {title}
    </h2>
  );
}

function ChapterNav({
  prev,
  next,
  onNavigate,
}: {
  prev: Chapter | null;
  next: Chapter | null;
  onNavigate: (chapterId: string) => void;
}) {
  if (!prev && !next) return null;
  return (
    <nav
      aria-label="Nawigacja między rozdziałami"
      className="reading-width mt-12 flex items-stretch gap-3 border-t border-stone-200 pt-8 dark:border-stone-800"
    >
      {prev && (
        <button
          type="button"
          onClick={() => onNavigate(prev.id)}
          className="min-w-0 flex-1 rounded-lg px-4 py-3 text-left text-stone-500 hover:bg-stone-100 dark:hover:bg-stone-900"
        >
          <span className="block text-xs">← Poprzedni rozdział</span>
          <span className="block truncate font-serif text-stone-700 dark:text-stone-300">{prev.title}</span>
        </button>
      )}
      {next && (
        <button
          type="button"
          onClick={() => onNavigate(next.id)}
          className="ml-auto min-w-0 flex-[2] rounded-lg bg-amber-600 px-5 py-4 text-right text-white shadow-sm hover:bg-amber-700"
        >
          <span className="block text-xs opacity-80">Następny rozdział →</span>
          <span className="block truncate font-serif text-lg">{next.title}</span>
        </button>
      )}
    </nav>
  );
}
