'use client';

import { useEffect, useRef } from 'react';
import type { Chapter } from '@/lib/book';

type Props = {
  chapters: Chapter[];
  selectedId: string | null;
  doneIds: Set<string>;
  onSelect: (id: string) => void;
};

export function ChapterList({ chapters, selectedId, doneIds, onSelect }: Props) {
  // Przy przejściu „Następny rozdział” aktywna pozycja może być poza widokiem spisu.
  const navRef = useRef<HTMLElement>(null);
  useEffect(() => {
    navRef.current?.querySelector('[aria-current="true"]')?.scrollIntoView({ block: 'nearest' });
  }, [selectedId]);

  return (
    <nav ref={navRef} aria-label="Rozdziały">
      <ol className="space-y-0.5">
        {chapters.map((chapter, i) => {
          const active = chapter.id === selectedId;
          return (
            <li key={chapter.id}>
              <button
                type="button"
                onClick={() => onSelect(chapter.id)}
                aria-current={active ? 'true' : undefined}
                style={{ paddingLeft: `${0.75 + chapter.depth * 0.875}rem` }}
                className={`flex w-full items-baseline gap-2 rounded-md py-2 pr-3 text-left text-sm transition-colors ${
                  active
                    ? 'bg-amber-100 text-stone-900 dark:bg-amber-900/40 dark:text-amber-50'
                    : 'text-stone-700 hover:bg-stone-200/60 dark:text-stone-300 dark:hover:bg-stone-800'
                }`}
              >
                <span className="w-6 shrink-0 text-right tabular-nums text-stone-400">{i + 1}.</span>
                <span className="min-w-0 flex-1 truncate" title={chapter.title}>
                  {chapter.title}
                </span>
                {doneIds.has(chapter.id) && (
                  <span className="text-amber-600" title="Ma wynik AI" aria-label="Ma wynik AI">
                    ●
                  </span>
                )}
                <span className="shrink-0 text-xs tabular-nums text-stone-400">{formatLength(chapter.charCount)}</span>
              </button>
            </li>
          );
        })}
      </ol>
    </nav>
  );
}

function formatLength(chars: number): string {
  return chars >= 1000 ? `${Math.round(chars / 1000)}k` : `${chars}`;
}
