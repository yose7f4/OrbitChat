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

const messageDeleteSchema = z.object({
  messageId: z.coerce.number().int().positive()
});

const reactionToggleSchema = z.object({
  messageId: z.coerce.number().int().positive(),
  emoji: z.string().trim().min(1).max(16)
});

const roomIdSchema = z.string().trim().min(1).max(64);

const roomCreateSchema = z.object({
  name: z
    .string({ error: 'Room name is required.' })
    .trim()
    .min(1, { error: 'Room name must be between 1 and 40 characters.' })
    .max(40, { error: 'Room name must be between 1 and 40 characters.' }),
  maxCapacity: z.coerce
    .number({ error: 'Capacity must be a number between 2 and 20.' })
    .int({ error: 'Capacity must be a whole number.' })
    .min(2, { error: 'Capacity must be between 2 and 20.' })
    .max(20, { error: 'Capacity must be between 2 and 20.' })
    .default(5),
  generateInvite: z.boolean().optional()
});

const roomUpdateSchema = z
  .object({
    roomId: roomIdSchema,
    name: z
      .string()
      .trim()
      .min(1, { error: 'Room name must be between 1 and 40 characters.' })
      .max(40, { error: 'Room name must be between 1 and 40 characters.' })
      .optional(),
    maxCapacity: z.coerce
      .number()
      .int({ error: 'Capacity must be a whole number.' })
      .min(2, { error: 'Capacity must be between 2 and 20.' })
      .max(20, { error: 'Capacity must be between 2 and 20.' })
      .optional()
  })
  .refine((v) => v.name !== undefined || v.maxCapacity !== undefined, {
    message: 'Provide a room name or capacity to update.'
  });

const roomOpenSchema = z.object({
  roomId: roomIdSchema
});

const roomInviteCreateSchema = z.object({
  roomId: roomIdSchema,
  expiresInHours: z.coerce.number().int().min(1).max(720).default(168),
  revokeExisting: z.boolean().optional()
});

const roomInviteRevokeSchema = z.object({
  roomId: roomIdSchema,
  inviteId: z.string().trim().min(1).max(64).optional()
});

const roomJoinSchema = z.object({
  code: z
    .string({ error: 'Invitation code is required.' })
    .trim()
    .min(8, { error: 'Invalid invitation code.' })
    .max(128, { error: 'Invalid invitation code.' })
});

const roomKickSchema = z.object({
  roomId: roomIdSchema,
  username: z.string().trim().min(1).max(20)
});

const roomMessageSendSchema = z.object({
  roomId: roomIdSchema,
  text: z.string().trim().min(1).max(1000),
  clientMsgId: z.string().min(1).max(64).optional(),
  replyTo: replyToSchema
});

const roomReactionToggleSchema = z.object({
  roomId: roomIdSchema,
  messageId: z.coerce.number().int().positive(),
  emoji: z.string().trim().min(1).max(16)
});

function formatFirstIssue(zodError, fallbackMessage) {
  const first = zodError?.issues?.[0];
  return first?.message || fallbackMessage;
}

function makeParser(schema, fallback) {
  return (input) => {
    if (!input || typeof input !== 'object') {
      return { success: false, error: fallback };
    }
    const result = schema.safeParse(input);
    if (!result.success) {
      return { success: false, error: formatFirstIssue(result.error, fallback) };
    }
    return { success: true, data: result.data };
  };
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

module.exports = {
  authPayloadSchema,
  replyToSchema,
  chatSendSchema,
  reactionToggleSchema,
  parseAuthPayload,
  parseChatSendPayload: makeParser(chatSendSchema, 'Invalid message payload.'),
  parseMessageDeletePayload: makeParser(messageDeleteSchema, 'Invalid message identifier.'),
  parseReactionTogglePayload: makeParser(reactionToggleSchema, 'Invalid reaction payload.'),
  parseRoomCreatePayload: makeParser(roomCreateSchema, 'Invalid room settings.'),
  parseRoomUpdatePayload: makeParser(roomUpdateSchema, 'Invalid room update payload.'),
  parseRoomOpenPayload: makeParser(roomOpenSchema, 'Invalid room identifier.'),
  parseRoomInviteCreatePayload: makeParser(roomInviteCreateSchema, 'Invalid invitation request.'),
  parseRoomInviteRevokePayload: makeParser(roomInviteRevokeSchema, 'Invalid revocation request.'),
  parseRoomJoinPayload: makeParser(roomJoinSchema, 'Invalid invitation code.'),
  parseRoomKickPayload: makeParser(roomKickSchema, 'Invalid kick request.'),
  parseRoomMessageSendPayload: makeParser(roomMessageSendSchema, 'Invalid room message payload.'),
  parseRoomReactionTogglePayload: makeParser(
    roomReactionToggleSchema,
    'Invalid room reaction payload.'
  )
};
