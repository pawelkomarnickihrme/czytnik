'use client';

import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { BookMeta } from '@/lib/library';

/** Pozycja biblioteki: `local` — treść jest na tym urządzeniu, `cloud` — oryginał jest w chmurze. */
export type LibraryEntry = Pick<BookMeta, 'id' | 'title' | 'author' | 'chapterCount' | 'openedAt' | 'position' | 'cover'> & {
  local: boolean;
  cloud: boolean;
};

type Props = {
  books: LibraryEntry[];
  /** Czy biblioteka jest już wczytana — wcześniej nie pokazujemy pustej półki. */
  ready: boolean;
  /** Zawartość pustej półki (zaproszenie do dodania pierwszej książki). */
  empty: React.ReactNode;
  onOpen: (id: string) => void;
  onDelete: (id: string) => void;
};

/** Okładki nie mamy, więc kolory grzbietu wynikają z identyfikatora — ta sama książka zawsze wygląda tak samo. */
const PALETTE: { bg: string; fg: string; band: string }[] = [
  { bg: '#1f3a5f', fg: '#f3ead8', band: '#d9a441' },
  { bg: '#7a2e2e', fg: '#f6eadf', band: '#e8c07a' },
  { bg: '#2f4f3a', fg: '#efe8d6', band: '#c9b37e' },
  { bg: '#e9dfc8', fg: '#2a2a2a', band: '#b4442f' },
  { bg: '#3b2f4a', fg: '#efe6f3', band: '#d08b5b' },
  { bg: '#c46a2b', fg: '#fff4e6', band: '#2b2b2b' },
  { bg: '#1c1c1c', fg: '#f0e6d2', band: '#c23b22' },
  { bg: '#5b7a8c', fg: '#f7f3ea', band: '#22313a' },
  { bg: '#8c7a3e', fg: '#fbf6e8', band: '#2e2a1f' },
];

function hash(s: string) {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619);
  return h >>> 0;
}

/** Kolory grzbietu: z okładki (jej średni kolor), a bez okładki — z palety wg identyfikatora. */
function look(book: LibraryEntry, aspect: number | undefined) {
  const h = hash(book.id);
  // Okładka ma szerokość 0.68 wysokości półki — wysokość książki dobieramy do proporcji obrazka, żeby go nie przycinać.
  const hh = aspect ? clamp(0.68 / aspect, 0.8, 1) : 0.84 + ((h >>> 8) % 15) / 100;
  const color = book.cover?.color;
  if (!color) return { ...PALETTE[h % PALETTE.length], hh };
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(color.slice(i, i + 2), 16));
  const light = 0.2126 * r + 0.7152 * g + 0.0722 * b > 150;
  const fg = light ? '#1f1f1f' : '#f5efe2';
  return { bg: color, fg, band: fg, hh };
}

/** Polska odmiana: 1 rozdział, 2–4 rozdziały, 5+ rozdziałów (ale 12–14 rozdziałów). */
function chapters(n: number) {
  const few = n % 10 >= 2 && n % 10 <= 4 && !(n % 100 >= 12 && n % 100 <= 14);
  return `${n} ${n === 1 ? 'rozdział' : few ? 'rozdziały' : 'rozdziałów'}`;
}

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));

/**
 * Półka z książkami w 3D: grzbiety stoją obok siebie, a ta na środku obraca się okładką do czytelnika.
 * Pozycja półki (`pos`) jest ciągła — przeciąganie, kółko i strzałki zmieniają cel (`target`), a pętla
 * animacji dociąga do niego pozycję i ustawia transformacje bezpośrednio w DOM (bez renderów Reacta).
 */
