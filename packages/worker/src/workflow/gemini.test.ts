import { describe, expect, it } from 'vitest';
import { geminiModel } from './gemini';

describe('geminiModel.resultMessage', () => {
  const model = geminiModel(fetch);
  const call = { id: '1', name: 'read_request_attachment', input: {} };

  it('puts a file after the function responses as inline data, with the PDF type fixed', () => {
    const message = model.resultMessage([
      { call, content: '{"ok":true}', isError: false, attachments: [{ kind: 'image', mediaType: 'image/png', data: 'AAAA', name: 'shot.png' }, { kind: 'pdf', data: 'BBBB', name: 'scan.pdf' }] },
    ]) as { parts: Array<Record<string, any>> };
    expect(message.parts[0].functionResponse.name).toBe('read_request_attachment');
    expect(message.parts[0].functionResponse.response.result).toMatch(/2 attached file/);
    const inline = message.parts.filter((part) => part.inlineData).map((part) => part.inlineData);
    expect(inline).toEqual([{ mimeType: 'image/png', data: 'AAAA' }, { mimeType: 'application/pdf', data: 'BBBB' }]);
    expect(message.parts.some((part) => part.text === 'File "shot.png" from read_request_attachment:')).toBe(true);
  });

  it('sends a result with no file exactly as before, and no file with an error', () => {
    const plain = model.resultMessage([{ call, content: 'text', isError: false }, { call, content: 'bad', isError: true, attachments: [{ kind: 'pdf', data: 'x' }] }]) as { parts: unknown[] };
    expect(plain.parts).toHaveLength(2);
  });
});
