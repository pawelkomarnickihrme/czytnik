import { auth } from '@clerk/nextjs/server';
import { deepseek } from '@ai-sdk/deepseek';
import { createUIMessageStreamResponse, streamText, toUIMessageStream, type LanguageModel } from 'ai';
import {
  LANGUAGES,
  MAX_CHAPTER_CHARS,
  isLanguageCode,
  isModelId,
  isTask,
  type ModelId,
  type Task,
} from '@/lib/models';

// Modele DeepSeek idą bezpośrednio do API DeepSeek (własny klucz), gdy jest DEEPSEEK_API_KEY — reszta przez AI Gateway.
const DEEPSEEK_NATIVE: Partial<Record<ModelId, string>> = {
  'deepseek/deepseek-v4-pro': 'deepseek-v4-pro',
  'deepseek/deepseek-v4.1-flash': 'deepseek-flash',
};

function resolveModel(id: ModelId): LanguageModel {
  const native = DEEPSEEK_NATIVE[id];
  return native && process.env.DEEPSEEK_API_KEY ? deepseek(native) : id;
}

// Streszczenie, a tym bardziej tłumaczenie długiego rozdziału potrafi trwać kilka minut.
export const maxDuration = 300;

function translationPrompt(language: string): string {
  return [
    `You are a literary translator. Translate the book chapter into ${language}. If parts of it are already in ${language}, keep them as they are.`,
    'Translate the whole text faithfully and completely — do not summarize, shorten, skip, explain or add anything.',
    'Preserve the style, tone, register and voice of the author; render idioms and wordplay naturally in the target language rather than literally.',
    'Keep the structure exactly: the same paragraphs in the same order, separated by blank lines. Keep dialogue punctuation conventional for the target language.',
    `- The first line ("Chapter title: …") gives the chapter title. Start the output with it translated into ${language} as a "# " markdown heading. If the text itself begins with the same title as a heading, do not repeat it.`,
    '- Keep every other heading (lines starting with "## ") as a "## " markdown heading, translated.',
    'Output only the translated markdown, with no preface, notes or closing remarks.',
  ].join('\n');
}

function summaryPrompt(language: string): string {
  return [
    `You write detailed summaries of book chapters. Write the summary in ${language}, regardless of the source language — the reader does not know the original language.`,
    'Preserve the structure of the chapter:',
    `- The first line ("Chapter title: …") gives the chapter title. Start the output with it translated into ${language} as a "# " markdown heading. If the text itself begins with the same title as a heading, do not treat it as a subsection.`,
    '- If the text contains further subsection headings (lines starting with "## "), keep every one of them, in the original order, as a "## " markdown heading translated into the target language, and summarize that subsection under it.',
    '- If the chapter has no subsection headings, split it into its natural parts (scenes, arguments, time or place changes) and give each part a short descriptive "## " heading in the target language.',
    'Under each heading write one to several paragraphs of flowing prose (not bullet points) covering what happens or what is argued: key events, decisions, dialogue that matters, character motivations, and important details or examples.',
    'Aim for roughly 15–25% of the length of the original; never compress a subsection into a single sentence.',
    'Base the summary only on the provided text. Output only the markdown summary (the translated chapter title, then the summary), with no preface, other titles or closing remarks.',
  ].join('\n');
}

export async function POST(req: Request) {
  // AI kosztuje — tylko dla zalogowanych.
  if (!(await auth()).userId) return Response.json({ error: 'Zaloguj się, aby streszczać i tłumaczyć.' }, { status: 401 });
  const body = await req.json().catch(() => null);
  const { prompt, targetLang, model, task = 'summary', title } = body ?? {};

  if (typeof prompt !== 'string' || !prompt.trim()) {
    return Response.json({ error: 'Brak tekstu rozdziału.' }, { status: 400 });
  }
  if (prompt.length > MAX_CHAPTER_CHARS) {
    return Response.json(
      { error: `Rozdział jest za długi (${prompt.length} znaków, limit ${MAX_CHAPTER_CHARS}).` },
      { status: 413 },
    );
  }
  if (!isLanguageCode(targetLang)) return Response.json({ error: 'Nieobsługiwany język.' }, { status: 400 });
  if (!isModelId(model)) return Response.json({ error: 'Nieobsługiwany model.' }, { status: 400 });
  if (!isTask(task)) return Response.json({ error: 'Nieobsługiwane zadanie.' }, { status: 400 });
  if (typeof title !== 'string' || title.length > 500) {
    return Response.json({ error: 'Brak tytułu rozdziału.' }, { status: 400 });
  }

  const language = LANGUAGES.find((l) => l.code === targetLang)!.name;

  const result = streamText({
    model: resolveModel(model),
    system: (task as Task) === 'translation' ? translationPrompt(language) : summaryPrompt(language),
    prompt: `Chapter title: ${title.replace(/\s+/g, ' ').trim()}\n\n${prompt}`,
    abortSignal: req.signal,
  });

  return createUIMessageStreamResponse({
    stream: toUIMessageStream({
      stream: result.stream,
      onError: (error) => {
        console.error('[process]', error);
        return error instanceof Error ? error.message : 'Błąd modelu AI.';
      },
    }),
  });
}
