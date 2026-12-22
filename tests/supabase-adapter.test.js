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
        is() {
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
      chain.then = (resolve, reject) =>
        Promise.resolve(queue.shift() || { data: [], error: null }).then(resolve, reject);
      return chain;
    },
    rpc() {
      const queue = responses._rpc || [];
      return Promise.resolve(queue.shift() || { data: null, error: null });
    }
  };
}

describe('Supabase adapter', () => {
  const logger = createLogger({ level: 'silent' });

  it('fetches and inserts users with hashed token fields and conflict handling', async () => {
    const hash = 'a'.repeat(64);
    const client = createMockSupabase({
      orbit_users: [
        {
          data: {
            username: 'alice',
            secret_token: null,
            secret_token_hash: hash,
            is_verified: false,
            verified_at: null,
            created_at: 1
          },
          error: null
        },
        { data: null, error: { message: 'boom' } },
        { error: null },
        { error: { code: '23505', message: 'duplicate' } },
        { error: { code: '50000', message: 'fatal' } }
      ]
    });
    const adapter = createSupabaseAdapter({ client, logger });

    expect(adapter.type).toBe('supabase');
    const fetched = await adapter.getUser('alice');
    expect(fetched.data.username).toBe('alice');
    expect(fetched.data.secret_token_hash).toBe(hash);
    expect((await adapter.getUser('alice')).error).toBeTruthy();
    expect((await adapter.insertUser('bob', hash, 2)).conflict).toBe(false);
    expect((await adapter.insertUser('bob', hash, 2)).conflict).toBe(true);
    expect((await adapter.insertUser('bob', hash, 2)).error).toBeTruthy();
    adapter.close();
  });

  it('inserts messages, toggles reactions, and loads recent messages with reactions', async () => {
    const client = createMockSupabase({
      orbit_messages: [
        // insertMessage ok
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
        // insertMessage error
        { data: null, error: { message: 'insert failed' } },
        // toggleReaction #1 message author check
        { data: { id: 10, username: 'alice', deleted_at: null }, error: null },
        // toggleReaction #2 message author check
        { data: { id: 10, username: 'alice', deleted_at: null }, error: null },
        // getRecentMessages ok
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
        // getRecentMessages error
        { data: null, error: { message: 'list failed' } }
      ],
      orbit_reactions: [
        { data: null, error: null },
        { error: null },
        { data: [{ username: 'alice', emoji: '⚡' }], error: null },
        { data: { emoji: '⚡' }, error: null },
        { error: null },
        { data: [], error: null },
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
