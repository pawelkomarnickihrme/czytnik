// Okładka z katalogu Open Library — dla książek, których plik EPUB nie ma okładki albo nie mamy już oryginału.
// Do katalogu trafia wyłącznie tytuł i autor.
import { makeCover, type Cover } from './epub';

const fold = (s: string) =>
  s
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/ł/gi, 'l')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();

type Doc = { title?: string; author_name?: string[]; cover_i?: number };

export async function lookupCover(title: string, author: string | null): Promise<Cover | null> {
  try {
    // Podtytuły po dwukropku rzadko są w katalogu zapisane tak samo jak w pliku.
    const main = title.split(/[:(]/)[0].trim();
    if (main.length < 3) return null;
    const params = new URLSearchParams({ title: main, limit: '10', fields: 'title,author_name,cover_i' });
    const known = author && !/^(unknown|nieznany|anonim)/i.test(author) ? author : null;
    if (known) params.set('author', known);
    const res = await fetch(`https://openlibrary.org/search.json?${params}`);
    if (!res.ok) return null;
    const docs: Doc[] = (await res.json()).docs ?? [];
    const wanted = fold(main);
    // Tylko trafienia o zgodnym tytule — cudza okładka jest gorsza niż brak okładki.
    const hit = docs.find((d) => {
      if (!d.cover_i || !d.title) return false;
      const got = fold(d.title);
      return got === wanted || got.startsWith(`${wanted} `) || wanted.startsWith(`${got} `);
    });
    if (!hit) return null;
    const img = await fetch(`https://covers.openlibrary.org/b/id/${hit.cover_i}-L.jpg?default=false`);
    if (!img.ok) return null;
    return await makeCover(await img.blob());
  } catch (e) {
    console.warn('[cover]', e);
    return null;
  }
}
