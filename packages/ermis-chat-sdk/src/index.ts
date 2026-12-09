export * from './client';
export * from './client_state';
export * from './channel';
export * from './channel_state';
export * from './connection';
export * from './events';
export * from './token_manager';
export * from './types';

export * from './ermis_call_node';
export * from './auth';
export * from './encryption';
export * from './user_cache';
export * from './end_user';
export { chatCodes, logChatPromiseExecution, formatMessage, createForwardMessagePayload } from './utils';
export { parseSystemMessage } from './system_message';
export type { SystemMessageTranslations } from './system_message';
export { parseSignalMessage, CallType } from './signal_message';
export type { SignalMessageResult, CallTypeValue, SignalMessageTranslations } from './signal_message';
export {
  DEFAULT_MAX_ATTACHMENTS_PER_MESSAGE,
  resolveMaxAttachmentsPerMessage,
  createMaxAttachmentsExceededError,
  validateAttachmentCount,
  normalizeFileName,
  getAttachmentCategory,
  isVideoFile,
  isHeicFile,
  buildAttachmentPayload,
} from './attachment_utils';
export type { VoiceRecordingMeta } from './attachment_utils';
