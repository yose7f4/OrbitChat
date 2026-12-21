const { z } = require('zod');

const USERNAME_INVALID_TYPE = 'Username must be a valid text string.';
const USERNAME_INVALID_LEN = 'Username must be between 1 and 20 characters long.';

const authPayloadSchema = z.object({
  username: z
    .string({ error: USERNAME_INVALID_TYPE })
    .trim()
    .min(1, { error: USERNAME_INVALID_LEN })
    .max(20, { error: USERNAME_INVALID_LEN }),
  token: z.string().trim().max(128).nullable().optional()
});

const replyToSchema = z
  .object({
    id: z.coerce.number().int().positive().nullable().optional(),
    username: z.string().trim().max(20).optional(),
    text: z.string().trim().max(200).optional()
  })
  .nullable()
  .optional();

const chatSendSchema = z.object({
  text: z.string().trim().min(1).max(1000),
  clientMsgId: z.string().min(1).max(64).optional(),
  replyTo: replyToSchema
});

const reactionToggleSchema = z.object({
  messageId: z.coerce.number().int().positive(),
  emoji: z.string().trim().min(1).max(16)
});

function formatFirstIssue(zodError, fallbackMessage) {
  const first = zodError?.issues?.[0];
  return first?.message || fallbackMessage;
}

function parseAuthPayload(input) {
  const raw = input && typeof input === 'object' ? input : {};
  const result = authPayloadSchema.safeParse({
    username: raw.username,
    token: raw.token === '' ? null : raw.token
  });
  if (!result.success) {
    return {
      success: false,
      error: formatFirstIssue(result.error, USERNAME_INVALID_TYPE)
    };
  }
  return {
    success: true,
    data: {
      username: result.data.username,
      token: result.data.token || null
    }
  };
}

function parseChatSendPayload(input) {
  if (!input || typeof input !== 'object') {
    return { success: false, error: 'Invalid message payload.' };
  }
  const result = chatSendSchema.safeParse(input);
  if (!result.success) {
    return {
      success: false,
      error: formatFirstIssue(result.error, 'Invalid message payload.')
    };
  }
  return { success: true, data: result.data };
}

function parseReactionTogglePayload(input) {
  if (!input || typeof input !== 'object') {
    return { success: false, error: 'Invalid reaction payload.' };
  }
  const result = reactionToggleSchema.safeParse(input);
  if (!result.success) {
    return {
      success: false,
      error: formatFirstIssue(result.error, 'Invalid reaction payload.')
    };
  }
  return { success: true, data: result.data };
}

module.exports = {
  authPayloadSchema,
  replyToSchema,
  chatSendSchema,
  reactionToggleSchema,
  parseAuthPayload,
  parseChatSendPayload,
  parseReactionTogglePayload
};
