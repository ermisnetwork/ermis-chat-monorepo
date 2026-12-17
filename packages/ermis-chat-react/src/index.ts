// Styles
import './styles/index.css';

// Context
export { ChatProvider } from './context/ChatProvider';
export type {
  ChatComposerContextValue,
  ChatContextValue,
  ChatCoreContextValue,
  ChatMessagesContextValue,
  ChatNavigationContextValue,
  ChatProviderProps,
  Theme,
} from './context/ChatProvider';

// Hooks
export { useChatClient } from './hooks/useChatClient';
export { useChatCore } from './hooks/useChatCore';
export { useChatMessages } from './hooks/useChatMessages';
export { useChatComposer } from './hooks/useChatComposer';
export { useChatNavigation } from './hooks/useChatNavigation';
export { useChatUser } from './hooks/useChatUser';
export { useInviteChannels } from './hooks/useInviteChannels';
export { useContactChannels } from './hooks/useContactChannels';
export { useInviteCount } from './hooks/useInviteCount';
export { useContactCount } from './hooks/useContactCount';
export { useChannel } from './hooks/useChannel';
export type { UseChannelReturn } from './hooks/useChannel';
export { useChannelListUpdates } from './hooks/useChannelListUpdates';
export { getChannelListTime, getChannelMessageTime } from './channelListActivity';
export { useChannelRowUpdates } from './hooks/useChannelRowUpdates';
export { useBannedState } from './hooks/useBannedState';
export { useBlockedState } from './hooks/useBlockedState';
export { useMutedState, isChannelMuted } from './hooks/useMutedState';
export { useOnlineStatus } from './hooks/useOnlineStatus';
export type { OnlineStatus } from './hooks/useOnlineStatus';
export { useOnlineUsers } from './hooks/useOnlineUsers';
export { usePendingState } from './hooks/usePendingState';
export { usePreviewState } from './hooks/usePreviewState';
export { useTopicGroupUpdates } from './hooks/useTopicGroupUpdates';
export { useDragAndDrop } from './hooks/useDragAndDrop';
export { useMessageSend } from './hooks/useMessageSend';
export { useFileUpload, evaluateAttachmentSelection } from './hooks/useFileUpload';
export type { AttachmentLimitExceededInfo, AttachmentSelectionDecision } from './hooks/useFileUpload';
export { useE2eeFileUpload } from './hooks/useE2eeFileUpload';
export { useE2eeAttachmentRenderer } from './hooks/useE2eeAttachmentRenderer';
export { useDownloadHandler } from './hooks/useDownloadHandler';
export type { DownloadProgress } from './hooks/useDownloadHandler';
export { usePendingE2eeSends } from './hooks/usePendingE2eeSends';
export { useEmojiPicker } from './hooks/useEmojiPicker';
export { useStickerPicker } from './hooks/useStickerPicker';
export type { UseStickerPickerOptions } from './hooks/useStickerPicker';
export { useChannelCapabilities } from './hooks/useChannelCapabilities';
export { useChannelMembers, useChannelProfile } from './hooks/useChannelData';

// Components
export { Avatar } from './components/Avatar';
export type { AvatarProps } from './components/Avatar';

export { ChannelList, ChannelItem, ChannelRow, DefaultPinnedIcon } from './components/ChannelList';
export type { ChannelListProps, ChannelItemProps } from './components/ChannelList';

export { FlatTopicGroupItem } from './components/FlatTopicGroupItem';
export type { TopicPillProps, TopicListProps } from './types';

export { TopicList } from './components/TopicList';

export { DefaultChannelActions, computeDefaultActions } from './components/ChannelActions';
export type { ChannelAction, ChannelActionsProps } from './types';

export { Channel } from './components/Channel';
export type { ChannelProps } from './components/Channel';

export { ChannelHeader } from './components/ChannelHeader';
export type { ChannelHeaderProps } from './components/ChannelHeader';
export type { ChannelHeaderData } from './types';

export type {
  MessageListProps,
  MessageBubbleProps,
  MessageItemProps,
  SystemMessageItemProps,
  DateSeparatorProps,
  JumpToLatestProps,
} from './types';

export { VirtualMessageList } from './components/VirtualMessageList';

export { PinnedMessages } from './components/PinnedMessages';
export type { PinnedMessagesProps, PinnedMessageItemProps } from './types';

export { MessageItem, SystemMessageItem } from './components/MessageItem';
export { MessageActionsBox } from './components/MessageActionsBox';
export type { MessageActionsBoxProps } from './types';

