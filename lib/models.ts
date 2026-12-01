// Allowlista współdzielona przez UI i route handler. ID modeli w formacie AI Gateway: "provider/model".
// Ceny w USD za 1M tokenów (wejście / wyjście) wg https://ai-gateway.vercel.sh/v1/models, stan na 2026-10-20.
export const MODELS = [
  { id: 'anthropic/claude-fable-5.1', label: 'Claude Fable 5.1', provider: 'Anthropic', input: 10, output: 50 },
  { id: 'anthropic/claude-opus-5.5', label: 'Claude Opus 5.5', provider: 'Anthropic', input: 4, output: 20 },
  { id: 'anthropic/claude-sonnet-5.5', label: 'Claude Sonnet 5.5', provider: 'Anthropic', input: 2, output: 10 },
  { id: 'anthropic/claude-haiku-5.5', label: 'Claude Haiku 5.5', provider: 'Anthropic', input: 0.1, output: 0.5 },
  { id: 'openai/gpt-5.5', label: 'GPT-5.5', provider: 'OpenAI', input: 5, output: 30 },
  { id: 'openai/gpt-6.1-sol', label: 'GPT-6.1 Sol', provider: 'OpenAI', input: 2, output: 10 },
  { id: 'openai/gpt-6-luna', label: 'GPT-6 Luna', provider: 'OpenAI', input: 0.1, output: 0.5 },
  { id: 'google/gemini-4-argon', label: 'Gemini 4 Argon', provider: 'Google', input: 2, output: 10 },
  { id: 'google/gemini-3.8-flash', label: 'Gemini 3.8 Flash', provider: 'Google', input: 0.75, output: 3.75 },
  { id: 'google/gemini-3.5-flash-lite', label: 'Gemini 3.5 Flash Lite', provider: 'Google', input: 0.3, output: 2.5 },
  { id: 'moonshotai/kimi-k3', label: 'Kimi K3', provider: 'Inne', input: 3, output: 15 },
  { id: 'spacexai/grok-4.7', label: 'Grok 4.7', provider: 'Inne', input: 2, output: 6 },
  { id: 'alibaba/qwen3.8-max', label: 'Qwen 3.8 Max', provider: 'Inne', input: 2, output: 6 },
  { id: 'mistral/mistral-large-4', label: 'Mistral Large 4', provider: 'Inne', input: 0.68, output: 2.09 },
  { id: 'deepseek/deepseek-v4-pro', label: 'DeepSeek V4 Pro', provider: 'Inne', input: 0.66, output: 1.98 },
  { id: 'deepseek/deepseek-v4.1-flash', label: 'DeepSeek V4.1 Flash', provider: 'Inne', input: 0.075, output: 0.3 },
] as const;

export type Model = (typeof MODELS)[number];

/** Co model robi z rozdziałem. */
export const TASKS = ['summary', 'translation'] as const;
export type Task = (typeof TASKS)[number];

export function isTask(value: unknown): value is Task {
  return TASKS.includes(value as Task);
}

/** Długość wyniku względem oryginału — streszczenie ~20% (tak prosi prompt), tłumaczenie ~110% (języki docelowe bywają dłuższe). */
const OUTPUT_RATIO: Record<Task, number> = { summary: 0.2, translation: 1.1 };

/**
 * Przybliżony koszt w USD. Zakładamy ~3,5 znaku na token (tekst europejski).
 */
export function estimateCost(model: Model, chars: number, task: Task = 'summary'): number {
  const inputTokens = chars / 3.5 + 400;
  const outputTokens = (chars * OUTPUT_RATIO[task]) / 3.5;
  return (inputTokens * model.input + outputTokens * model.output) / 1_000_000;
}

export function formatUsd(value: number): string {
  if (value < 0.01) return '< $0.01';
  return `$${value < 1 ? value.toFixed(2) : value.toFixed(1)}`;
}

/** Cena za 1M tokenów w zwięzłej formie, np. "$2 / $10". */
export function formatPrice(model: Model): string {
  const fmt = (n: number) => `$${n < 1 ? String(n).replace(/^0/, '') : n}`;
  return `${fmt(model.input)} / ${fmt(model.output)}`;
}

export const LANGUAGES = [
  { code: 'pl', label: 'Polski', name: 'Polish' },
  { code: 'en', label: 'English', name: 'English' },
  { code: 'de', label: 'Deutsch', name: 'German' },
  { code: 'fr', label: 'Français', name: 'French' },
  { code: 'es', label: 'Español', name: 'Spanish' },
  { code: 'uk', label: 'Українська', name: 'Ukrainian' },
] as const;

export type ModelId = (typeof MODELS)[number]['id'];
export type LanguageCode = (typeof LANGUAGES)[number]['code'];

// DeepSeek idzie własnym kluczem (bez kredytów AI Gateway), więc działa od razu.
export const DEFAULT_MODEL: ModelId = 'deepseek/deepseek-v4-pro';
export const DEFAULT_LANGUAGE: LanguageCode = 'pl';

// Twardy limit długości rozdziału wysyłanego do modelu.
export const MAX_CHAPTER_CHARS = 200_000;

export function isModelId(value: unknown): value is ModelId {
  return MODELS.some((m) => m.id === value);
}

export function isLanguageCode(value: unknown): value is LanguageCode {
  return LANGUAGES.some((l) => l.code === value);
}
