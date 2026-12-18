import { countMessageCharacters, resolveMaxMessageLength } from '@ermis-network/ermis-chat-sdk';
import { useUIStore } from '@/store/useUIStore';
import {
  EditPreview,
  FilesPreview,
  MentionSuggestions,
  PreviewOverlay,
  ReplyPreview,
  buildUserMap,
  getMentionHtml,
  getUserDisplayName,
  replaceMentionsForPreview,
  useBannedState,
  useBlockedState,
  useChannelCapabilities,
  useChatComposer,
  useChatCore,
  useDragAndDrop,
  useFileUpload,
  useMentions,
  useMessageSend,
  usePendingState,
  usePreviewState,
  isGroupChannel,
} from '@ermis-network/ermis-chat-react';
import { Cat, Mic, Plus, SendHorizonal, Smile, Trash2, BarChart2, Film, Play, Pause, SkipForward, Music } from 'lucide-react';
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import ReactDOM from 'react-dom';
import { useTranslation } from 'react-i18next';
import { MultiRecorder } from 'react-ts-audio-recorder';
import pcmWorkletUrl from 'react-ts-audio-recorder/assets/pcm-worklet.js?url';

import { SecureSessionBanner } from './SecureSessionBanner';
import { deriveSecureSessionState, secureSessionScope } from './secureSessionNotice';
import { UhmDragAndDropOverlay } from './UhmDragAndDropOverlay';
import { UhmCreatePollModal } from './UhmCreatePollModal';
import { UhmSlashCommandSuggestions, type SlashCommandItem } from './UhmSlashCommandSuggestions';

export type UhmMessageInputProps = {
  dragAndDropLabel?: string;
  DragAndDropOverlayComponent?: React.ComponentType<{ dragAndDropLabel: string }>;
};

