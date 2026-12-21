import { describe, expect, it } from 'vitest';
import validation from '../src/validation';

const { parseAuthPayload, parseChatSendPayload, parseReactionTogglePayload } = validation;

describe('validation schemas', () => {
  it('accepts valid auth payloads and trims whitespace', () => {
    const res = parseAuthPayload({ username: '  Orbit  ', token: '  key_abc123  ' });
    expect(res).toEqual({
      success: true,
      data: { username: 'Orbit', token: 'key_abc123' }
    });
  });

  it('normalizes empty token string to null', () => {
    const res = parseAuthPayload({ username: 'A', token: '' });
    expect(res).toEqual({
      success: true,
      data: { username: 'A', token: null }
    });
  });

  it('rejects non-string, empty, and overlong usernames', () => {
    expect(parseAuthPayload({ username: 123 }).success).toBe(false);
    expect(parseAuthPayload({ username: '   ' }).success).toBe(false);
    expect(parseAuthPayload({ username: '123456789012345678901' }).success).toBe(false);
    expect(parseAuthPayload(null).success).toBe(false);
  });

  it('validates chat:send payloads including optional replyTo and clientMsgId', () => {
    const ok = parseChatSendPayload({
      text: '  Hello world  ',
      clientMsgId: 'c_1',
      replyTo: { id: 42, username: 'alice', text: 'original' }
    });
    expect(ok.success).toBe(true);
    expect(ok.data.text).toBe('Hello world');
    expect(ok.data.replyTo).toEqual({ id: 42, username: 'alice', text: 'original' });

    expect(parseChatSendPayload({ text: '   ' }).success).toBe(false);
    expect(parseChatSendPayload({ text: 'x'.repeat(1001) }).success).toBe(false);
    expect(parseChatSendPayload({ text: 'ok', clientMsgId: 'c'.repeat(65) }).success).toBe(false);
    expect(parseChatSendPayload(null).success).toBe(false);
  });

  it('validates reaction:toggle payloads', () => {
    expect(parseReactionTogglePayload({ messageId: 12, emoji: '🚀' })).toEqual({
      success: true,
      data: { messageId: 12, emoji: '🚀' }
    });
    expect(parseReactionTogglePayload({ messageId: '5', emoji: '⚡' }).success).toBe(true);
    expect(parseReactionTogglePayload({ messageId: 0, emoji: '🚀' }).success).toBe(false);
    expect(parseReactionTogglePayload({ messageId: -1, emoji: '🚀' }).success).toBe(false);
    expect(parseReactionTogglePayload({ messageId: 1, emoji: '   ' }).success).toBe(false);
    expect(parseReactionTogglePayload({ messageId: 1, emoji: 'a'.repeat(17) }).success).toBe(false);
  });
});