export function Library({ books, ready, empty, onOpen, onDelete }: Props) {
  // Biblioteka wczytuje się asynchronicznie — półka (i jej pomiary/gesty) pojawia się dopiero, gdy są książki.
  const hasBooks = books.length > 0;
  const [current, setCurrent] = useState(0);
  // Usuwanie wymaga drugiego kliknięcia — kasuje też zapisane streszczenia.
  const [confirmId, setConfirmId] = useState<string | null>(null);
  // Proporcje okładek (szerokość / wysokość), znane po wczytaniu obrazka.
  const [aspects, setAspects] = useState<Record<string, number>>({});

  const stageRef = useRef<HTMLDivElement>(null);
  const tapesRef = useRef<(HTMLDivElement | null)[]>([]);
  const st = useRef({
    pos: 0,
    target: 0,
    dragging: false,
    frame: 0,
    reduced: false,
    // geometria liczona przy zmianie rozmiaru
    width: 0,
    step: 0,
    push: 0,
    depth: 0,
  });
  const countRef = useRef(books.length);
  const onOpenRef = useRef(onOpen);
  useLayoutEffect(() => {
    countRef.current = books.length;
    onOpenRef.current = onOpen;
  });

  const layout = useCallback(() => {
    const stage = stageRef.current;
    if (!stage) return;
    const s = st.current;
    const width = stage.clientWidth;
    const narrow = width < 720;
    const height = Math.min(narrow ? 268 : 330, stage.clientHeight);
    const spine = narrow ? 31 : 44;
    const gap = narrow ? 2 : 3;
    s.width = width;
    s.step = spine + gap;
    s.depth = Math.round(height * 0.68);
    // Odsunięcie sąsiadów, żeby zrobić miejsce na otwartą okładkę.
    s.push = s.depth / 2 - spine / 2 + (narrow ? 10 : 22);
    stage.style.setProperty('--h', `${height}px`);
    stage.style.setProperty('--ws', `${spine}px`);
    stage.style.setProperty('--dd', `${s.depth}px`);
  }, []);

  const paint = useCallback(() => {
    const s = st.current;
    tapesRef.current.forEach((el, i) => {
      if (!el) return;
      const a = i - s.pos;
      const o = Math.abs(a);
      const c = Math.max(0, 1 - o);
      const open = c * c * (3 - 2 * c); // smoothstep: 1 dla książki na środku, 0 dla pozostałych
      const x = a * s.step + Math.sign(a) * s.push * Math.min(1, o);
      const hidden = Math.abs(x) > s.width / 2 + s.depth;
      el.style.visibility = hidden ? 'hidden' : 'visible';
      if (hidden) return;
      el.style.transform =
        `translate3d(${x.toFixed(2)}px,${(-8 * open).toFixed(2)}px,${(64 * open).toFixed(2)}px) ` +
        `rotateZ(${(-4.5 * open).toFixed(3)}deg) rotateY(${(-90 * open).toFixed(3)}deg)`;
      el.style.zIndex = String(100 - Math.round(o * 4));
      el.style.setProperty('--shade', (0.5 * (1 - open)).toFixed(3));
      el.style.setProperty('--sshade', (0.55 * open).toFixed(3));
      el.classList.toggle('is-open', o < 0.5);
    });
  }, []);

  const tick = useCallback(() => {
    const s = st.current;
    const frame = () => {
      if (!s.dragging) {
        const d = s.target - s.pos;
        s.pos += s.reduced ? d : d * 0.16;
        if (Math.abs(d) < 8e-4) s.pos = s.target;
      }
      paint();
      setCurrent(clamp(Math.round(s.pos), 0, Math.max(0, countRef.current - 1)));
      s.frame = s.dragging || s.pos !== s.target ? requestAnimationFrame(frame) : 0;
    };
    frame();
  }, [paint]);

  const kick = useCallback(() => {
    const s = st.current;
    if (!s.frame) s.frame = requestAnimationFrame(tick);
  }, [tick]);

  const goTo = useCallback(
    (i: number) => {
      st.current.target = clamp(Math.round(i), 0, Math.max(0, countRef.current - 1));
      kick();
    },
    [kick],
  );

  useLayoutEffect(() => {
    const s = st.current;
    s.reduced = matchMedia('(prefers-reduced-motion: reduce)').matches;
    layout();
    paint();
    let timer = 0;
    const onResize = () => {
      clearTimeout(timer);
      timer = window.setTimeout(() => {
        layout();
        paint();
      }, 120);
    };
    window.addEventListener('resize', onResize);
    return () => {
      window.removeEventListener('resize', onResize);
      clearTimeout(timer);
      cancelAnimationFrame(s.frame);
      s.frame = 0;
    };
  }, [layout, paint, hasBooks]);

  // Po dodaniu/usunięciu książki: utrzymaj pozycję w zakresie i przerysuj nowe grzbiety.
  useLayoutEffect(() => {
    const s = st.current;
    const max = Math.max(0, books.length - 1);
    if (s.target > max || s.pos > max) {
      s.target = max;
      kick();
    }
    paint();
  }, [books, kick, paint]);

  // Gesty: przeciąganie w poziomie z bezwładnością, klik w grzbiet centruje, klik w okładkę otwiera.
  useEffect(() => {
    const stage = stageRef.current;
    if (!stage) return;
    const s = st.current;
    let down = false;
    let axis: '' | 'h' | 'v' = '';
    let x0 = 0, y0 = 0, lastX = 0, lastT = 0, startPos = 0, velocity = 0;

    const onDown = (e: PointerEvent) => {
      if (e.button !== 0) return;
      down = true;
      axis = '';
      x0 = lastX = e.clientX;
      y0 = e.clientY;
      lastT = performance.now();
      startPos = s.pos;
      velocity = 0;
    };
    const onMove = (e: PointerEvent) => {
      if (!down) return;
      const dx = e.clientX - x0;
      const dy = e.clientY - y0;
      if (!axis) {
        if (Math.abs(dy) > 8 && Math.abs(dy) > Math.abs(dx)) {
          axis = 'v';
          down = false;
          return;
        }
        if (Math.abs(dx) <= 6) return;
        axis = 'h';
        s.dragging = true;
        startPos = s.pos;
        try {
          stage.setPointerCapture(e.pointerId);
        } catch {}
        kick();
      }
      const now = performance.now();
      const max = Math.max(0, countRef.current - 1);
      const raw = startPos - dx / s.step;
      // Opór na końcach półki.
      s.pos = raw < 0 ? raw / 3 : raw > max ? max + (raw - max) / 3 : raw;
      velocity = (e.clientX - lastX) / Math.max(1, now - lastT);
      lastX = e.clientX;
      lastT = now;
    };
    const onUp = (e: PointerEvent) => {
      if (!down) return;
      down = false;
      if (axis === 'h') {
        s.dragging = false;
        goTo(s.pos - (velocity * 260) / s.step);
        return;
      }
      if (Math.abs(e.clientY - y0) > 8 || Math.abs(e.clientX - x0) > 6) return;
      const hit = (el: Element | null | undefined) => {
        if (!el) return false;
        const r = el.getBoundingClientRect();
        return e.clientX >= r.left && e.clientX <= r.right && e.clientY >= r.top && e.clientY <= r.bottom;
      };
      const centered = Math.round(s.target);
      const open = tapesRef.current[centered];
      if (open && hit(open.querySelector('.shelf-cv'))) {
        const id = open.dataset.id;
        if (id) onOpenRef.current(id);
        return;
      }
      const spine = tapesRef.current.findIndex((el) => el && el.style.visibility !== 'hidden' && hit(el.querySelector('.shelf-sp')));
      if (spine >= 0) goTo(spine);
    };
    const onCancel = () => {
      down = false;
      if (s.dragging) {
        s.dragging = false;
        goTo(s.pos);
      }
    };
    let wheelTimer = 0;
    const onWheel = (e: WheelEvent) => {
      if (Math.abs(e.deltaX) <= Math.abs(e.deltaY)) return;
      e.preventDefault();
      const max = Math.max(0, countRef.current - 1);
      s.pos = clamp(s.pos + e.deltaX / s.step, -0.3, max + 0.3);
      s.target = s.pos;
      clearTimeout(wheelTimer);
      wheelTimer = window.setTimeout(() => goTo(s.pos), 90);
      kick();
    };
    // Lekka paralaksa: perspektywa podąża za kursorem.
    const fine = !s.reduced && matchMedia('(hover: hover) and (pointer: fine)').matches;
    const onHover = (e: PointerEvent) => {
      const r = stage.getBoundingClientRect();
      const nx = (e.clientX - r.left) / r.width - 0.5;
      const ny = (e.clientY - r.top) / r.height - 0.5;
      stage.style.perspectiveOrigin = `${(50 - nx * 18).toFixed(1)}% ${(18 - ny * 16).toFixed(1)}%`;
      stage.classList.toggle('shelf-pointer', !!(e.target as Element).closest?.('.shelf-tape.is-open'));
    };
    const onLeave = () => {
      stage.style.perspectiveOrigin = '';
      stage.classList.remove('shelf-pointer');
    };

    stage.addEventListener('pointerdown', onDown);
    stage.addEventListener('pointermove', onMove);
    stage.addEventListener('pointerup', onUp);
    stage.addEventListener('pointercancel', onCancel);
    stage.addEventListener('wheel', onWheel, { passive: false });
    if (fine) {
      stage.addEventListener('pointermove', onHover);
      stage.addEventListener('pointerleave', onLeave);
    }
    return () => {
      stage.removeEventListener('pointerdown', onDown);
      stage.removeEventListener('pointermove', onMove);
      stage.removeEventListener('pointerup', onUp);
      stage.removeEventListener('pointercancel', onCancel);
      stage.removeEventListener('wheel', onWheel);
      stage.removeEventListener('pointermove', onHover);
      stage.removeEventListener('pointerleave', onLeave);
      clearTimeout(wheelTimer);
    };
  }, [goTo, kick, hasBooks]);

  if (books.length === 0) {
    return (
      <section aria-label="Twoja biblioteka" className="w-full">
        <div className="alcove">
          <div className="alcove-empty">{ready && empty}</div>
          <div className="alcove-plank" />
        </div>
      </section>
    );
  }

  const book = books[clamp(current, 0, books.length - 1)];
  const arrow =
    'grid size-11 shrink-0 place-items-center rounded-full border border-stone-300 text-lg text-stone-700 transition-colors hover:bg-stone-200/70 disabled:opacity-25 dark:border-stone-700 dark:text-stone-300 dark:hover:bg-stone-800';

  return (
    <section aria-labelledby="library-heading" className="flex w-full flex-col items-center">
      <h2 id="library-heading" className="sr-only">
        Twoja biblioteka
      </h2>

      <div className="alcove">
        <div
          ref={stageRef}
          className="shelf-stage"
          tabIndex={0}
          role="listbox"
          aria-label="Półka z książkami — przewiń w bok, żeby wybrać"
          aria-activedescendant={`shelf-${book.id}`}
          onKeyDown={(e) => {
            if (e.key === 'ArrowRight') {
              e.preventDefault();
              goTo(st.current.target + 1);
            } else if (e.key === 'ArrowLeft') {
              e.preventDefault();
              goTo(st.current.target - 1);
            } else if (e.key === 'Enter') {
              onOpen(book.id);
            }
          }}
        >
          {books.map((b, i) => {
            const { bg, fg, band, hh } = look(b, aspects[b.id]);
            return (
              <div
                key={b.id}
                id={`shelf-${b.id}`}
                role="option"
                aria-selected={i === current}
                aria-label={`${b.title}${b.author ? `, ${b.author}` : ''}`}
                data-id={b.id}
                ref={(el) => {
                  tapesRef.current[i] = el;
                }}
                className="shelf-tape"
                style={{ '--bg': bg, '--fg': fg, '--band': band, '--hh': hh } as React.CSSProperties}
              >
                <div className="shelf-face shelf-sp">
                  <i className="shelf-band" />
                  <span className="shelf-st">{b.title}</span>
                  {b.author && <span className="shelf-au">{b.author}</span>}
                </div>
                <div className="shelf-face shelf-bk" />
                <div className="shelf-face shelf-tp" />
                <div className="shelf-face shelf-cv">
                  {b.cover ? (
                    // eslint-disable-next-line @next/next/no-img-element -- data URL z IndexedDB, next/image nic tu nie da
                    <img
                      src={b.cover.src}
                      alt=""
                      draggable={false}
                      className="shelf-img"
                      onLoad={(e) => {
                        const { naturalWidth: w, naturalHeight: h } = e.currentTarget;
                        if (w && h) setAspects((prev) => (prev[b.id] ? prev : { ...prev, [b.id]: w / h }));
                      }}
                    />
                  ) : (
                    <span className="shelf-plain">
                      <span className="shelf-pt">{b.title}</span>
                      {b.author && <span className="shelf-pa">{b.author}</span>}
                    </span>
                  )}
                  <span className="shelf-shade" />
                </div>
              </div>
            );
          })}
        </div>
        <div className="alcove-plank" />
      </div>

      <div className="flex w-full max-w-2xl items-start gap-3 px-4 pt-8 sm:gap-6">
        <button
          type="button"
          aria-label="Poprzednia książka"
          disabled={current === 0}
          onClick={() => goTo(st.current.target - 1)}
          className={arrow}
        >
          ←
        </button>
        <div key={book.id} className="shelf-cap min-w-0 flex-1 text-center">
          <p className="line-clamp-3 font-serif text-3xl leading-[1.12] font-semibold tracking-tight text-balance sm:text-4xl">
            {book.title}
          </p>
          {book.author && <p className="pt-2 font-serif text-lg text-stone-600 italic dark:text-stone-400">{book.author}</p>}
          <p className="pt-3 text-sm text-stone-600 dark:text-stone-400">
            {book.position ? (
              <>
                Skończyłeś na: <span className="text-stone-900 dark:text-stone-200">{book.position.chapterTitle}</span>
              </>
            ) : (
              <>Jeszcze nie zaczęta, {chapters(book.chapterCount)}</>
            )}
          </p>
          <p className="pt-1 text-xs text-stone-500">
            Książka {current + 1} z {books.length}
            {!book.cloud && ', zapisana tylko na tym urządzeniu'}
            {!book.local && ', pobierze się z chmury przy otwarciu'}
          </p>
        </div>
        <button
          type="button"
          aria-label="Następna książka"
          disabled={current === books.length - 1}
          onClick={() => goTo(st.current.target + 1)}
          className={arrow}
        >
          →
        </button>
      </div>

      <div className="flex items-center gap-2 pt-6">
        <button
          type="button"
          onClick={() => onOpen(book.id)}
          className="rounded-full bg-amber-600 px-6 py-2.5 text-sm font-semibold text-white shadow-sm transition-colors hover:bg-amber-700 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-amber-600"
        >
          {book.position ? 'Czytaj dalej' : book.local ? 'Zacznij czytać' : 'Pobierz i czytaj'}
        </button>
        <button
          type="button"
          onClick={() => (confirmId === book.id ? onDelete(book.id) : setConfirmId(book.id))}
          onBlur={() => setConfirmId(null)}
          className={`rounded-full px-4 py-2.5 text-sm transition-colors ${
            confirmId === book.id
              ? 'bg-red-600 font-semibold text-white hover:bg-red-700'
              : 'text-stone-500 hover:bg-stone-200/70 hover:text-stone-800 dark:hover:bg-stone-800 dark:hover:text-stone-200'
          }`}
        >
          {confirmId === book.id ? 'Na pewno usunąć?' : 'Usuń z półki'}
        </button>
      </div>
    </section>
  );
}
