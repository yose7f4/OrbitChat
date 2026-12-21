import { describe, expect, it } from 'vitest';
import supabaseAdapterModule from '../src/db/supabase-adapter';
import loggerModule from '../src/logger';

const { createSupabaseAdapter } = supabaseAdapterModule;
const { createLogger } = loggerModule;

function createMockSupabase(responses) {
  return {
    from(table) {
      const queue = responses[table] || [];
      const chain = {
        select() {
          return chain;
        },
        eq() {
          return chain;
        },
        in() {
          return Promise.resolve(queue.shift() || { data: [], error: null });
        },
        order() {
          return chain;
        },
        limit() {
          return Promise.resolve(queue.shift() || { data: [], error: null });
        },
        insert() {
          const next = queue.shift() || { data: null, error: null };
          return {
            select() {
              return { single: () => Promise.resolve(next) };
            },
            then(resolve, reject) {
              return Promise.resolve(next).then(resolve, reject);
            }
          };
        },
        delete() {
          return {
            eq() {
              return this;
            },
            then(resolve, reject) {
              return Promise.resolve(queue.shift() || { error: null }).then(resolve, reject);
            }
          };
        },
        maybeSingle() {
          return Promise.resolve(queue.shift() || { data: null, error: null });
        }
      };
      // Support awaiting select().eq() directly for reaction listing
      chain.then = (resolve, reject) =>
        Promise.resolve(queue.shift() || { data: [], error: null }).then(resolve, reject);
      return chain;
    }
  };
}

describe('Supabase adapter', () => {
  const logger = createLogger({ level: 'silent' });

  it('fetches and inserts users including conflict handling', async () => {
    const client = createMockSupabase({
      orbit_users: [
        { data: { username: 'alice', secret_token: 'key_1', created_at: 1 }, error: null },
        { data: null, error: { message: 'boom' } },
        { error: null },
        { error: { code: '23505', message: 'duplicate' } },
        { error: { code: '50000', message: 'fatal' } }
      ]
    });
    const adapter = createSupabaseAdapter({ client, logger });

    expect(adapter.type).toBe('supabase');
    expect((await adapter.getUser('alice')).data.username).toBe('alice');
    expect((await adapter.getUser('alice')).error).toBeTruthy();
    expect((await adapter.insertUser('bob', 'key_2', 2)).conflict).toBe(false);
    expect((await adapter.insertUser('bob', 'key_2', 2)).conflict).toBe(true);
    expect((await adapter.insertUser('bob', 'key_2', 2)).error).toBeTruthy();
    adapter.close();
  });

  it('inserts messages, toggles reactions, and loads recent messages with reactions', async () => {
    const client = createMockSupabase({
      orbit_messages: [
        {
          data: {
            id: 10,
            username: 'alice',
            text: 'hi',
            timestamp: 100,
            reply_to_id: 9,
            reply_to_username: 'bob',
            reply_to_text: 'yo'
          },
          error: null
        },
        {
          data: null,
          error: { message: 'insert failed' }
        },
        {
          data: [
            {
              id: 10,
              username: 'alice',
              text: 'hi',
              timestamp: 100,
              reply_to_id: null,
              reply_to_username: null,
              reply_to_text: null
            }
          ],
          error: null
        },
        {
          data: null,
          error: { message: 'list failed' }
        }
      ],
      orbit_reactions: [
        // toggle on (not existing -> insert -> list)
        { data: null, error: null },
        { error: null },
        { data: [{ username: 'alice', emoji: '⚡' }], error: null },
        // toggle off (existing -> delete -> list)
        { data: { emoji: '⚡' }, error: null },
        { error: null },
        { data: [], error: null },
        // batch load for recent messages
        { data: [{ message_id: 10, username: 'alice', emoji: '🚀' }], error: null }
      ]
    });
    const adapter = createSupabaseAdapter({ client, logger });

    const saved = await adapter.insertMessage('alice', 'hi', 100, {
      id: 9,
      username: 'bob',
      text: 'yo'
    });
    expect(saved.data.replyTo.id).toBe(9);
    expect((await adapter.insertMessage('alice', 'bad', 100, null)).error).toBeTruthy();

    const added = await adapter.toggleReaction(10, 'alice', '⚡');
    expect(added.reacted).toBe(true);
    expect(added.reactions['⚡']).toEqual(['alice']);

    const removed = await adapter.toggleReaction(10, 'alice', '⚡');
    expect(removed.reacted).toBe(false);
    expect(removed.reactions).toEqual({});

    const recent = await adapter.getRecentMessages(10);
    expect(recent.data[0].reactions['🚀']).toEqual(['alice']);
    expect((await adapter.getRecentMessages(10)).data).toEqual([]);
  });
});