export const UhmMessageInput: React.FC<UhmMessageInputProps> = ({
  dragAndDropLabel,
  DragAndDropOverlayComponent = UhmDragAndDropOverlay,
}) => {
  const { t } = useTranslation();
  const { client, activeChannel, syncMessages, setDraft, getDraft } = useChatCore();
  const {
    quotedMessage,
    setQuotedMessage,
    editingMessage,
    setEditingMessage,
  } = useChatComposer();
  const { isBanned } = useBannedState(activeChannel, client.userID);
  const { isBlocked } = useBlockedState(activeChannel, client.userID);
  const { isPending } = usePendingState(activeChannel, client.userID);
  const { isPreviewMode } = usePreviewState(activeChannel, client.userID);

  const editableRef = useRef<HTMLDivElement>(null);
  const [hasContent, setHasContent] = useState(false);
  const prevChannelCidRef = useRef<string | null>(null);

  const { hasCapability } = useChannelCapabilities();
  const isClosedTopic = activeChannel?.data?.is_closed_topic === true;

  // Permissions
  const canSendMessage = hasCapability('send-message');
  const canSendLinks = hasCapability('send-links');

  const scope = activeChannel ? secureSessionScope(activeChannel) : '';
  const encrypted = activeChannel?.data?.mls_enabled === true ||
    (scope !== activeChannel?.cid && client.activeChannels?.[scope]?.data?.mls_enabled === true);
  const readSecureReadiness = (observedState?: string | { state?: string; reason?: string; retryable?: boolean }) => {
    const channelInitialized = Boolean(activeChannel?.initialized);
    if (!encrypted) return { ready: channelInitialized, verified: channelInitialized };
    const manager = client.encryptionManager;
    const managerInitialized = Boolean(manager?.initialized === true && manager.userId === client.userID);
    const e2eeState = managerInitialized
      ? (observedState !== undefined
        ? (typeof observedState === 'string' ? { state: observedState } : observedState)
        : manager!.getE2eeState(scope))
      : null;
    const derived = deriveSecureSessionState({
      encrypted: true,
      channelInitialized,
      managerInitialized,
      rawReadiness: (client as any).getChannelSessionReadiness?.(activeChannel?.cid),
      e2eeState,
      observed: managerInitialized ? (manager as any).getMlsRecoveryPresentation?.(scope) : undefined,
      syncing: managerInitialized ? Boolean(manager!.isSyncing?.()) : true,
      canEnqueue: managerInitialized ? manager!.canEnqueueApplicationSend?.(scope) === true : false,
    });
    return { ready: derived.composerReady, verified: derived.verifiedReady };
  };
  const [readiness, setReadiness] = useState(() => ({ client, user: client.userID, scope, ...readSecureReadiness() }));
  const secure = readiness.client === client && readiness.user === client.userID && readiness.scope === scope
    ? readiness : readSecureReadiness();
  const secureReady = secure.ready;
  useEffect(() => {
    const user = client.userID;
    let disposed = false;
    let localState: { unsubscribe: () => void } | undefined;
    const publish = (observedState?: string | { state?: string; reason?: string; retryable?: boolean }) => {
      if (disposed || client.userID !== user) return;
      const next = readSecureReadiness(observedState);
      setReadiness(previous => previous.client === client && previous.user === user &&
        previous.scope === scope && previous.ready === next.ready && previous.verified === next.verified
        ? previous : { client, user, scope, ...next });
    };
    const update = () => publish();
    const observeLocalState = () => {
      if (disposed || client.userID !== user) return;
      localState?.unsubscribe();
      localState = activeChannel?.cid
        ? client.encryptionManager?.subscribeE2eeState(activeChannel.cid, (snapshot: { state: string; reason?: string; retryable?: boolean }) => publish(snapshot))
        : undefined;
      update();
    };
    const subscriptions = ['e2ee.channel_ready','e2ee.sync_state','e2ee.session_progress','e2ee.state_changed','e2ee.recovery_presentation_changed','channel.updated']
      .map(type => client.on(type as any, update));
    subscriptions.push(client.on('e2ee.initialized' as any, observeLocalState));
    observeLocalState();
    if (activeChannel?.cid && !isPending) client.prioritizeChannelReadiness(activeChannel.cid);
    return () => {
      disposed = true;
      localState?.unsubscribe();
      subscriptions.forEach(subscription => subscription.unsubscribe());
    };
  }, [client, client.userID, activeChannel?.cid, activeChannel?.initialized, encrypted, scope, isPending]);

  const [keywordError, setKeywordError] = useState<string | null>(null);
  const [errorType, setErrorType] = useState<'maxChars' | 'links' | 'maxAttachments' | null>(null);

  // Voice Recording state
  const [isRecording, setIsRecording] = useState(false);
  const [recordingTime, setRecordingTime] = useState(0);
  const [isUploadingVoice, setIsUploadingVoice] = useState(false);
  const [recordedBlob, setRecordedBlob] = useState<Blob | null>(null);
  const [recordedUrl, setRecordedUrl] = useState<string | null>(null);
  const recorderRef = useRef<MultiRecorder | null>(null);
  const timerRef = useRef<number | null>(null);

  // Poll creation modal state
  const [isPollOpen, setIsPollOpen] = useState(false);

  // Slash command autocomplete & suggestions state
  const [slashQuery, setSlashQuery] = useState<string | null>(null);
  const [slashHighlightIndex, setSlashHighlightIndex] = useState(0);

  const slashCommands = useMemo<SlashCommandItem[]>(
    () => [
      {
        command: '/start',
        label: t('music.cmd_start_label', 'Bắt đầu / Tiếp tục phát'),
        description: t('music.cmd_start_desc', 'Bắt đầu hoặc tiếp tục phát nhạc'),
        icon: Play,
        action: 'send',
      },
      {
        command: '/stop',
        label: t('music.cmd_stop_label', 'Tạm dừng nhạc'),
        description: t('music.cmd_stop_desc', 'Tạm dừng bài hát đang phát'),
        icon: Pause,
        action: 'send',
      },
      {
        command: '/next',
        label: t('music.cmd_next_label', 'Chuyển bài tiếp theo'),
        description: t('music.cmd_next_desc', 'Bỏ qua và phát bài tiếp theo'),
        icon: SkipForward,
        action: 'send',
      },
      {
        command: '/play',
        label: t('music.cmd_play_label', 'Phát nhạc'),
        description: t('music.cmd_play_desc', 'Tiếp tục phát nhạc'),
        icon: Music,
        action: 'send',
      },
      {
        command: '/poll',
        label: t('music.cmd_poll_label', 'Tạo bình chọn'),
        description: t('music.cmd_poll_desc', 'Tạo cuộc bình chọn mới'),
        icon: BarChart2,
        action: 'poll',
      },
    ],
    [t],
  );

  const filteredSlashCommands = useMemo(() => {
    if (slashQuery === null) return [];
    if (!slashQuery) return slashCommands;
    return slashCommands.filter(
      (c) =>
        c.command.slice(1).toLowerCase().startsWith(slashQuery) ||
        c.label.toLowerCase().includes(slashQuery) ||
        c.command.toLowerCase().includes(slashQuery),
    );
  }, [slashQuery, slashCommands]);

  const handleSelectSlashCommand = useCallback(
    async (cmd: SlashCommandItem, mode: 'send' | 'fill') => {
      setSlashQuery(null);

      if (cmd.action === 'poll') {
        if (editableRef.current) editableRef.current.innerHTML = '';
        setHasContent(false);
        setIsPollOpen(true);
        return;
      }

      if (mode === 'send') {
        if (editableRef.current) editableRef.current.innerHTML = '';
        setHasContent(false);
        if (activeChannel) {
          try {
            await activeChannel.sendMessage({
              text: cmd.command,
            });
            syncMessages();
          } catch (err) {
            console.error('Failed to send slash command:', err);
          }
        }
        if (editableRef.current) editableRef.current.focus();
      } else {
        if (editableRef.current) {
          editableRef.current.textContent = cmd.command;
          setHasContent(true);
          const sel = window.getSelection();
          const range = document.createRange();
          range.selectNodeContents(editableRef.current);
          range.collapse(false);
          sel?.removeAllRanges();
          sel?.addRange(range);
          editableRef.current.focus();
        }
      }
    },
    [activeChannel, syncMessages],
  );

  useEffect(() => {
    return () => {
      if (timerRef.current) clearInterval(timerRef.current);
      if (recorderRef.current) recorderRef.current.close();
    };
  }, []);

  const formatTime = (seconds: number) => {
    const m = Math.floor(seconds / 60);
    const s = seconds % 60;
    return `${m}:${s.toString().padStart(2, '0')}`;
  };

  const cancelRecording = useCallback(() => {
    if (recorderRef.current) {
      recorderRef.current.close();
      recorderRef.current = null;
    }
    setRecordedUrl((prev) => {
      if (prev) URL.revokeObjectURL(prev);
      return null;
    });
    setIsRecording(false);
    setRecordingTime(0);
    setIsUploadingVoice(false);
    setRecordedBlob(null);
    if (timerRef.current) clearInterval(timerRef.current);
  }, []);

  const sendVoiceMessage = async () => {
    if (!recordedBlob || !activeChannel) return;

    setIsUploadingVoice(true);
    try {
      const file = new File([recordedBlob], `Voice_Message.wav`, { type: 'audio/wav' });
      const isE2eeChannel =
        typeof (activeChannel as any)._isEffectiveE2ee === 'function'
          ? (activeChannel as any)._isEffectiveE2ee()
          : activeChannel.data?.mls_enabled === true;

      if (isE2eeChannel) {
        const encryptionMgr = (activeChannel as any).getClient?.().encryptionManager;
        if (!encryptionMgr?.initialized) {
          throw new Error('E2EE voice messages require an initialized encryption manager');
        }
      }
      await (activeChannel as any).enqueueAttachmentMessage({ text: '' }, [file], {
        displayOverrides: new Map([
          [
            0,
            {
              attachment_type: 'voiceRecording',
              duration: recordingTime,
              waveform_data: [],
            },
          ],
        ]),
      });
      syncMessages();
      cancelRecording();
    } catch (err) {
      console.error('Failed to send voice message:', err);
      setIsUploadingVoice(false);
    }
  };

  const toggleRecording = async () => {
    if (isRecording) {
      if (!recorderRef.current) return;
      try {
        const blob = await recorderRef.current.stopRecording();
        setRecordedBlob(blob);
        setRecordedUrl(URL.createObjectURL(blob));
      } catch (err) {
        console.error('Failed to process voice message:', err);
      } finally {
        recorderRef.current.close();
        recorderRef.current = null;
        setIsRecording(false);
        if (timerRef.current) clearInterval(timerRef.current);
      }
    } else {
      try {
        const recorder = new MultiRecorder({
          format: 'wav',
          workletURL: pcmWorkletUrl,
        });
        await recorder.init();
        await recorder.startRecording();
        recorderRef.current = recorder;
        setIsRecording(true);
        setRecordingTime(0);
        timerRef.current = window.setInterval(() => {
          setRecordingTime((prev) => prev + 1);
        }, 1000);
      } catch (err) {
        console.error('Failed to start recording:', err);
      }
    }
  };

  // File Upload Hook
  const {
    files,
    setFiles,
    fileInputRef,
    handleFilesSelected: rawHandleFilesSelected,
    handleRemoveFile: rawHandleRemoveFile,
    handleAttachClick,
    cleanupFiles,
    maxAttachments,
  } = useFileUpload({
    activeChannel,
    editableRef,
    setHasContent,
    onLimitExceeded: () => {
      setErrorType('maxAttachments');
    },
  });

  const handleFilesSelected = useCallback(
    (selectedFiles: FileList | File[] | null) => {
      const accepted = rawHandleFilesSelected(selectedFiles);
      if (accepted && errorType === 'maxAttachments') {
        setErrorType(null);
      }
    },
    [rawHandleFilesSelected, errorType],
  );

  const handleRemoveFile = useCallback(
    (id: string) => {
      rawHandleRemoveFile(id);
      if (errorType === 'maxAttachments') {
        setErrorType(null);
      }
    },
    [rawHandleRemoveFile, errorType],
  );

  const maxMessageLength = resolveMaxMessageLength(
    (activeChannel as any)?.getMaxMessageLength?.() ?? (client as any)?.options?.maxMessageLength,
  );

  // Refresh error message when language changes
  useEffect(() => {
    if (errorType === 'maxChars') {
      setKeywordError(
        t('chat.maxCharsExceeded', 'Message blocked: Maximum {{max}} characters allowed.', {
          max: maxMessageLength,
        }),
      );
    } else if (errorType === 'links') {
      setKeywordError(t('chat.linksDisabled', 'Message blocked: Sending links is disabled for members.'));
    } else if (errorType === 'maxAttachments') {
      setKeywordError(
        t('chat.maxAttachmentsExceeded', 'Message blocked: Maximum {{max}} attachments allowed per message.', {
          max: maxAttachments,
        }),
      );
    } else {
      setKeywordError(null);
    }
  }, [t, errorType, maxAttachments, maxMessageLength]);

  const filesRef = useRef(files);
  filesRef.current = files;

  const { isDragging } = useDragAndDrop(handleFilesSelected, !secureReady || !canSendMessage || !!editingMessage);

  // Mentions
  const members = useMemo(() => {
    if (!activeChannel) return [];
    const list = [];
    const stateMembers = activeChannel?.state?.members as
      | Record<string, { user?: { name?: string; avatar?: string }; user_id?: string }>
      | undefined;
    if (stateMembers && typeof stateMembers === 'object') {
      for (const [id, memberVal] of Object.entries(stateMembers)) {
        list.push({
          id,
          name: getUserDisplayName(memberVal?.user, memberVal?.user_id || id),
          avatar: memberVal?.user?.avatar,
        });
      }
    }
    return list;
  }, [activeChannel, activeChannel?.state?.members]);

  const {
    showSuggestions,
    filteredMembers,
    highlightIndex,
    handleInput: mentionHandleInput,
    handleKeyDown: mentionHandleKeyDown,
    selectMention,
    buildPayload,
    reset: resetMentions,
  } = useMentions({
    members,
    currentUserId: client.userID,
    editableRef,
  });

  // Message Send Hook
  const { sending, handleSend: submitMessage } = useMessageSend({
    activeChannel,
    editableRef,
    files,
    setFiles,
    hasContent,
    setHasContent,
    isTeamChannel: true,
    buildPayload,
    reset: resetMentions,
    syncMessages,
    onSend: () => {
      // Clear draft after successful send
      if (activeChannel?.cid) {
        setDraft(activeChannel.cid, { html: '', files: [] });
      }
    },
    onBeforeSend: async (text: string, attachments) => {
      if (attachments.length > maxAttachments) {
        setErrorType('maxAttachments');
        return false;
      }

      // Keyword validation (links)
      if (!canSendLinks && text) {
        const urlRegex = /(https?:\/\/[^\s]+)|(www\.[^\s]+)|([a-zA-Z0-9-]+\.[a-zA-Z]{2,}(\/[^\s]*)?)/i;
        if (urlRegex.test(text)) {
          setErrorType('links');
          return false;
        }
      }

      // Max Characters validation (default 10000 Unicode chars)
      const charCount = countMessageCharacters(text);
      if (text && charCount > maxMessageLength) {
        setErrorType('maxChars');
        return false;
      }

      return true;
    },
    quotedMessage,
    clearQuotedMessage: () => setQuotedMessage(null),
    editingMessage,
    clearEditingMessage: () => setEditingMessage(null),
    maxAttachments,
    onAttachmentLimitExceeded: () => {
      setErrorType('maxAttachments');
    },
  });
  const isBlockingKeywordError =
    Boolean(keywordError) && (errorType !== 'maxAttachments' || files.length > maxAttachments);

  const handleSend = useCallback(() => {
    if (errorType === 'maxAttachments' && files.length <= maxAttachments) {
      setErrorType(null);
    }
    if (secureReady) submitMessage();
  }, [secureReady, submitMessage, errorType, files.length, maxAttachments]);
  const handleInput = useCallback(() => {
    const el = editableRef.current;
    if (!el) return;

    // Normalize empty state for placeholder to work (fix browser leaving <br> or whitespace)
    if (el.textContent === '' && el.innerHTML !== '') {
      el.innerHTML = '';
    }

    const content = el.textContent?.trim() ?? '';
    setHasContent(content.length > 0 || files.length > 0);

    // Real-time character count check
    if (countMessageCharacters(content) > maxMessageLength) {
      setErrorType('maxChars');
    } else if (errorType === 'maxChars') {
      setErrorType(null);
    }

    // Slash command detection for group channels
    if (activeChannel && isGroupChannel(activeChannel) && content.startsWith('/') && !content.includes(' ')) {
      const q = content.slice(1).toLowerCase();
      setSlashQuery(q);
      setSlashHighlightIndex(0);
    } else {
      setSlashQuery(null);
    }

    mentionHandleInput();
    activeChannel?.keystroke();
  }, [mentionHandleInput, files.length, activeChannel, t, errorType, maxMessageLength]);

  const handleKeyDown = useCallback(
    (e: React.KeyboardEvent) => {
      if (e.nativeEvent.isComposing) return;

      if (e.key === 'Escape') {
        if (slashQuery !== null) {
          setSlashQuery(null);
          return;
        }
        if (editingMessage) {
          setEditingMessage(null);
          cleanupFiles();
          setFiles([]);
          setHasContent(false);
          resetMentions();
          if (editableRef.current) editableRef.current.innerHTML = '';
          return;
        }
        if (quotedMessage) {
          setQuotedMessage(null);
          return;
        }
      }
      const consumed = mentionHandleKeyDown(e);
      if (consumed) return;

      // Slash command navigation
      if (slashQuery !== null && filteredSlashCommands.length > 0) {
        if (e.key === 'ArrowDown') {
          e.preventDefault();
          setSlashHighlightIndex((prev) => (prev < filteredSlashCommands.length - 1 ? prev + 1 : 0));
          return;
        }
        if (e.key === 'ArrowUp') {
          e.preventDefault();
          setSlashHighlightIndex((prev) => (prev > 0 ? prev - 1 : filteredSlashCommands.length - 1));
          return;
        }
        if (e.key === 'Enter') {
          e.preventDefault();
          const targetCmd = filteredSlashCommands[slashHighlightIndex] || filteredSlashCommands[0];
          if (targetCmd) {
            handleSelectSlashCommand(targetCmd, 'send');
          }
          return;
        }
        if (e.key === 'Tab') {
          e.preventDefault();
          const targetCmd = filteredSlashCommands[slashHighlightIndex] || filteredSlashCommands[0];
          if (targetCmd) {
            handleSelectSlashCommand(targetCmd, 'fill');
          }
          return;
        }
        if (e.key === 'Escape') {
          e.preventDefault();
          setSlashQuery(null);
          return;
        }
      }

      if (e.key === 'Enter' && !e.shiftKey) {
        e.preventDefault();
        if (!isBlockingKeywordError) {
          handleSend();
        }
      }
    },
    [
      mentionHandleKeyDown,
      slashQuery,
      filteredSlashCommands,
      slashHighlightIndex,
      handleSelectSlashCommand,
      handleSend,
      editingMessage,
      quotedMessage,
      setEditingMessage,
      setQuotedMessage,
      resetMentions,
      cleanupFiles,
      setFiles,
      setHasContent,
      isBlockingKeywordError,
    ],
  );

  const handlePaste = useCallback(
    (e: React.ClipboardEvent) => {
      e.preventDefault();
      if (e.clipboardData.files && e.clipboardData.files.length > 0) {
        if (canSendMessage && !editingMessage) {
          handleFilesSelected(e.clipboardData.files);
        }
        return;
      }
      const plainText = e.clipboardData.getData('text/plain');
      if (plainText) {
        document.execCommand('insertText', false, plainText);
      }
    },
    [canSendMessage, editingMessage, handleFilesSelected],
  );

  // --- Code Format Context Menu ---
  const CODE_LANGUAGES = [
    { label: 'Plain', value: '' },
    { label: 'JavaScript', value: 'javascript' },
    { label: 'TypeScript', value: 'typescript' },
    { label: 'Python', value: 'python' },
    { label: 'JSON', value: 'json' },
    { label: 'HTML/CSS', value: 'html' },
    { label: 'Bash', value: 'bash' },
    { label: 'SQL', value: 'sql' },
    { label: 'Go', value: 'go' },
    { label: 'Rust', value: 'rust' },
    { label: 'Java', value: 'java' },
    { label: 'C/C++', value: 'cpp' },
  ] as const;

  const [codeMenu, setCodeMenu] = useState<{ x: number; y: number; selectedText: string; range: Range } | null>(null);

  const handleContextMenu = useCallback(
    (e: React.MouseEvent) => {
      const selection = window.getSelection();
      const selectedText = selection?.toString() || '';
      if (!selectedText.trim()) return; // Only show when text is selected

      e.preventDefault();
      const range = selection!.getRangeAt(0).cloneRange();
      setCodeMenu({ x: e.clientX, y: e.clientY, selectedText, range });
    },
    [],
  );

  const handleFormatAsCode = useCallback(
    (lang: string) => {
      if (!codeMenu || !editableRef.current) {
        setCodeMenu(null);
        return;
      }

      const { selectedText, range } = codeMenu;
      const codeText = `\`\`\`${lang}\n${selectedText}\n\`\`\``;

      // Restore selection and replace
      const selection = window.getSelection();
      if (selection) {
        selection.removeAllRanges();
        selection.addRange(range);
        // Delete the selected content and insert formatted text
        range.deleteContents();
        const textNode = document.createTextNode(codeText);
        range.insertNode(textNode);
        // Move cursor to end
        range.setStartAfter(textNode);
        range.setEndAfter(textNode);
        selection.removeAllRanges();
        selection.addRange(range);
      }

      setCodeMenu(null);
      handleInput();
    },
    [codeMenu, handleInput],
  );

  // Close code menu on outside click
  useEffect(() => {
    if (!codeMenu) return;
    const handleClickOutside = () => setCodeMenu(null);
    const handleEscKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setCodeMenu(null);
    };
    document.addEventListener('mousedown', handleClickOutside);
    document.addEventListener('keydown', handleEscKey);
    return () => {
      document.removeEventListener('mousedown', handleClickOutside);
      document.removeEventListener('keydown', handleEscKey);
    };
  }, [codeMenu]);

  const handleEmojiSelect = useCallback(
    (emojiNative: string) => {
      const el = editableRef.current;
      if (el) {
        el.focus();
        const selection = window.getSelection();
        if (selection && selection.rangeCount > 0) {
          const range = selection.getRangeAt(0);
          range.deleteContents();
          const textNode = document.createTextNode(emojiNative);
          range.insertNode(textNode);
          range.setStartAfter(textNode);
          range.setEndAfter(textNode);
          selection.removeAllRanges();
          selection.addRange(range);
        } else {
          el.innerHTML += emojiNative;
        }
        handleInput();
      }
    },
    [handleInput],
  );

  const { openEmojiPicker, openStickerPicker, openGiphyPicker, closePickers, pickerAction } = useUIStore();

  useEffect(() => {
    if (activeChannel && editableRef.current) {
      editableRef.current.focus();
    }
  }, [activeChannel, quotedMessage, editingMessage]);

  // Draft save/restore + cleanup on channel switch
  useEffect(() => {
    // Save draft from PREVIOUS channel before switching
    if (prevChannelCidRef.current && editableRef.current) {
      const currentHtml = editableRef.current.innerHTML;
      setDraft(prevChannelCidRef.current, { html: currentHtml, files: filesRef.current });
    }

    // Clear attachments, mentions, pickers, and recording from previous channel
    resetMentions();
    setSlashQuery(null);
    setErrorType(null);
    closePickers();
    cancelRecording();
    // Do not revoke Object URLs here since we save files in drafts and need previews when returning
    setFiles([]);

    // Restore draft for NEW channel
    const newCid = activeChannel?.cid || null;
    prevChannelCidRef.current = newCid;

    if (newCid && editableRef.current) {
      const draft = getDraft(newCid);
      if (draft) {
        editableRef.current.innerHTML = draft.html;
        setFiles(draft.files || []);
        setHasContent(!!editableRef.current.textContent?.trim() || !!(draft.files && draft.files.length));
        // Move cursor to end of restored draft
        const sel = window.getSelection();
        const range = document.createRange();
        range.selectNodeContents(editableRef.current);
        range.collapse(false);
        sel?.removeAllRanges();
        sel?.addRange(range);
      } else {
        editableRef.current.innerHTML = '';
        setFiles([]);
        setHasContent(false);
      }
    } else {
      if (editableRef.current) editableRef.current.innerHTML = '';
      setFiles([]);
      setHasContent(false);
    }

    // Stop typing indicator on channel switch
    return () => {
      activeChannel?.stopTyping();
    };
  }, [activeChannel, setDraft, getDraft, cancelRecording, closePickers, resetMentions, setFiles]);

  useEffect(() => {
    if (editingMessage && editableRef.current) {
      const rawText = editingMessage.text || '';
      const userMap = buildUserMap(activeChannel?.state);
      const htmlText = rawText
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/\n/g, '<br>');

      editableRef.current.innerHTML = replaceMentionsForPreview(htmlText, editingMessage, userMap, getMentionHtml);

      const sel = window.getSelection();
      const range = document.createRange();
      range.selectNodeContents(editableRef.current);
      range.collapse(false);
      sel?.removeAllRanges();
      sel?.addRange(range);

      setFiles([]);
      setHasContent(!!editingMessage.text);
    }
  }, [editingMessage, setFiles, activeChannel?.state]);

  if (!activeChannel) return null;
  if (isPending) return null;

  if (isBanned) {
    return (
      <div className="p-4 m-4 bg-red-50 text-red-600 dark:bg-red-950/30 dark:text-red-400 rounded-xl text-center text-sm font-medium border border-red-200 dark:border-red-900/50">
        {t('chat.bannedLabel', 'You have been banned from this channel')}
      </div>
    );
  }

  if (isBlocked) {
    return (
      <div className="p-4 m-4 bg-zinc-100 text-zinc-600 dark:bg-zinc-800/50 dark:text-zinc-400 rounded-xl text-center text-sm font-medium border border-zinc-200 dark:border-zinc-800">
        {t('chat.blockedLabel', 'You have blocked this user. Unblock to send messages.')}
      </div>
    );
  }

  if (isClosedTopic) {
    return (
      <div className="p-4 m-4 bg-zinc-100 text-zinc-600 dark:bg-zinc-800/50 dark:text-zinc-400 rounded-xl text-center text-sm font-medium border border-zinc-200 dark:border-zinc-800">
        {t('chat.closedTopic', 'This topic is closed.')}
      </div>
    );
  }

  if (isPreviewMode) {
    return (
      <PreviewOverlay
        title={t('chat.previewTitle', 'You are viewing a public channel.')}
        buttonLabel={t('chat.joinChannel', 'Join Channel')}
        onJoin={() => activeChannel.acceptInvite('join').catch((e) => console.error(e))}
      />
    );
  }

  const isStillUploading = files.some((f) => f.status === 'uploading');
  const disabledInput = !canSendMessage || sending || isStillUploading || isUploadingVoice;
  const disabledSend = disabledInput || !secureReady;

  return (
    <div className="relative z-50 shrink-0">
      {encrypted && (
        <SecureSessionBanner key={JSON.stringify([client.userID, activeChannel.cid, scope])}
          client={client} channelCid={activeChannel.cid} scopeCid={scope} sendReady={secure.verified} composerReady={secureReady} canRecover={canSendMessage} />
      )}
      <div className="relative flex flex-col background-transparent transition-shadow">
        {quotedMessage && !editingMessage && (
          <div className="border-b border-zinc-100 dark:border-zinc-800/50 bg-zinc-50/50 dark:bg-black/20 p-2">
            <ReplyPreview
              message={quotedMessage}
              onDismiss={() => setQuotedMessage(null)}
              replyingToLabel={t('chat.replyingTo', 'Replying to')}
            />
          </div>
        )}

        {editingMessage && (
          <div className="border-b border-zinc-100 dark:border-zinc-800/50 bg-zinc-50/50 dark:bg-black/20 p-2">
            <EditPreview
              message={editingMessage}
              onDismiss={() => {
                setEditingMessage(null);
                resetMentions();
                setFiles([]);
                setHasContent(false);
                if (editableRef.current) editableRef.current.innerHTML = '';
              }}
              editingMessageLabel={t('chat.editingMessage', 'Editing message')}
            />
          </div>
        )}

        {files.length > 0 && (
          <div className="border-b border-zinc-100 dark:border-zinc-800/50 bg-zinc-50/50 dark:bg-black/20 p-2">
            <FilesPreview files={files} onRemove={handleRemoveFile} />
          </div>
        )}

        {keywordError && (
          <div className="px-4 py-2 text-xs font-medium text-red-600 bg-red-50/80 dark:bg-red-950/40 border-b border-red-100 dark:border-red-900/30 backdrop-blur-sm animate-in slide-in-from-top-1 duration-200">
            {keywordError}
          </div>
        )}

        <div className="px-4 pb-3 pt-1.5">
          <div className="relative flex min-w-0 items-end w-full max-w-full pl-2 pr-1.5 py-1.5 bg-zinc-100 dark:bg-zinc-800/50 border border-zinc-200 dark:border-zinc-700/50 rounded-3xl min-h-[44px]">
            {isRecording || recordedBlob || isUploadingVoice ? (
              <div className="flex flex-1 items-center justify-between w-full h-[32px] mb-[1px]">
                <style>{`
                  @keyframes audio-wave {
                    0% { height: 20%; opacity: 0.7; }
                    50% { height: 100%; opacity: 1; }
                    100% { height: 20%; opacity: 0.7; }
                  }
                  .animate-wave {
                    animation: audio-wave 1s ease-in-out infinite;
                    height: 20%;
                  }
                `}</style>

                {isRecording ? (
                  <>
                    {/* Left side: Pulsing Mic + Timer */}
                    <div className="flex items-center gap-2 pl-2">
                      <div className="flex items-center justify-center w-7 h-7 rounded-full bg-red-100 text-red-500 dark:bg-red-500/20 shadow-sm shrink-0">
                        <Mic className="w-3.5 h-3.5 animate-pulse" />
                      </div>
                      <span className="font-mono text-[14px] font-medium text-red-600 dark:text-red-400">
                        {formatTime(recordingTime)}
                      </span>
                    </div>

                    {/* Middle: Audio Wave */}
                    <div className="flex-1 flex justify-center items-center px-4">
                      <div className="flex items-center gap-[3px] h-5 w-full max-w-[150px] justify-center">
                        {Array.from({ length: 24 }).map((_, i) => (
                          <div
                            key={i}
                            className="w-[3px] bg-red-400 dark:bg-red-500 rounded-full animate-wave"
                            style={{
                              animationDelay: `${Math.random() * 0.5}s`,
                              animationDuration: `${0.8 + Math.random() * 0.4}s`,
                            }}
                          />
                        ))}
                      </div>
                    </div>
                  </>
                ) : recordedUrl ? (
                  <div className="flex-1 flex items-center gap-3 pl-2 pr-4">
                    <div className="flex items-center justify-center w-7 h-7 rounded-full bg-primary/10 text-primary shadow-sm shrink-0">
                      <Mic className="w-3.5 h-3.5" />
                    </div>
                    <audio src={recordedUrl} controls controlsList="nodownload" className="h-7 w-full outline-none" />
                  </div>
                ) : null}

                {/* Right side: Cancel & Send/Stop */}
                <div className="flex items-center gap-1 shrink-0">
                  <button
                    type="button"
                    onClick={cancelRecording}
                    disabled={isUploadingVoice}
                    className="inline-flex items-center justify-center w-8 h-8 text-zinc-500 hover:text-red-500 hover:bg-red-100 rounded-full dark:hover:bg-red-900/30 transition-colors disabled:opacity-50"
                    title={t('chat.cancelRecording', 'Cancel')}
                  >
                    <Trash2 className="w-4 h-4" />
                  </button>

                  <button
                    type="button"
                    onClick={isRecording ? toggleRecording : sendVoiceMessage}
                    disabled={isUploadingVoice}
                    className="inline-flex items-center justify-center w-8 h-8 text-white bg-primary rounded-full hover:bg-primary/90 transition-transform active:scale-95 disabled:opacity-50 shadow-sm"
                    title={isRecording ? t('chat.stopRecording', 'Stop') : t('chat.sendVoice', 'Send')}
                  >
                    {isUploadingVoice ? (
                      <span className="w-3 h-3 border-2 border-white border-t-transparent rounded-full animate-spin" />
                    ) : isRecording ? (
                      <span className="w-2.5 h-2.5 bg-white rounded-sm" />
                    ) : (
                      <SendHorizonal className="w-4 h-4 ml-0.5" />
                    )}
                  </button>
                </div>
              </div>
            ) : (
              <>
                {showSuggestions && (
                  <MentionSuggestions
                    members={filteredMembers}
                    highlightIndex={highlightIndex}
                    onSelect={selectMention}
                  />
                )}

                {slashQuery !== null && filteredSlashCommands.length > 0 && (
                  <UhmSlashCommandSuggestions
                    commands={filteredSlashCommands}
                    highlightIndex={slashHighlightIndex}
                    onHighlight={setSlashHighlightIndex}
                    onSelect={handleSelectSlashCommand}
                  />
                )}

                {/* Left Actions */}
                <div className="flex items-center shrink-0 mb-[2px] gap-1">
                  <input
                    ref={fileInputRef}
                    type="file"
                    multiple
                    className="hidden"
                    onChange={(e) => {
                      handleFilesSelected(e.target.files);
                      e.target.value = '';
                    }}
                    disabled={disabledSend || !!editingMessage}
                  />

                  <button
                    type="button"
                    disabled={disabledSend || !!editingMessage}
                    onClick={handleAttachClick}
                    className="inline-flex items-center justify-center w-8 h-8 rounded-full text-zinc-500 hover:text-zinc-700 hover:bg-zinc-200 dark:text-zinc-400 dark:hover:text-zinc-200 dark:hover:bg-zinc-700 transition-colors disabled:opacity-50 disabled:cursor-not-allowed"
                    title={t('chat.attachFile', 'Attach file')}
                  >
                    <Plus className="w-5 h-5" />
                  </button>

                  <button
                    type="button"
                    disabled={disabledSend || !!editingMessage}
                    className={`picker-trigger inline-flex items-center justify-center w-8 h-8 rounded-full transition-colors disabled:opacity-50 disabled:cursor-not-allowed ${
                      pickerAction.type === 'emoji'
                        ? 'text-primary bg-primary/10'
                        : 'text-zinc-500 hover:text-zinc-700 hover:bg-zinc-200 dark:text-zinc-400 dark:hover:text-zinc-200 dark:hover:bg-zinc-700'
                    }`}
                    onClick={(e) => {
                      if (pickerAction.type === 'emoji') {
                        closePickers();
                      } else {
                        const rect = e.currentTarget.getBoundingClientRect();
                        openEmojiPicker(rect, handleEmojiSelect);
                      }
                    }}
                    title={t('chat.addEmoji', 'Add Emoji')}
                  >
                    <Smile className="w-5 h-5" />
                  </button>

                  <button
                    type="button"
                    disabled={disabledSend || !!editingMessage || !!quotedMessage}
                    className={`picker-trigger inline-flex items-center justify-center w-8 h-8 rounded-full transition-colors disabled:opacity-50 disabled:cursor-not-allowed ${
                      pickerAction.type === 'sticker'
                        ? 'text-primary bg-primary/10'
                        : 'text-zinc-500 hover:text-zinc-700 hover:bg-zinc-200 dark:text-zinc-400 dark:hover:text-zinc-200 dark:hover:bg-zinc-700'
                    }`}
                    onClick={(e) => {
                      if (pickerAction.type === 'sticker') {
                        closePickers();
                      } else {
                        const rect = e.currentTarget.getBoundingClientRect();
                        openStickerPicker(rect, (url) => {
                          if (activeChannel) {
                            activeChannel.sendMessage({
                              text: '',
                              attachments: [],
                              sticker_url: url,
                            });
                          }
                        });
                      }
                    }}
                    title={t('chat.addSticker', 'Add Sticker')}
                  >
                    <Cat className="w-5 h-5" />
                  </button>

                  <button
                    type="button"
                    disabled={disabledSend || !!editingMessage || !!quotedMessage}
                    className={`picker-trigger inline-flex items-center justify-center w-8 h-8 rounded-full transition-colors disabled:opacity-50 disabled:cursor-not-allowed ${
                      pickerAction.type === 'giphy'
                        ? 'text-primary bg-primary/10'
                        : 'text-zinc-500 hover:text-zinc-700 hover:bg-zinc-200 dark:text-zinc-400 dark:hover:text-zinc-200 dark:hover:bg-zinc-700'
                    }`}
                    onClick={(e) => {
                      if (pickerAction.type === 'giphy') {
                        closePickers();
                      } else {
                        const rect = e.currentTarget.getBoundingClientRect();
                        openGiphyPicker(rect, (gifUrl) => {
                          if (activeChannel) {
                            const uuid = typeof crypto !== 'undefined' && crypto.randomUUID 
                              ? crypto.randomUUID() 
                              : '2a393ce3-70ee-4ee8-97c3-c498625e1e04';
                            const formattedStickerUrl = gifUrl.includes('#') ? gifUrl : `${gifUrl}#${uuid}.gif`;

                            activeChannel.sendMessage({
                              text: '',
                              attachments: [],
                              sticker_url: formattedStickerUrl,
                            });
                          }
                        });
                      }
                    }}
                    title={t('chat.addGiphy', 'Add GIF')}
                  >
                    <Film className="w-5 h-5" />
                  </button>

                  <button
                    type="button"
                    disabled={disabledSend || !!editingMessage || !!quotedMessage}
                    className="inline-flex items-center justify-center w-8 h-8 rounded-full text-zinc-500 hover:text-zinc-700 hover:bg-zinc-200 dark:text-zinc-400 dark:hover:text-zinc-200 dark:hover:bg-zinc-700 transition-colors disabled:opacity-50 disabled:cursor-not-allowed"
                    onClick={() => setIsPollOpen(true)}
                    title={t('chat.create_poll_title', 'Create Poll')}
                  >
                    <BarChart2 className="w-5 h-5" />
                  </button>
                </div>

                {/* Main input area */}
                <div className="relative flex min-w-0 flex-1 flex-col justify-center overflow-hidden">
                  {!hasContent && (
                    <div className="absolute left-2 text-[15px] text-zinc-500 dark:text-zinc-400 pointer-events-none select-none">
                      {t('chat.placeholder', 'Type a message...')}
                    </div>
                  )}
                  <div
                    ref={editableRef}
                    className="min-w-0 flex-1 w-full max-h-[150px] overflow-x-hidden overflow-y-auto px-2 py-1.5 text-[15px] text-zinc-900 dark:text-zinc-100 outline-none cursor-text whitespace-pre-wrap [overflow-wrap:anywhere] [word-break:break-word] leading-relaxed"
                    contentEditable={!disabledInput}
                    role="textbox"
                    onInput={handleInput}
                    onKeyDown={handleKeyDown}
                    onPaste={handlePaste}
                    onContextMenu={handleContextMenu}
                    suppressContentEditableWarning
                  />

                  {/* Code Format Context Menu */}
                  {codeMenu && ReactDOM.createPortal(
                    <div
                      className="fixed z-[9999] min-w-[180px] py-1.5 bg-white dark:bg-zinc-800 rounded-xl shadow-xl border border-zinc-200 dark:border-zinc-700 animate-in fade-in zoom-in-95 duration-100 max-h-[400px] overflow-y-auto"
                      style={{ left: Math.min(codeMenu.x, window.innerWidth - 200), bottom: window.innerHeight - codeMenu.y + 4 }}
                      onMouseDown={(e) => e.stopPropagation()}
                    >
                      <div className="px-3 py-1.5 text-[11px] font-semibold text-zinc-400 dark:text-zinc-500 uppercase tracking-wider">
                        {t('chat.formatAsCode', 'Format as Code')}
                      </div>
                      {CODE_LANGUAGES.map((lang) => (
                        <button
                          key={lang.value}
                          type="button"
                          className="w-full text-left px-3 py-1.5 text-[13px] text-zinc-700 dark:text-zinc-200 hover:bg-indigo-50 dark:hover:bg-indigo-500/15 hover:text-indigo-600 dark:hover:text-indigo-300 transition-colors flex items-center gap-2"
                          onClick={() => handleFormatAsCode(lang.value)}
                        >
                          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className="opacity-50">
                            <polyline points="16 18 22 12 16 6" />
                            <polyline points="8 6 2 12 8 18" />
                          </svg>
                          {lang.label}
                        </button>
                      ))}
                    </div>,
                    document.body,
                  )}
                </div>

                {/* Right Actions */}
                <div className="flex items-center shrink-0 mb-[2px] ml-1">
                  {hasContent ? (
                    <button
                      type="button"
                      disabled={!hasContent || disabledSend || isBlockingKeywordError}
                      onClick={handleSend}
                      className="inline-flex items-center justify-center w-8 h-8 rounded-full text-primary-foreground bg-primary hover:bg-primary/90 disabled:opacity-50 transition-all shadow-sm active:scale-95 disabled:scale-100"
                      title={t('chat.send', 'Send')}
                    >
                      <SendHorizonal className="w-[18px] h-[18px] ml-0.5" />
                    </button>
                  ) : (
                    <button
                      type="button"
                      disabled={isUploadingVoice || disabledInput || !!editingMessage || !!quotedMessage}
                      className="inline-flex items-center justify-center w-8 h-8 rounded-full transition-colors disabled:opacity-50 disabled:cursor-not-allowed text-zinc-500 hover:text-zinc-700 hover:bg-zinc-200 dark:text-zinc-400 dark:hover:text-zinc-200 dark:hover:bg-zinc-700"
                      onClick={toggleRecording}
                      title={t('chat.recordVoice', 'Record Voice')}
                    >
                      <Mic className="w-5 h-5" />
                    </button>
                  )}
                </div>
              </>
            )}
          </div>
        </div>
      </div>

      {/* Drag & Drop Overlay */}
      {isDragging && (
        <DragAndDropOverlayComponent
          dragAndDropLabel={dragAndDropLabel || t('chat.dragAndDrop', 'Thả file vào đây để gửi')}
        />
      )}

      {/* Modal Tạo Poll */}
      <UhmCreatePollModal isOpen={isPollOpen} onClose={() => setIsPollOpen(false)} />
    </div>
  );
};
