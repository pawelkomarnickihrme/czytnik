import JSZip from 'jszip';
import { BookError, makeChapter, normalize, type Block, type Book, type Chapter } from './book';

type TocEntry = { title: string; href: string; depth: number };

type SpineDoc = { path: string; blocks: (Block & { ids: string[] })[] };

const BLOCK_TAGS = new Set([
  'p', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'li', 'pre', 'dt', 'dd',
  'blockquote', 'figcaption', 'div', 'section', 'article', 'td', 'th', 'tr',
]);
const HEADING_TAGS = new Set(['h1', 'h2', 'h3', 'h4', 'h5', 'h6']);
const SKIP_TAGS = new Set(['script', 'style', 'head', 'title', 'svg', 'math']);
const OPS_NS = 'http://www.idpf.org/2007/ops';

type Manifest = Map<string, { href: string; mediaType: string; properties: string }>;
type Package = { zip: JSZip; opf: Document; opfPath: string; manifest: Manifest };

async function openPackage(file: Blob): Promise<Package> {
  let zip: JSZip;
  try {
    zip = await JSZip.loadAsync(file);
  } catch {
    throw new BookError('To nie jest poprawny plik EPUB.');
  }

  const container = await readXml(zip, 'META-INF/container.xml');
  const opfPath = byTag(container, 'rootfile')[0]?.getAttribute('full-path');
  if (!opfPath) throw new BookError('Brak pliku OPF w META-INF/container.xml.');
  const opf = await readXml(zip, opfPath);

  const manifest: Manifest = new Map();
  for (const item of byTag(opf, 'item')) {
    const id = item.getAttribute('id');
    const href = item.getAttribute('href');
    if (!id || !href) continue;
    manifest.set(id, {
      href: resolvePath(opfPath, href),
      mediaType: item.getAttribute('media-type') ?? '',
      properties: item.getAttribute('properties') ?? '',
    });
  }
  return { zip, opf, opfPath, manifest };
}

export async function parseEpub(file: Blob): Promise<Book> {
  const pkg = await openPackage(file);
  const { zip, opf, manifest } = pkg;

  const title = byTag(opf, 'title')[0]?.textContent?.trim() || 'Bez tytułu';
  const author = byTag(opf, 'creator')[0]?.textContent?.trim() || null;
  const language = byTag(opf, 'language')[0]?.textContent?.trim() || null;

  const spinePaths = byTag(opf, 'itemref')
    .map((ref) => manifest.get(ref.getAttribute('idref') ?? '')?.href)
    .filter((p): p is string => !!p);
  if (spinePaths.length === 0) throw new BookError('EPUB nie zawiera żadnych dokumentów w spine.');

  const spineDocs: SpineDoc[] = [];
  for (const path of spinePaths) {
    const raw = await zip.file(path)?.async('string');
    if (raw == null) continue;
    spineDocs.push({ path, blocks: extractBlocks(parseXhtml(raw)) });
  }

  const toc = await readToc(zip, opf, manifest);
  const chapters = toc.length > 0 ? chaptersFromToc(toc, spineDocs) : chaptersFromSpine(spineDocs);
  if (chapters.length === 0) throw new BookError('Nie znaleziono w książce rozdziałów z treścią.');

  return { title, author, language, chapters };
}

// ---------- okładka ----------

export type Cover = {
  /** Pomniejszona okładka jako data URL (JPEG) — mieści się w metadanych biblioteki. */
  src: string;
  /** Średni kolor okładki — z niego barwimy grzbiet na półce. */
  color: string;
};

const COVER_WIDTH = 360;

/** Wyciąga okładkę z EPUB-a i pomniejsza ją; null, gdy książka jej nie ma albo obrazka nie da się odczytać. */
export async function extractCover(file: Blob): Promise<Cover | null> {
  try {
    const pkg = await openPackage(file);
    const path = await findCoverPath(pkg);
    const data = path && (await pkg.zip.file(path)?.async('blob'));
    return data ? await makeCover(data) : null;
  } catch (e) {
    console.warn('[cover]', e);
    return null;
  }
}

