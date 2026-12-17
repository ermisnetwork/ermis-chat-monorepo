import { useState, useCallback, useRef } from 'react';
import { useTranslation } from 'react-i18next';
import { toast } from 'sonner';
import { Forward, Pin, PinOff, Pencil, Copy, Trash2, MoreHorizontal, MessageSquareQuote, XCircle, RotateCw, Info } from 'lucide-react';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import type { FormatMessageResponse } from '@ermis-network/ermis-chat-sdk';
import {
  MessageQuickReactions,
  useChatComposer,
  useChatCore,
  useMessageActions,
  useChannelCapabilities,
} from '@ermis-network/ermis-chat-react';
import { UhmConfirmDialog } from './UhmConfirmDialog';
import { UhmMessageInfoDialog } from './UhmMessageInfoDialog';

/* ----------------------------------------------------------
   UhmMessageActions
   Replaces SDK's MessageActionsBox with a Radix-based
   dropdown aligned with the Uhm brand design.
   ---------------------------------------------------------- */

interface UhmMessageActionsProps {
  message: FormatMessageResponse;
  isOwnMessage: boolean;
  infoOnly?: boolean;
  onReply?: (message: FormatMessageResponse) => void;
  onForward?: (message: FormatMessageResponse) => void;
  onPinToggle?: (message: FormatMessageResponse, isPinned: boolean) => void;
  onEdit?: (message: FormatMessageResponse) => void;
  onCopy?: (message: FormatMessageResponse) => void;
  onDelete?: (message: FormatMessageResponse) => void;
  onDeleteForMe?: (message: FormatMessageResponse) => void;
}

