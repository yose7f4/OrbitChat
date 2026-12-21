const { createClient } = require('@supabase/supabase-js');
const { buildReactionMapFromRows, groupReactions, formatMessageRow } = require('./normalize');

function createSupabaseAdapter({ url, key, client, logger }) {
  const supabase = client || createClient(url, key);

  return {
    type: 'supabase',
    async getUser(username) {
      const { data, error } = await supabase
        .from('orbit_users')
        .select('username, secret_token, created_at')
        .eq('username', username)
        .maybeSingle();

      if (error) {
        logger?.error('supabase_fetch_user_failed', { error });
        return { data: null, error };
      }
      return { data: data || null, error: null };
    },
    async insertUser(username, secretToken, createdAt) {
      const { error } = await supabase
        .from('orbit_users')
        .insert({ username, secret_token: secretToken, created_at: createdAt });

      if (error) {
        if (error.code === '23505') {
          return { conflict: true, error: null };
        }
        logger?.error('supabase_insert_user_failed', { error });
        return { conflict: false, error };
      }
      return { conflict: false, error: null };
    },
    async insertMessage(username, text, timestamp, cleanReply) {
      const { data, error } = await supabase
        .from('orbit_messages')
        .insert({
          username,
          text,
          timestamp,
          reply_to_id: cleanReply ? cleanReply.id : null,
          reply_to_username: cleanReply ? cleanReply.username : null,
          reply_to_text: cleanReply ? cleanReply.text : null
        })
        .select('id, username, text, timestamp, reply_to_id, reply_to_username, reply_to_text')
        .single();

      if (error) {
        logger?.error('supabase_save_message_failed', { error });
        return { data: null, error };
      }
      return { data: formatMessageRow(data, {}), error: null };
    },
    async toggleReaction(mid, username, emoji) {
      const { data: existing, error: checkErr } = await supabase
        .from('orbit_reactions')
        .select('emoji')
        .eq('message_id', mid)
        .eq('username', username)
        .eq('emoji', emoji)
        .maybeSingle();

      if (checkErr) {
        logger?.error('supabase_reaction_check_failed', { error: checkErr });
        return { reacted: false, reactions: {}, error: checkErr };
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
          return { reacted: false, reactions: {}, error: delErr };
        }
        reacted = false;
      } else {
        const { error: insErr } = await supabase
          .from('orbit_reactions')
          .insert({ message_id: mid, username, emoji });
        if (insErr && insErr.code !== '23505') {
          logger?.error('supabase_reaction_insert_failed', { error: insErr });
          return { reacted: false, reactions: {}, error: insErr };
        }
        reacted = true;
      }

      const { data: allRows, error: listErr } = await supabase
        .from('orbit_reactions')
        .select('username, emoji')
        .eq('message_id', mid);

      const reactions = !listErr && allRows ? groupReactions(allRows) : {};
      return { reacted, reactions, error: null };
    },
    async getRecentMessages(fetchLimit) {
      const { data, error } = await supabase
        .from('orbit_messages')
        .select('id, username, text, timestamp, reply_to_id, reply_to_username, reply_to_text')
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
    close() {}
  };
}

module.exports = { createSupabaseAdapter };