async function findCoverPath({ zip, opf, manifest }: Package): Promise<string | null> {
  const items = [...manifest.entries()];
  const isImage = (m: { mediaType: string; href: string }) =>
    m.mediaType.startsWith('image/') || /\.(jpe?g|png|gif|webp)$/i.test(m.href);

  // EPUB3: properties="cover-image"
  const epub3 = items.find(([, m]) => m.properties.split(/\s+/).includes('cover-image'));
  if (epub3) return epub3[1].href;

  // EPUB2: <meta name="cover" content="id-obrazka">
  const metaCover = byTag(opf, 'meta').find((m) => m.getAttribute('name') === 'cover')?.getAttribute('content');
  if (metaCover) {
    const item = manifest.get(metaCover) ?? items.find(([, m]) => m.href.endsWith(metaCover))?.[1];
    if (item && isImage(item)) return item.href;
  }

  // <guide><reference type="cover"> albo strona okładki w manifeście — bierzemy pierwszy obrazek z niej.
  const guideHref = byTag(opf, 'reference').find((r) => r.getAttribute('type') === 'cover')?.getAttribute('href');
  const pages = [
    ...(guideHref ? [guideHref] : []),
    ...items.filter(([id, m]) => /cover/i.test(id + m.href) && /x?html/.test(m.mediaType)).map(([, m]) => m.href),
  ];
  for (const raw of pages) {
    const page = guideHref === raw ? resolveGuide(manifest, raw) : raw;
    const html = page && (await zip.file(page.split('#')[0])?.async('string'));
    if (!html) continue;
    const doc = parseXhtml(html);
    // Okładka bywa zwykłym <img> albo <image> wewnątrz SVG.
    const svgImage = byTag(doc, 'image')[0];
    const img =
      byTag(doc, 'img')[0]?.getAttribute('src') ??
      svgImage?.getAttributeNS('http://www.w3.org/1999/xlink', 'href') ??
      svgImage?.getAttribute('href');
    if (img) return resolvePath(page, img).split('#')[0];
  }

  // Ostatnia deska ratunku: obrazek z „cover” w nazwie.
  const named = items.find(([id, m]) => isImage(m) && /cover/i.test(id + m.href));
  return named?.[1].href ?? null;
}

/** href z <guide> jest względny wobec OPF — dopasowujemy go do już rozwiązanych ścieżek manifestu. */
function resolveGuide(manifest: Manifest, href: string): string | null {
  const path = href.split('#')[0];
  return [...manifest.values()].find((m) => m.href === path || m.href.endsWith(`/${path}`))?.href ?? null;
}

/** Pomniejsza obrazek do rozmiaru półki i wylicza jego średni kolor. */
export async function makeCover(data: Blob): Promise<Cover | null> {
  const bitmap = await createImageBitmap(data);
  try {
    const scale = Math.min(1, COVER_WIDTH / bitmap.width);
    const canvas = document.createElement('canvas');
    canvas.width = Math.round(bitmap.width * scale);
    canvas.height = Math.round(bitmap.height * scale);
    const ctx = canvas.getContext('2d');
    if (!ctx || !canvas.width || !canvas.height) return null;
    ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    const src = canvas.toDataURL('image/jpeg', 0.82);

    const px = document.createElement('canvas');
    px.width = px.height = 1;
    const pctx = px.getContext('2d')!;
    pctx.drawImage(canvas, 0, 0, 1, 1);
    const [r, g, b] = pctx.getImageData(0, 0, 1, 1).data;
    const color = `#${[r, g, b].map((v) => v.toString(16).padStart(2, '0')).join('')}`;
    return { src, color };
  } finally {
    bitmap.close();
  }
}

// ---------- spis treści ----------

async function readToc(zip: JSZip, opf: Document, manifest: Manifest): Promise<TocEntry[]> {
  // EPUB3: dokument nawigacji
  const nav = [...manifest.values()].find((m) => m.properties.split(/\s+/).includes('nav'));
  if (nav) {
    const raw = await zip.file(nav.href)?.async('string');
    if (raw) {
      const doc = parseXhtml(raw);
      const navs = byTag(doc, 'nav');
      const tocNav =
        navs.find((n) => (n.getAttributeNS(OPS_NS, 'type') ?? n.getAttribute('epub:type')) === 'toc') ??
        navs[0];
      const list = tocNav && childrenByTag(tocNav, 'ol')[0];
      if (list) {
        const entries: TocEntry[] = [];
        walkNavList(list, 0, nav.href, entries);
        if (entries.length > 0) return entries;
      }
    }
  }

  // EPUB2: toc.ncx
  const ncxId = byTag(opf, 'spine')[0]?.getAttribute('toc');
  const ncx =
    (ncxId && manifest.get(ncxId)) ||
    [...manifest.values()].find((m) => m.mediaType === 'application/x-dtbncx+xml');
  if (ncx) {
    const raw = await zip.file(ncx.href)?.async('string');
    if (raw) {
      const doc = new DOMParser().parseFromString(raw, 'application/xml');
      const navMap = byTag(doc, 'navMap')[0];
      if (navMap) {
        const entries: TocEntry[] = [];
        walkNavPoints(navMap, 0, ncx.href, entries);
        return entries;
      }
    }
  }
  return [];
}