export function UhmMessageActions({
  message,
  isOwnMessage,
  infoOnly = false,
  onReply: onReplyProp,
  onForward: onForwardProp,
  onPinToggle: onPinToggleProp,
  onEdit: onEditProp,
  onCopy: onCopyProp,
  onDelete: onDeleteProp,
  onDeleteForMe: onDeleteForMeProp,
}: UhmMessageActionsProps) {
  const { t } = useTranslation();
  const { activeChannel, syncMessages } = useChatCore();
  const { hasCapability } = useChannelCapabilities();
  const { setQuotedMessage, setEditingMessage, setForwardingMessage } = useChatComposer();
  const [isRetrying, setIsRetrying] = useState(false);
  const [isInfoOpen, setIsInfoOpen] = useState(false);
  const moreButton = useRef<HTMLButtonElement>(null);
  const showOtherActions = !infoOnly && message.type !== 'signal';

  const actions = useMessageActions(message, isOwnMessage);
  const isPollMessage = !!(message as any).poll_choices || !!(message as any).poll_type;

  if (isPollMessage) {
    actions.canReply = false;
    actions.canForward = false;
    actions.canEdit = false;
    actions.canCopy = false;
  }
  const canCancelPendingSend =
    isOwnMessage &&
    message.status === 'sending' &&
    Array.isArray(message.attachments) &&
    message.attachments.some((attachment: any) => attachment?.local_object_url && attachment?.upload_status);
  const canRetrySend = isOwnMessage && hasCapability('send-message') &&
    (message.status === 'error' || message.status === 'failed_offline');
  const isLocalFailedMessage =
    isOwnMessage &&
    (message.status === 'error' || message.status === 'failed_offline' || (message as any).status === 'failed') &&
    !(Number((message as any).msg_seq) > 0);

  /* --- Confirm dialog state for destructive actions --- */
  const [pendingDelete, setPendingDelete] = useState<{
    type: 'for_me' | 'for_everyone';
    execute: () => Promise<void>;
  } | null>(null);

  /* --- Default handlers --- */
  const handleReply = useCallback(() => {
    if (onReplyProp) onReplyProp(message);
    else setQuotedMessage(message);
  }, [message, onReplyProp, setQuotedMessage]);

  const handleForward = useCallback(() => {
    if (onForwardProp) onForwardProp(message);
    else setForwardingMessage(message);
  }, [message, onForwardProp, setForwardingMessage]);

  const handlePinToggle = useCallback(async () => {
    if (onPinToggleProp) {
      onPinToggleProp(message, actions.isPinned);
      return;
    }
    if (!activeChannel) return;
    try {
      if (actions.isPinned) await activeChannel.unpinMessage(message.id!);
      else await activeChannel.pinMessage(message.id!);
    } catch (err) {
      console.error('Failed to toggle pin', err);
    }
  }, [message, actions.isPinned, onPinToggleProp, activeChannel]);

  const handleEdit = useCallback(() => {
    if (onEditProp) onEditProp(message);
    else setEditingMessage(message);
  }, [message, onEditProp, setEditingMessage]);

  const handleCopy = useCallback(async () => {
    if (onCopyProp) {
      onCopyProp(message);
      return;
    }
    if (message.text) {
      try {
        await navigator.clipboard.writeText(message.text);
        toast.success(t('message_actions.copy_success', 'Copied to clipboard'));
      } catch (err) {
        console.error('Failed to copy text:', err);
      }
    }
  }, [message, onCopyProp, t]);

  const handleCancelPendingSend = useCallback(async () => {
    if (!activeChannel || !message.id) return;
    try {
      const channelWithCancellation = activeChannel as any;
      const cancelPendingSend =
        channelWithCancellation.cancelPendingAttachmentSend || channelWithCancellation.cancelPendingE2eeSend;
      if (typeof cancelPendingSend !== 'function') throw new Error('Pending-send cancellation is unavailable');
      await cancelPendingSend.call(channelWithCancellation, message.id);
      syncMessages();
      toast.success(t('message_actions.cancel_send_success', 'Send canceled'));
    } catch (err) {
      console.error('Failed to cancel pending send', err);
      toast.error(t('message_actions.cancel_send_error', 'Could not cancel send'));
    }
  }, [activeChannel, message.id, syncMessages, t]);

  const handleRetrySend = useCallback(async () => {
    if (!activeChannel || !message.id || isRetrying) return;
    setIsRetrying(true);
    try {
      await activeChannel.retryMessage(message.id);
    } catch (err) {
      toast.error(t('message_actions.retry_error', 'Could not retry this message'));
    } finally {
      syncMessages();
      setIsRetrying(false);
    }
  }, [activeChannel, message.id, isRetrying, syncMessages, t]);

  /* --- Actual delete logic (called after confirm) --- */
  const executeDeleteForEveryone = useCallback(async () => {
    if (!activeChannel) return;
    try {
      if (onDeleteProp) {
        onDeleteProp(message);
      } else {
        await activeChannel.deleteMessage(message.id!);
      }
      syncMessages();

      if (isPollMessage) {
        let question = message.text || t('chat.poll', 'Poll');
        if (question.length > 30) {
          question = question.substring(0, 30) + '...';
        }
        await activeChannel.sendMessage({
          text: t('chat.poll_deleted_notification', 'deleted the poll: "{{question}}"', { question }),
        } as any);
      }
    } catch (err) {
      console.error('Failed to delete message', err);
    }
  }, [message, onDeleteProp, activeChannel, isPollMessage, t, syncMessages]);

  const executeDeleteForMe = useCallback(async () => {
    if (onDeleteForMeProp) {
      onDeleteForMeProp(message);
      return;
    }
    if (!activeChannel) return;
    try {
      await activeChannel.deleteMessageForMe(message.id!, message);
      syncMessages();
    } catch (err) {
      console.error('Failed to delete message for me', err);
    }
  }, [message, onDeleteForMeProp, activeChannel, syncMessages]);

  /* --- Handlers that open the confirm dialog --- */
  const handleDeleteForEveryone = useCallback(() => {
    setPendingDelete({ type: 'for_everyone', execute: executeDeleteForEveryone });
  }, [executeDeleteForEveryone]);

  const handleDeleteForMe = useCallback(() => {
    setPendingDelete({ type: 'for_me', execute: executeDeleteForMe });
  }, [executeDeleteForMe]);

  const handleConfirmDelete = useCallback(async () => {
    if (pendingDelete) {
      await pendingDelete.execute();
      setPendingDelete(null);
    }
  }, [pendingDelete]);

  const handleCancelDelete = useCallback(() => {
    setPendingDelete(null);
  }, []);

  return (
    <>
      <div
        className={`ermis-message-list__actions !bg-transparent !border-none !shadow-none !p-0 !gap-4 ${
          isOwnMessage ? 'flex-row-reverse' : 'flex-row'
        }`}
      >
        {/* Action Buttons Wrapper (mimicking the original .ermis-message-list__actions style) */}
        <div className="flex items-center gap-0.5 bg-white dark:bg-[#202022] border border-zinc-200 dark:border-zinc-800 rounded-md p-0.5 shadow-[0_1px_2px_rgba(0,0,0,0.05)]">
          {/* Reply */}
          {showOtherActions && actions.canReply && (
            <button
              type="button"
              className="inline-flex items-center justify-center w-7 h-7 rounded-md text-zinc-500 dark:text-zinc-400 hover:text-primary hover:bg-primary/10 hover:shadow-sm dark:hover:text-purple-400 dark:hover:bg-purple-500/15 transition-all duration-200 ease-out active:scale-90 disabled:opacity-30 disabled:pointer-events-none"
              onClick={handleReply}
              title={t('message_actions.reply', 'Reply')}
              disabled={!actions.hasCapReply}
            >
              <MessageSquareQuote className="w-[15px] h-[15px]" />
            </button>
          )}

          {/* Reaction */}
          {showOtherActions && !isPollMessage && !isLocalFailedMessage && (
            <MessageQuickReactions message={message} isOwnMessage={isOwnMessage} disabled={!actions.hasCapReact} />
          )}

          {/* Forward */}
          {showOtherActions && actions.canForward && (
            <button
              type="button"
              className="inline-flex items-center justify-center w-7 h-7 rounded-md text-zinc-500 dark:text-zinc-400 hover:text-primary hover:bg-primary/10 hover:shadow-sm dark:hover:text-purple-400 dark:hover:bg-purple-500/15 transition-all duration-200 ease-out active:scale-90 disabled:opacity-30 disabled:pointer-events-none"
              onClick={handleForward}
              title={t('message_actions.forward', 'Forward')}
              disabled={!actions.hasCapQuote}
            >
              <Forward className="w-[15px] h-[15px]" />
            </button>
          )}

          {/* More Actions Dropdown */}
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <button
                type="button"
                ref={moreButton}
                aria-label={t('message_actions.more', 'More')}
                className="inline-flex !bg-none items-center justify-center w-7 h-7 rounded-md text-zinc-500 dark:text-zinc-400 hover:text-primary hover:bg-primary/10 hover:shadow-sm dark:hover:text-purple-400 dark:hover:bg-purple-500/15 transition-all duration-200 ease-out active:scale-90"
                title={t('message_actions.more', 'More')}
                onClick={(e) => e.stopPropagation()}
              >
                <MoreHorizontal className="w-[15px] h-[15px]" />
              </button>
            </DropdownMenuTrigger>

            <DropdownMenuContent
              align={isOwnMessage ? 'end' : 'start'}
              sideOffset={6}
              className="min-w-[180px] p-1"
              onCloseAutoFocus={(event) => { if (isInfoOpen) event.preventDefault(); }}
            >
              <DropdownMenuItem
                className="flex items-center gap-2.5 px-2.5 py-2 text-[13px] rounded-md cursor-pointer"
                onSelect={() => setIsInfoOpen(true)}
              >
                <Info className="w-4 h-4" />
                <span>{t('message_info.action')}</span>
              </DropdownMenuItem>
              {showOtherActions && (
                <>
                  {/* Cancel a pending local attachment send */}
                  {canCancelPendingSend && (
                    <DropdownMenuItem
                      className="flex items-center gap-2.5 px-2.5 py-2 text-[13px] rounded-md cursor-pointer text-red-600 dark:text-red-400 focus:text-red-600 dark:focus:text-red-400 focus:bg-red-50 dark:focus:bg-red-950/30 transition-colors"
                      onClick={handleCancelPendingSend}
                    >
                      <XCircle className="w-4 h-4" />
                      <span>{t('message_actions.cancel_send', 'Cancel send')}</span>
                    </DropdownMenuItem>
                  )}

                  {canCancelPendingSend &&
                    (actions.canPin ||
                      actions.canEdit ||
                      actions.canCopy ||
                      actions.canDelete ||
                      actions.canDeleteForMe) && <DropdownMenuSeparator className="my-1" />}

                  {canRetrySend && (
                    <DropdownMenuItem
                      className="flex items-center gap-2.5 px-2.5 py-2 text-[13px] rounded-md cursor-pointer"
                      onClick={handleRetrySend}
                      disabled={isRetrying}
                    >
                      <RotateCw className={`w-4 h-4 ${isRetrying ? 'animate-spin' : ''}`} />
                      <span>{t('message_actions.retry_send', 'Retry send')}</span>
                    </DropdownMenuItem>
                  )}
                  {canRetrySend && <DropdownMenuSeparator className="my-1" />}

                  {/* Pin */}
                  {actions.canPin && (
                    <DropdownMenuItem
                      className="flex items-center gap-2.5 px-2.5 py-2 text-[13px] rounded-md cursor-pointer transition-colors"
                      onClick={handlePinToggle}
                      disabled={!actions.hasCapPin}
                    >
                      {actions.isPinned ? (
                        <PinOff className="w-4 h-4 text-zinc-500 dark:text-zinc-400" />
                      ) : (
                        <Pin className="w-4 h-4 text-zinc-500 dark:text-zinc-400" />
                      )}
                      <span>
                        {actions.isPinned ? t('message_actions.unpin', 'Unpin') : t('message_actions.pin', 'Pin')}
                      </span>
                    </DropdownMenuItem>
                  )}

                  {/* Edit */}
                  {actions.canEdit && (
                    <DropdownMenuItem
                      className="flex items-center gap-2.5 px-2.5 py-2 text-[13px] rounded-md cursor-pointer transition-colors"
                      onClick={handleEdit}
                      disabled={!actions.hasCapEdit}
                    >
                      <Pencil className="w-4 h-4 text-zinc-500 dark:text-zinc-400" />
                      <span>{t('message_actions.edit', 'Edit')}</span>
                    </DropdownMenuItem>
                  )}

                  {/* Copy */}
                  {actions.canCopy && (
                    <DropdownMenuItem
                      className="flex items-center gap-2.5 px-2.5 py-2 text-[13px] rounded-md cursor-pointer transition-colors"
                      onClick={handleCopy}
                    >
                      <Copy className="w-4 h-4 text-zinc-500 dark:text-zinc-400" />
                      <span>{t('message_actions.copy', 'Copy')}</span>
                    </DropdownMenuItem>
                  )}

                  {/* Separator before danger */}
                  {(actions.canPin || actions.canEdit || actions.canCopy) &&
                    (actions.canDelete || actions.canDeleteForMe) && <DropdownMenuSeparator className="my-1" />}

                  {/* Delete for me */}
                  {actions.canDeleteForMe && (
                    <DropdownMenuItem
                      className="flex items-center gap-2.5 px-2.5 py-2 text-[13px] rounded-md cursor-pointer text-red-600 dark:text-red-400 focus:text-red-600 dark:focus:text-red-400 focus:bg-red-50 dark:focus:bg-red-950/30 transition-colors"
                      onClick={handleDeleteForMe}
                      disabled={!actions.hasCapDeleteForMe}
                    >
                      <Trash2 className="w-4 h-4" />
                      <span>{t('message_actions.delete_for_me', 'Delete for me')}</span>
                    </DropdownMenuItem>
                  )}

                  {/* Delete for everyone */}
                  {actions.canDelete && (
                    <DropdownMenuItem
                      className="flex items-center gap-2.5 px-2.5 py-2 text-[13px] rounded-md cursor-pointer text-red-600 dark:text-red-400 focus:text-red-600 dark:focus:text-red-400 focus:bg-red-50 dark:focus:bg-red-950/30 transition-colors"
                      onClick={handleDeleteForEveryone}
                      disabled={!actions.hasCapDelete}
                    >
                      <Trash2 className="w-4 h-4" />
                      <span>{t('message_actions.delete_for_everyone', 'Delete for everyone')}</span>
                    </DropdownMenuItem>
                  )}
                </>
              )}
            </DropdownMenuContent>
          </DropdownMenu>
        </div>

        {/* Timestamp */}
        {showOtherActions && (
          <span className="text-[12px] text-zinc-400 font-medium select-none whitespace-nowrap">
            {new Date(message.created_at || '').toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
          </span>
        )}
      </div>

      {isInfoOpen && (
        <UhmMessageInfoDialog
          message={message}
          onClose={() => setIsInfoOpen(false)}
          onCloseAutoFocus={(event) => {
            event.preventDefault();
            moreButton.current?.focus();
          }}
        />
      )}

      {/* Delete confirmation dialog */}
      {pendingDelete && (
        <UhmConfirmDialog
          isOpen={true}
          onConfirm={handleConfirmDelete}
          onCancel={handleCancelDelete}
          title={
            pendingDelete.type === 'for_everyone'
              ? t('message_actions.confirm_delete_everyone_title', 'Delete for everyone')
              : t('message_actions.confirm_delete_for_me_title', 'Delete for me')
          }
          message={
            pendingDelete.type === 'for_everyone'
              ? t(
                  'message_actions.confirm_delete_everyone_message',
                  'This message will be permanently deleted for all participants. This action cannot be undone.',
                )
              : t(
                  'message_actions.confirm_delete_for_me_message',
                  'This message will be removed from your view. Other participants can still see it.',
                )
          }
          confirmLabel={t('message_actions.confirm_delete_yes', 'Delete')}
          cancelLabel={t('actions.confirm_cancel', 'Cancel')}
          isDanger
        />
      )}
    </>
  );
}

export function UhmMessageInfoActions(props: Pick<UhmMessageActionsProps, 'message' | 'isOwnMessage'>) {
  return <UhmMessageActions {...props} infoOnly />;
}
