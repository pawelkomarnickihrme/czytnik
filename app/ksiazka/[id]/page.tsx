import { Reader } from '@/components/Reader';

// Każda książka ma własny adres; czytnik sam odczytuje id ze ścieżki i otwiera książkę z biblioteki.
export default function BookPage() {
  return <Reader />;
}