function walkNavList(ol: Element, depth: number, base: string, out: TocEntry[]) {
  for (const li of childrenByTag(ol, 'li')) {
    const a = childrenByTag(li, 'a')[0];
    const href = a?.getAttribute('href');
    if (a && href) out.push({ title: normalize(a.textContent ?? ''), href: resolvePath(base, href), depth });
    const nested = childrenByTag(li, 'ol')[0];
    if (nested) walkNavList(nested, depth + 1, base, out);
  }
}

function walkNavPoints(parent: Element, depth: number, base: string, out: TocEntry[]) {
  for (const point of childrenByTag(parent, 'navPoint')) {
    const label = byTag(point, 'text')[0]?.textContent ?? '';
    const src = childrenByTag(point, 'content')[0]?.getAttribute('src');
    if (src) out.push({ title: normalize(label), href: resolvePath(base, src), depth });
    walkNavPoints(point, depth + 1, base, out);
  }
}

// ---------- budowanie rozdziałów ----------

type Position = { spine: number; block: number };

/**
 * Rozdział trwa od swojej pozycji w spine do pozycji następnej pozycji spisu treści,
 * więc obsługujemy zarówno rozdziały rozbite na kilka plików, jak i wiele rozdziałów w jednym pliku (#kotwice).
 */
function chaptersFromToc(toc: TocEntry[], docs: SpineDoc[]): Chapter[] {
  const located = toc
    .map((entry, order) => ({ entry, order, pos: locate(entry.href, docs) }))
    .filter((e): e is { entry: TocEntry; order: number; pos: Position } => e.pos !== null)
    .sort((a, b) => a.pos.spine - b.pos.spine || a.pos.block - b.pos.block || a.order - b.order);

  const chapters: Chapter[] = [];
  located.forEach(({ entry, pos }, i) => {
    const end = located[i + 1]?.pos ?? { spine: docs.length, block: 0 };
    const blocks = sliceBlocks(docs, pos, end);
    const chapter = makeChapter(`c${i}`, entry.title, entry.depth, blocks);
    if (chapter) chapters.push(chapter);
  });
  return chapters;
}

function chaptersFromSpine(docs: SpineDoc[]): Chapter[] {
  const chapters: Chapter[] = [];
  docs.forEach((doc, i) => {
    const heading = doc.blocks.find((b) => b.kind === 'heading')?.text;
    const chapter = makeChapter(`s${i}`, heading ?? `Część ${i + 1}`, 0, doc.blocks);
    if (chapter) chapters.push(chapter);
  });
  return chapters;
}

function locate(href: string, docs: SpineDoc[]): Position | null {
  const [path, fragment] = href.split('#');
  const spine = docs.findIndex((d) => d.path === path);
  if (spine === -1) return null;
  if (!fragment) return { spine, block: 0 };
  const id = decodeURIComponent(fragment);
  const block = docs[spine].blocks.findIndex((b) => b.ids.includes(id));
  return { spine, block: block === -1 ? 0 : block };
}

function sliceBlocks(docs: SpineDoc[], start: Position, end: Position): Block[] {
  const out: Block[] = [];
  for (let s = start.spine; s <= Math.min(end.spine, docs.length - 1); s++) {
    const from = s === start.spine ? start.block : 0;
    const to = s === end.spine ? end.block : docs[s].blocks.length;
    for (const { kind, text } of docs[s].blocks.slice(from, to)) out.push({ kind, text });
  }
  return out;
}

// ---------- ekstrakcja tekstu z XHTML ----------

