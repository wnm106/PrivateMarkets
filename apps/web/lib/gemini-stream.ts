/**
 * One Gemini call made with streamGenerateContent, so the chat panel can show the
 * model's thought summary as it is written. Server only.
 *
 * It returns the same shape generateContent does: the chunks' parts joined into one
 * candidate, and the last chunk's usage. The route, the audit and geminiAnswerText
 * read it exactly as they read a whole reply.
 */
import { redactSecrets, withThinkingShown } from '@tapestrai/mcp-server/src/agent/usage';
import { splitLines } from './chat-progress';

type Part = Record<string, any>;

/**
 * Adds a streamed part to the parts so far. Text that continues text of the same kind
 * (thought or answer) joins the part before it, so the reply reads as it would whole.
 * A function call, and any part after a signature, stays its own part.
 */
export function mergePart(parts: Part[], part: Part): void {
  const last = parts[parts.length - 1];
  const joinable = (value: Part | undefined) =>
    !!value && typeof value.text === 'string' && !value.functionCall && !value.inlineData;
  if (joinable(last) && joinable(part) && !last.thoughtSignature && Boolean(last.thought) === Boolean(part.thought)) {
    last.text += part.text;
    if (part.thoughtSignature) last.thoughtSignature = part.thoughtSignature;
    return;
  }
  parts.push({ ...part });
}

/** Joins the streamed chunks into one generateContent reply. */
export function joinChunks(chunks: Part[]): Part {
  const parts: Part[] = [];
  let role = 'model';
  let finishReason: string | undefined;
  let usageMetadata: Part | undefined;
  let modelVersion: string | undefined;
  for (const chunk of chunks) {
    const candidate = chunk?.candidates?.[0];
    if (candidate?.content?.role) role = candidate.content.role;
    for (const part of candidate?.content?.parts ?? []) mergePart(parts, part);
    if (candidate?.finishReason) finishReason = candidate.finishReason;
    if (chunk?.usageMetadata) usageMetadata = chunk.usageMetadata;
    if (chunk?.modelVersion) modelVersion = chunk.modelVersion;
  }
  if (!chunks.length) return {};
  return {
    candidates: [{ content: { role, parts }, ...(finishReason ? { finishReason } : {}) }],
    ...(usageMetadata ? { usageMetadata } : {}),
    ...(modelVersion ? { modelVersion } : {}),
  };
}

export async function streamGemini(args: {
  model: string;
  apiKey: string;
  body: Record<string, any>;
  /** Each piece of the thought summary, as it arrives. */
  onThought: (delta: string) => void;
  signal?: AbortSignal;
}): Promise<Part> {
  const response = await fetch(
    `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(args.model)}:streamGenerateContent?alt=sse`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-goog-api-key': args.apiKey },
      body: JSON.stringify(withThinkingShown('gemini', args.body)),
      signal: args.signal,
    },
  );
  if (!response.ok || !response.body) {
    const raw = await response.text().catch(() => '');
    throw new Error(`The model returned an error (${response.status}). ${redactSecrets(raw).slice(0, 500)}`);
  }

  const chunks: Part[] = [];
  const read = (line: string) => {
    if (!line.startsWith('data:')) return;
    const json = line.slice(5).trim();
    if (!json || json === '[DONE]') return;
    const chunk = JSON.parse(json);
    if (chunk?.error) throw new Error(`The model returned an error. ${redactSecrets(String(chunk.error.message ?? '')).slice(0, 500)}`);
    chunks.push(chunk);
    for (const part of chunk?.candidates?.[0]?.content?.parts ?? []) {
      if (part?.thought === true && typeof part.text === 'string' && part.text) args.onThought(part.text);
    }
  };

  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    const { lines, rest } = splitLines(buffer);
    buffer = rest;
    lines.forEach(read);
  }
  buffer += decoder.decode();
  splitLines(`${buffer}\n`).lines.forEach(read);
  return joinChunks(chunks);
}
