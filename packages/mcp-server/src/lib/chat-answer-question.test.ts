import { describe, expect, it } from 'vitest';
import { parseChatAnswer, presentAnswer } from './chat-answer';

function reply(question: unknown, questions?: unknown): string {
  return `\`\`\`answer\n${JSON.stringify({ lead: 'The main reader scans for exceptions.', question, questions })}\n\`\`\``;
}

describe('answer block questions', () => {
  it('keeps a pick-one question as chips', () => {
    const answer = parseChatAnswer(reply({ prompt: 'How serious is a failure?', choices: ['Critical', 'High', 'Low'] }));
    expect(answer?.question).toEqual({ prompt: 'How serious is a failure?', choices: ['Critical', 'High', 'Low'] });
  });

  it('marks a pick-any question and allows up to eight choices', () => {
    const choices = ['A', 'B', 'C', 'D', 'E', 'F', 'G', 'H', 'I'];
    const answer = parseChatAnswer(reply({ prompt: 'Who opens this?', choices, multiple: true }));
    expect(answer?.question?.multiple).toBe(true);
    expect(answer?.question?.choices).toEqual(choices.slice(0, 8));
  });

  it('accepts multiSelect as the same flag and drops repeated labels', () => {
    const answer = parseChatAnswer(reply({ prompt: 'Which funds?', choices: ['Fund I', 'Fund I', 'Fund II'], multiSelect: true }));
    expect(answer?.question).toEqual({ prompt: 'Which funds?', choices: ['Fund I', 'Fund II'], multiple: true });
  });

  it('falls back to a typed answer when fewer than two choices remain', () => {
    const answer = parseChatAnswer(reply({ prompt: 'Who reads it?', choices: ['Only one'], multiple: true }));
    expect(answer?.question).toEqual({ prompt: 'Who reads it?' });
  });

  it('says pick any in the plain text copy', () => {
    const text = presentAnswer(reply({ prompt: 'Who opens this?', choices: ['Portfolio manager', 'Credit analyst'], multiple: true }));
    expect(text).toContain('Who opens this? (pick any)');
    expect(text).toContain('- Credit analyst');
  });

  it('collects several questions as cards, question first, each prompt once', () => {
    const answer = parseChatAnswer(reply(
      { prompt: 'What decision does this support?' },
      [
        { prompt: 'What decision does this support?' },
        { prompt: 'When do they make it?', choices: ['Each quarter', 'Before each rating review'] },
        { prompt: '' },
      ],
    ));
    expect(answer?.questions.map((q) => q.prompt)).toEqual(['What decision does this support?', 'When do they make it?']);
    expect(answer?.question?.prompt).toBe('What decision does this support?');
  });

  it('reads questions with no question, and keeps at most four', () => {
    const many = ['A?', 'B?', 'C?', 'D?', 'E?'].map((prompt) => ({ prompt }));
    const answer = parseChatAnswer(reply(undefined, many));
    expect(answer?.questions).toHaveLength(4);
    expect(answer?.question?.prompt).toBe('A?');
    expect(presentAnswer(reply(undefined, many))).toContain('D?');
  });
});