function extractBlocks(doc: Document): (Block & { ids: string[] })[] {
  const blocks: (Block & { ids: string[] })[] = [];
  let pendingIds: string[] = [];
  let loose = '';

  const emit = (kind: Block['kind'], text: string, ids: string[]) => {
    const clean = text.replace(/[ \t ]+/g, ' ').replace(/ *\n */g, '\n').trim();
    if (!clean) {
      pendingIds.push(...ids);
      return;
    }
    blocks.push({ kind, text: clean, ids: [...pendingIds, ...ids] });
    pendingIds = [];
  };
  const flushLoose = () => {
    if (loose.trim()) emit('paragraph', loose, []);
    loose = '';
  };

  const walk = (node: Node) => {
    if (node.nodeType === Node.TEXT_NODE) {
      loose += node.textContent ?? '';
      return;
    }
    if (node.nodeType !== Node.ELEMENT_NODE) return;
    const el = node as Element;
    const tag = el.localName.toLowerCase();
    if (SKIP_TAGS.has(tag)) return;
    if (tag === 'br') {
      loose += '\n';
      return;
    }

    if (BLOCK_TAGS.has(tag)) {
      flushLoose();
      const leaf = ![...el.querySelectorAll('*')].some((d) => BLOCK_TAGS.has(d.localName.toLowerCase()));
      if (leaf || HEADING_TAGS.has(tag)) {
        const ids = [el, ...el.querySelectorAll('[id]')].map((e) => e.getAttribute('id')).filter((x): x is string => !!x);
        emit(HEADING_TAGS.has(tag) ? 'heading' : 'paragraph', inlineText(el), ids);
        return;
      }
    }

    const id = el.getAttribute('id');
    if (id) pendingIds.push(id);
    el.childNodes.forEach(walk);
    if (BLOCK_TAGS.has(tag)) flushLoose();
  };

  const body = byTag(doc, 'body')[0] ?? doc.documentElement;
  body.childNodes.forEach(walk);
  flushLoose();
  return blocks;
}

function inlineText(el: Element): string {
  let out = '';
  el.childNodes.forEach((n) => {
    if (n.nodeType === Node.TEXT_NODE) out += n.textContent ?? '';
    else if (n.nodeType === Node.ELEMENT_NODE) {
      const tag = (n as Element).localName.toLowerCase();
      if (tag === 'br') out += '\n';
      else if (tag === 'img') out += dropCap(n as Element);
      else if (!SKIP_TAGS.has(tag)) out += inlineText(n as Element);
    }
  });
  return out.replace(/\s*\n\s*/g, '\n').replace(/[ \t\r]+/g, ' ');
}

// ---------- narzędzia ----------

async function readXml(zip: JSZip, path: string): Promise<Document> {
  const raw = await zip.file(path)?.async('string');
  if (raw == null) throw new BookError(`Brak pliku ${path} w archiwum EPUB.`);
  const doc = new DOMParser().parseFromString(raw, 'application/xml');
  if (doc.getElementsByTagName('parsererror').length > 0) throw new BookError(`Uszkodzony plik ${path}.`);
  return doc;
}

/** XHTML parsujemy ściśle, a przy błędach składni (częste w EPUB-ach) wracamy do parsera HTML. */
function parseXhtml(raw: string): Document {
  const doc = new DOMParser().parseFromString(raw, 'application/xhtml+xml');
  if (doc.getElementsByTagName('parsererror').length === 0) return doc;
  return new DOMParser().parseFromString(raw, 'text/html');
}

function byTag(root: Document | Element, localName: string): Element[] {
  return [...root.getElementsByTagNameNS('*', localName)];
}

function childrenByTag(el: Element, localName: string): Element[] {
  return [...el.children].filter((c) => c.localName === localName);
}

/** Rozwiązuje href względem pliku `base` do ścieżki w archiwum (z zachowaniem #fragmentu). */
function resolvePath(base: string, href: string): string {
  const url = new URL(href, `http://epub/${base}`);
  return decodeURIComponent(url.pathname.slice(1)) + url.hash;
}

/** Inicjały w EPUB-ach bywają obrazkami z literą w `alt` — bez tego tekst zaczynałby się od „R. BENNET”. */
function dropCap(img: Element): string {
  const alt = img.getAttribute('alt')?.trim() ?? '';
  return /^\p{L}$/u.test(alt) ? alt : '';
}