export { Dropdown, closeAllDropdowns } from './components/Dropdown';
export type { DropdownProps } from './types';

export { MessageReactions } from './components/MessageReactions';
export type { MessageReactionsProps, ReactionUser, LatestReaction } from './types';

export { MessageQuickReactions } from './components/MessageQuickReactions';

export { useMessageActions } from './hooks/useMessageActions';

export {
  formatTime,
  getDateKey,
  formatDateLabel,
  getMessageUserId,
  getUserDisplayName,
  replaceMentionsForPreview,
  getLastMessagePreview,
  buildUserMap,
  removeAccents,
  formatRelativeDate,
  countWords,
} from './utils';
export { getAvatarGradient } from './utils/avatarColors';
export {
  MESSAGE_COLLAPSE_STAGE_0_MAX_LINES,
  MESSAGE_COLLAPSE_STAGE_0_MAX_CHARS,
  MESSAGE_COLLAPSE_STAGE_1_MAX_LINES,
  MESSAGE_COLLAPSE_STAGE_1_MAX_CHARS,
  getCollapseStageLimits,
  countUnicodeChars,
  countHardLines,
  sliceUnicodeChars,
  truncateMessageForStage,
  resolveCollapseControls,
} from './utils/messageCollapse';
export type {
  MessageExpandStage,
  MessageCollapseLimits,
  TruncatedMessageResult,
  CollapseControlsState,
} from './utils/messageCollapse';
export {
  isGroupChannel,
  isDirectChannel,
  isTopicChannel,
  isPublicGroupChannel,
  isGeneralProxy,
  hasTopicsEnabled,
  supportsBlocking,
} from './channelTypeUtils';
export {
  CHANNEL_ROLES,
  isPendingMember,
  isSkippedMember,
  isOwnerMember,
  isFriendChannel,
  canStartDirectCall,
  canEnableChannelE2ee,
  canManageChannel,
  canRemoveTargetMember,
  canBanTargetMember,
  canPromoteTargetMember,
  canDemoteTargetMember,
} from './channelRoleUtils';
export type { ChannelRole } from './channelRoleUtils';

export {
  MESSAGE_TYPES,
  ATTACHMENT_TYPES,
  isSystemMessage,
  isStickerMessage,
  isPollMessage,
  isRegularMessage,
  isSignalMessage,
  isImageAttachment,
  isVideoAttachment,
  isVoiceRecordingAttachment,
  isLinkPreviewAttachment,
  isE2eeAttachmentManifest,
  getAttachmentDisplayName,
  isImage,
  isVideo,
  MESSAGE_DISPLAY_TYPES,
  isDeletedDisplayMessage,
  isDeletedMessage,
} from './messageTypeUtils';
export type { MessageType, AttachmentType, MessageDisplayType } from './messageTypeUtils';

export {
  defaultMessageRenderers,
  RegularMessage,
  SystemMessage,
  SignalMessage,
  PollMessage,
  StickerMessage,
  ErrorMessage,
  AttachmentList,
  MessageAttachment,
  MAX_MEDIA_GRID_TILES,
  partitionMessageAttachments,
  buildMediaGridModel,
} from './components/MessageRenderers';
export type {
  MessageRendererProps,
  AttachmentProps,
  UnifiedMediaEntry,
  PartitionedAttachments,
  MediaGridModel,
} from './components/MessageRenderers';

export { MediaLightbox } from './components/MediaLightbox';
export type { MediaLightboxProps, MediaLightboxItem } from './types';

export { MessageInput } from './components/MessageInput';
export type {
  MessageInputProps,
  SendButtonProps,
  AttachButtonProps,
  EmojiPickerProps,
  EmojiButtonProps,
} from './components/MessageInput';

export { FilesPreview } from './components/FilesPreview';
export type { FilePreviewItem, FilesPreviewProps } from './components/FilesPreview';

export { MentionSuggestions } from './components/MentionSuggestions';
export type { MentionSuggestionsProps } from './components/MentionSuggestions';

export { EditPreview } from './components/EditPreview';
export { PreviewOverlay } from './components/PreviewOverlay';

export { useMentions, getMentionHtml } from './hooks/useMentions';
export type { MentionMember, MentionPayload, UseMentionsOptions, UseMentionsReturn } from './hooks/useMentions';

export { useScrollToMessage } from './hooks/useScrollToMessage';
export type { UseScrollToMessageOptions, UseScrollToMessageReturn } from './hooks/useScrollToMessage';

export { useLoadMessages, dedupMessages } from './hooks/useLoadMessages';
export type { UseLoadMessagesOptions, UseLoadMessagesReturn } from './hooks/useLoadMessages';

