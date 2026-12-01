// Wspólny model książki — parser EPUB sprowadza do niego plik, a reszta aplikacji nie zna formatu.

export type Block = { kind: 'heading' | 'paragraph'; text: string };

export type Chapter = {
  id: string;
  title: string;
  depth: number;
  blocks: Block[];
  /** Treść w formie markdown (nagłówki jako `##`), wysyłana do modelu. */
  text: string;
  charCount: number;
};

export type Book = {
  title: string;
  author: string | null;
  /** Kod języka z metadanych (np. "pl") — potrzebny do poprawnego dzielenia wyrazów. Brak w starszych zapisach. */
  language?: string | null;
  chapters: Chapter[];
};

/** Błąd z komunikatem przeznaczonym dla czytelnika. */
export class BookError extends Error {}

export function makeChapter(id: string, title: string, depth: number, blocks: Block[]): Chapter | null {
  const text = blocks.map((b) => (b.kind === 'heading' ? `## ${b.text}` : b.text)).join('\n\n');
  if (!blocks.some((b) => b.kind === 'paragraph')) return null;
  return { id, title: title || 'Bez tytułu', depth, blocks, text, charCount: text.length };
}

export function normalize(s: string): string {
  return s.replace(/\s+/g, ' ').trim();
}
