const { createClient } = require('@supabase/supabase-js');
const { buildReactionMapFromRows, groupReactions, formatMessageRow } = require('./normalize');
const { createSupabaseRoomOps } = require('./supabase-rooms');

function createSupabaseAdapter({ url, key, client, logger }) {
  const supabase = client || createClient(url, key);
  const roomOps = createSupabaseRoomOps(supabase, logger);

  return {
    type: 'supabase',
    async getUser(username) {
      const { data, error } = await supabase
        .from('orbit_users')
        .select('username, secret_token, secret_token_hash, is_verified, verified_at, created_at')
        .eq('username', username)
        .maybeSingle();

      if (error) {
        logger?.error('supabase_fetch_user_failed', { error });
        return { data: null, error };
      }
      if (!data) return { data: null, error: null };
      return {
        data: {
          username: data.username,
          secret_token: data.secret_token || null,
          secret_token_hash: data.secret_token_hash || null,
          is_verified: Boolean(data.is_verified),
          verified_at: data.verified_at ? Number(data.verified_at) : null,
          created_at: Number(data.created_at)
        },
        error: null
      };
    },
    async insertUser(username, tokenHash, createdAt) {
      const { error } = await supabase.from('orbit_users').insert({
        username,
        secret_token: null,
        secret_token_hash: tokenHash,
        is_verified: false,
        verified_at: null,
        created_at: createdAt
      });

      if (error) {
        if (error.code === '23505') {
          return { conflict: true, error: null };
        }
        logger?.error('supabase_insert_user_failed', { error });
        return { conflict: false, error };
      }
      return { conflict: false, error: null };
    },
    async migrateUserTokenHash(username, tokenHash) {
      const { error } = await supabase
        .from('orbit_users')
        .update({ secret_token_hash: tokenHash, secret_token: null })
        .eq('username', username);
      if (error) logger?.error('supabase_migrate_token_failed', { error });
      return { error: error || null };
    },
    async getLastUserMessage(username) {
      const { data, error } = await supabase
        .from('orbit_messages')
        .select('timestamp, text')
        .eq('username', username)
        .is('deleted_at', null)
        .order('id', { ascending: false })
        .limit(1)
        .maybeSingle();
      if (error) return { data: null, error };
      return { data: data || null, error: null };
    },
    async insertMessage(username, text, timestamp, cleanReply, countsForVerification = true) {
      const { data, error } = await supabase
        .from('orbit_messages')
        .insert({
          username,
          text,
          timestamp,
          reply_to_id: cleanReply ? cleanReply.id : null,
          reply_to_username: cleanReply ? cleanReply.username : null,
          reply_to_text: cleanReply ? cleanReply.text : null,
          counts_for_verification: Boolean(countsForVerification)
        })
        .select('id, username, text, timestamp, reply_to_id, reply_to_username, reply_to_text')
        .single();

      if (error) {
        logger?.error('supabase_save_message_failed', { error });
        return { data: null, error };
      }
      return { data: formatMessageRow(data, {}), error: null };
    },
    async getMessageAuthor(messageId) {
      const { data, error } = await supabase
        .from('orbit_messages')
        .select('id, username, deleted_at')
        .eq('id', messageId)
        .maybeSingle();
      if (error || !data || data.deleted_at !== null) return { data: null, error };
      return { data: { id: Number(data.id), username: data.username }, error: null };
    },
    async softDeleteMessage(messageId, username, deletedAt) {
      const { data, error } = await supabase
        .from('orbit_messages')
        .update({ deleted_at: deletedAt })
        .eq('id', messageId)
        .eq('username', username)
        .is('deleted_at', null)
        .select('id');
      if (error) {
        logger?.error('supabase_soft_delete_failed', { error });
        return { deleted: false, error };
      }
      return { deleted: (data || []).length > 0, error: null };
    },
    async toggleReaction(mid, username, emoji) {
      const { data: msg } = await supabase
        .from('orbit_messages')
        .select('id, username, deleted_at')
        .eq('id', mid)
        .maybeSingle();
      if (!msg || msg.deleted_at !== null) {
        return { found: false, reacted: false, reactions: {}, messageOwner: null, error: null };
      }

      const { data: existing, error: checkErr } = await supabase
        .from('orbit_reactions')
        .select('emoji')
        .eq('message_id', mid)
        .eq('username', username)
        .eq('emoji', emoji)
        .maybeSingle();

      if (checkErr) {
        logger?.error('supabase_reaction_check_failed', { error: checkErr });
        return {
          found: true,
          reacted: false,
          reactions: {},
          messageOwner: msg.username,
          error: checkErr
        };
      }

      let reacted;
      if (existing) {
        const { error: delErr } = await supabase
          .from('orbit_reactions')
          .delete()
          .eq('message_id', mid)
          .eq('username', username)
          .eq('emoji', emoji);
        if (delErr) {
          logger?.error('supabase_reaction_delete_failed', { error: delErr });
          return {
            found: true,
            reacted: false,
            reactions: {},
            messageOwner: msg.username,
            error: delErr
          };
        }
        reacted = false;
      } else {
        const { error: insErr } = await supabase
          .from('orbit_reactions')
          .insert({ message_id: mid, username, emoji });
        if (insErr && insErr.code !== '23505') {
          logger?.error('supabase_reaction_insert_failed', { error: insErr });
          return {
            found: true,
            reacted: false,
            reactions: {},
            messageOwner: msg.username,
            error: insErr
          };
        }
        reacted = true;
      }

      const { data: allRows, error: listErr } = await supabase
        .from('orbit_reactions')
        .select('username, emoji')
        .eq('message_id', mid);

      const reactions = !listErr && allRows ? groupReactions(allRows) : {};
      return { found: true, reacted, reactions, messageOwner: msg.username, error: null };
    },
    async getRecentMessages(fetchLimit) {
      const { data, error } = await supabase
        .from('orbit_messages')
        .select('id, username, text, timestamp, reply_to_id, reply_to_username, reply_to_text')
        .is('deleted_at', null)
        .order('id', { ascending: false })
        .limit(fetchLimit);

      if (error) {
        logger?.error('supabase_get_recent_messages_failed', { error });
        return { data: [], error };
      }

      const rawRows = (data || []).reverse();
      const ids = rawRows.map((r) => Number(r.id));
      let rxByMsg = new Map();
      if (ids.length > 0) {
        const { data: rxData, error: rxErr } = await supabase
          .from('orbit_reactions')
          .select('message_id, username, emoji')
          .in('message_id', ids);
        if (!rxErr && rxData) {
          rxByMsg = buildReactionMapFromRows(rxData);
        }
      }

      return {
        data: rawRows.map((r) => formatMessageRow(r, rxByMsg.get(Number(r.id)))),
        error: null
      };
    },
    async recalcVerification(username, minMessages, minReactions, now) {
      const { data, error } = await supabase.rpc('orbit_recalc_verification', {
        p_username: username,
        p_min_messages: minMessages,
        p_min_reactions: minReactions,
        p_now: now
      });
      if (error) {
        logger?.error('supabase_recalc_verification_failed', { error });
        return { isVerified: false, changed: false, error };
      }
      return { isVerified: Boolean(data), changed: true, error: null };
    },
    ...roomOps,
    close() {}
  };
}

module.exports = { createSupabaseAdapter };
