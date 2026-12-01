import { type Book } from './book';
import { parseEpub } from './epub';

/** Wartość atrybutu `accept` dla wyboru pliku. */
export const ACCEPT = '.epub,application/epub+zip';

export async function parseBook(file: File): Promise<Book> {
  return parseEpub(file);
}