export { useChannelMessages, markChannelAsFullyQueried } from './hooks/useChannelMessages';
export type { UseChannelMessagesOptions } from './hooks/useChannelMessages';

export { useForwardMessage } from './hooks/useForwardMessage';
export { useRecoveryPin } from './hooks/useRecoveryPin';
export type {
  UseRecoveryPinReturn,
  RecoveryPinStatus,
  RecoveryRestoredMessage,
  RecoveryStatusInfo,
} from './hooks/useRecoveryPin';

export { QuotedMessagePreview, isQuotedMessageFromBlockedUser } from './components/QuotedMessagePreview';
export type { QuotedMessagePreviewProps } from './components/QuotedMessagePreview';
export { ReplyPreview } from './components/ReplyPreview';
export type { ReplyPreviewProps } from './types';

export { ForwardMessageModal } from './components/ForwardMessageModal';
export type { ForwardMessageModalProps, ForwardChannelItemProps } from './components/ForwardMessageModal';

export { TopicModal } from './components/TopicModal';

export { TypingIndicator } from './components/TypingIndicator';
export type { TypingIndicatorProps } from './components/TypingIndicator';
export { useTypingIndicator } from './hooks/useTypingIndicator';
export type { TypingUser } from './hooks/useTypingIndicator';

export {
  ChannelInfo,
  DefaultChannelInfoHeader,
  DefaultChannelInfoCover,
  DefaultChannelInfoActions,
  DefaultChannelInfoTabs,
  MessageSearchPanel,
  HighlightedText,
  useMessageSearch,
  ChannelSettingsPanel,
  useChannelSettings,
} from './components/ChannelInfo';
export { shouldRefreshChannelInfoAttachmentsForEvent } from './components/ChannelInfo/useChannelInfoTabs';
export { isAudioAttachmentItem } from './components/ChannelInfo/utils';

export { Modal } from './components/Modal';
export { Panel } from './components/Panel';
export type {
  ChannelInfoProps,
  ChannelInfoHeaderProps,
  ChannelInfoCoverProps,
  ChannelInfoActionsProps,
  ChannelInfoTabsProps,
  ChannelInfoTabHeaderProps,
  ChannelInfoMemberItemProps,
  ChannelInfoMediaItemProps,
  ChannelInfoLinkItemProps,
  ChannelInfoFileItemProps,
  ChannelInfoEmptyStateProps,
  AttachmentItem,
  MediaTab,
  ModalProps,
  AddMemberModalProps,
  AddMemberUserItemProps,
  AddMemberButtonProps,
  EditChannelModalProps,
  EditChannelData,
  TopicModalProps,
  MessageSearchPanelProps,
  ChannelSettingsPanelProps,
} from './types';

export { UserPicker } from './components/UserPicker';
export type { UserPickerProps, UserPickerUser, UserPickerItemProps, UserPickerSelectedBoxProps } from './types';

export { CreateChannelModal } from './components/CreateChannelModal';
export type { CreateChannelModalProps } from './types';
export {
  RecoveryPinSetup,
  RecoveryPinRestore,
  RecoveryPinChange,
  RecoveryStatus,
  RecoveryGap,
  RecoveryGate,
  RecoveryRestoreProgress,
} from './components/RecoveryPin';
export type {
  RecoveryPinSetupProps,
  RecoveryPinRestoreProps,
  RecoveryPinChangeProps,
  RecoveryStatusProps,
  RecoveryGapProps,
  RecoveryGateProps,
  RecoveryRestoreProgressProps,
} from './components/RecoveryPin';

// Call Components
export { ErmisCallContext } from './context/ErmisCallContext';
export type { CallContextValue, RemoteOngoingCall } from './context/ErmisCallContext';
export { useCallContext, useOptionalCallContext } from './hooks/useCallContext';
export { ErmisCallProvider } from './components/ErmisCallProvider';
export type { ErmisCallProviderProps } from './components/ErmisCallProvider';
export { ErmisCallUI } from './components/ErmisCallUI';
export type {
  ErmisCallUIProps,
  ErmisCallRingingProps,
  ErmisCallConnectedAudioProps,
  ErmisCallConnectedVideoProps,
  ErmisCallErrorProps,
  ErmisCallControlsBarProps,
} from './types';

export { TgsStickerPlayer, StickerImage, isTgsUrl, isWebmStickerUrl } from './components/TgsStickerPlayer';
export type { TgsStickerPlayerProps } from './components/TgsStickerPlayer';
