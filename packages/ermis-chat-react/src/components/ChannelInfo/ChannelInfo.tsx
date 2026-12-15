import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Virtualizer as _Virtualizer } from 'virtua';
import { canEnableChannelE2ee, canManageChannel, CHANNEL_ROLES } from '../../channelRoleUtils';
import { isGroupChannel, isTopicChannel } from '../../channelTypeUtils';
import { useBannedState } from '../../hooks/useBannedState';
import { useBlockedState } from '../../hooks/useBlockedState';
import { useMutedState } from '../../hooks/useMutedState';
import { useChannelMembers, useChannelProfile } from '../../hooks/useChannelData';
import { useChatCore } from '../../hooks/useChatCore';
import { usePreviewState } from '../../hooks/usePreviewState';
import type {
  ChannelInfoActionsProps,
  ChannelInfoCoverProps,
  ChannelInfoHeaderProps,
  ChannelInfoProps,
} from '../../types';
import { Avatar } from '../Avatar';
import { MediaLightbox } from '../MediaLightbox';
import { TopicModal } from '../TopicModal';
import { AddMemberModal } from './AddMemberModal';
import { DefaultChannelInfoTabHeader } from './ChannelInfoTabs';
import { ChannelSettingsPanel } from './ChannelSettingsPanel';
import { EditChannelModal } from './EditChannelModal';
import { MessageSearchPanel } from './MessageSearchPanel';
import { useChannelInfoTabs } from './useChannelInfoTabs';
import { PENDING_STYLE, READY_STYLE } from './utils';
const Virtualizer = _Virtualizer as any;

const MemoizedVirtualizer = React.memo(({ scrollRef, startMargin, data, renderItem, overscan = 10 }: any) => (
  <Virtualizer scrollRef={scrollRef} startMargin={startMargin} data={data} overscan={overscan}>
    {renderItem}
  </Virtualizer>
));

const PinIcon = () => (<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M15 4.5l-4 4l-4 1.5l-1.5 1.5l7 7l1.5 -1.5l1.5 -4l4 -4" /><path d="M9 15l-4.5 4.5" /><path d="M14.5 4l5.5 5.5" /></svg>);
const UnpinIcon = () => (<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M15 4.5l-4 4l-4 1.5l-1.5 1.5l7 7l1.5 -1.5l1.5 -4l4 -4" /><path d="M9 15l-4.5 4.5" /><path d="M14.5 4l5.5 5.5" /><line x1="3" y1="3" x2="21" y2="21" /></svg>);
const SearchIcon = () => (<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><circle cx="11" cy="11" r="8"></circle><line x1="21" y1="21" x2="16.65" y2="16.65"></line></svg>);
const SettingsIcon = () => (<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><circle cx="12" cy="12" r="3"></circle><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 0 1 0 2.83 2 2 0 0 1-2.83 0l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-2 2 2 2 0 0 1-2-2v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 0 1-2.83 0 2 2 0 0 1 0-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1-2-2 2 2 0 0 1 2-2h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 0 1 0-2.83 2 2 0 0 1 2.83 0l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 2-2 2 2 0 0 1 2 2v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 0 1 2.83 0 2 2 0 0 1 0 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 2 2 2 2 0 0 1-2 2h-.09a1.65 1.65 0 0 0-1.51 1z"></path></svg>);
const DeleteIcon = () => (<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><polyline points="3 6 5 6 21 6"></polyline><path d="M19 6V20a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"></path></svg>);
const LeaveIcon = () => (<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4"></path><polyline points="16 17 21 12 16 7"></polyline><line x1="21" y1="12" x2="9" y2="12"></line></svg>);
const CloseTopicIcon = () => (<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><rect x="3" y="11" width="18" height="11" rx="2" ry="2" /><path d="M7 11V7a5 5 0 0 1 10 0v4" /></svg>);
const ReopenTopicIcon = () => (<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><rect x="3" y="11" width="18" height="11" rx="2" ry="2" /><path d="M7 11V7a5 5 0 0 1 9.9-1" /></svg>);
const BlockIcon = () => (<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><circle cx="12" cy="12" r="10" /><line x1="4.93" y1="4.93" x2="19.07" y2="19.07" /></svg>);

export const DefaultChannelInfoHeader: React.FC<ChannelInfoHeaderProps> = React.memo(({ title, onClose }) => {
  return (
    <div className="ermis-channel-info__header">
      <h3 className="ermis-channel-info__title" title={title}>{title}</h3>
      {onClose && (
        <button className="ermis-channel-info__close" onClick={onClose} aria-label="Close">
          <svg width="24" height="24" viewBox="0 0 24 24" fill="none" xmlns="http://www.w3.org/2000/svg">
            <path d="M18 6L6 18M6 6L18 18" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
          </svg>
        </button>
      )}
    </div>
  );
});
DefaultChannelInfoHeader.displayName = 'DefaultChannelInfoHeader';

export const DefaultChannelInfoCover: React.FC<ChannelInfoCoverProps> = React.memo(({ channelName, channelImage, channelDescription, AvatarComponent, canEdit, onEditClick, isPublic, isTeamChannel, parentChannelName, isTopic }) => {
  const renderAvatar = () => {
    if (isTopic && channelImage && channelImage.startsWith('emoji://')) {
      const emoji = channelImage.replace('emoji://', '');
      return (
        <div className="ermis-channel-info__topic-emoji-avatar">
          {emoji}
        </div>
      );
    }
    return <AvatarComponent image={channelImage} name={channelName} size={80} className="ermis-channel-info__avatar" />;
  };

  return (
    <div className="ermis-channel-info__cover">
      {renderAvatar()}
      <div className="ermis-channel-info__name-row">
        <h2 className="ermis-channel-info__name" title={channelName}>{channelName}</h2>
        {canEdit && onEditClick && (
          <button className="ermis-channel-info__cover-edit-btn" onClick={onEditClick} aria-label="Edit channel">
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
              <path d="M11 4H4a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7" />
              <path d="M18.5 2.5a2.121 2.121 0 0 1 3 3L12 15l-4 1 1-4 9.5-9.5z" />
            </svg>
          </button>
        )}
      </div>
      {parentChannelName && (
        <div className="ermis-channel-info__parent-name">
          {parentChannelName}
        </div>
      )}
      {isTeamChannel && (
        <span className={`ermis-channel-info__type-badge ${isPublic ? 'ermis-channel-info__type-badge--public' : 'ermis-channel-info__type-badge--private'}`}>
          {isPublic ? (
            <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
              <circle cx="12" cy="12" r="10" />
              <line x1="2" y1="12" x2="22" y2="12" />
              <path d="M12 2a15.3 15.3 0 0 1 4 10 15.3 15.3 0 0 1-4 10 15.3 15.3 0 0 1-4-10 15.3 15.3 0 0 1 4-10z" />
            </svg>
          ) : (
            <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
              <rect x="3" y="11" width="18" height="11" rx="2" ry="2" />
              <path d="M7 11V7a5 5 0 0 1 10 0v4" />
            </svg>
          )}
          {isPublic ? 'Public' : 'Private'}
        </span>
      )}
      {channelDescription && (
        <p className="ermis-channel-info__description">{channelDescription}</p>
      )}
    </div>
  );
});
DefaultChannelInfoCover.displayName = 'DefaultChannelInfoCover';

export const DefaultChannelInfoActions: React.FC<ChannelInfoActionsProps> = React.memo(({
  onSearchClick, onSettingsClick, onLeaveChannel, onDeleteChannel, onDeleteTopic, onTruncateChannel, onTruncateChannelForMe,
  onBlockUser, onUnblockUser, onPin, onUnpin, onCloseTopic, onReopenTopic,
  isTeamChannel, isTopic, isClosedTopic, isBlocked, isMuted, isPinned, currentUserRole,
  onMuteChannel, onUnmuteChannel,
  searchLabel = 'Search', settingsLabel = 'Settings', deleteLabel = 'Delete', truncateLabel = 'Clear history', truncateForMeLabel = 'Clear history for me', leaveLabel = 'Leave',
  blockLabel = 'Block', unblockLabel = 'Unblock', pinLabel = 'Pin', unpinLabel = 'Unpin',
  muteLabel = 'Mute', unmuteLabel = 'Unmute',
  closeTopicLabel = 'Close Topic', reopenTopicLabel = 'Reopen Topic', deleteTopicLabel = 'Delete Topic'
}) => {
  return (
    <div className="ermis-channel-info__actions">
      <button className="ermis-channel-info__action-btn" onClick={onSearchClick} disabled={isBlocked}>
        <div className="ermis-channel-info__action-icon">
          <SearchIcon />
        </div>
        <span>{searchLabel}</span>
      </button>
      <button className="ermis-channel-info__action-btn" onClick={isPinned ? onUnpin : onPin} disabled={isBlocked}>
        <div className="ermis-channel-info__action-icon">
          {isPinned ? <UnpinIcon /> : <PinIcon />}
        </div>
        <span>{isPinned ? unpinLabel : pinLabel}</span>
      </button>
      {/* Mute / Unmute — available for all non-topic channels */}
      {!isTopic && (
        isMuted ? (
          <button className="ermis-channel-info__action-btn" onClick={onUnmuteChannel} disabled={isBlocked}>
            <div className="ermis-channel-info__action-icon">
              <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                <path d="M18 8A6 6 0 0 0 6 8c0 7-3 9-3 9h18s-3-2-3-9" />
                <path d="M13.73 21a2 2 0 0 1-3.46 0" />
              </svg>
            </div>
            <span>{unmuteLabel}</span>
          </button>
        ) : (
          <button className="ermis-channel-info__action-btn" onClick={onMuteChannel} disabled={isBlocked}>
            <div className="ermis-channel-info__action-icon">
              <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                <path d="M13.73 21a2 2 0 0 1-3.46 0" />
                <path d="M18.63 13A17.89 17.89 0 0 1 18 8" />
                <path d="M6.26 6.26A5.86 5.86 0 0 0 6 8c0 7-3 9-3 9h14" />
                <path d="M18 8a6 6 0 0 0-9.33-5" />
                <line x1="1" y1="1" x2="23" y2="23" />
              </svg>
            </div>
            <span>{muteLabel}</span>
          </button>
        )
      )}
      {isTeamChannel && canManageChannel(currentUserRole) && (
        <button className="ermis-channel-info__action-btn" onClick={onSettingsClick}>
          <div className="ermis-channel-info__action-icon">
            <SettingsIcon />
          </div>
          <span>{settingsLabel}</span>
        </button>
      )}
      {isTeamChannel && (
        currentUserRole === CHANNEL_ROLES.OWNER ? (
          <button className="ermis-channel-info__action-btn ermis-channel-info__action-btn--danger" onClick={onDeleteChannel}>
            <div className="ermis-channel-info__action-icon">
              <DeleteIcon />
            </div>
            <span>{deleteLabel}</span>
          </button>
        ) : (
          <button className="ermis-channel-info__action-btn ermis-channel-info__action-btn--danger" onClick={onLeaveChannel}>
            <div className="ermis-channel-info__action-icon">
              <LeaveIcon />
            </div>
            <span>{leaveLabel}</span>
          </button>
        )
      )}
      {/* Topics: Close/Reopen Topic for owner/moder */}
      {isTopic && canManageChannel(currentUserRole) && (
        isClosedTopic ? (
          <button className="ermis-channel-info__action-btn" onClick={onReopenTopic}>
            <div className="ermis-channel-info__action-icon">
              <ReopenTopicIcon />
            </div>
            <span>{reopenTopicLabel}</span>
          </button>
        ) : (
          <button className="ermis-channel-info__action-btn ermis-channel-info__action-btn--danger" onClick={onCloseTopic}>
            <div className="ermis-channel-info__action-icon">
              <CloseTopicIcon />
            </div>
            <span>{closeTopicLabel}</span>
          </button>
        )
      )}
      {/* Topics: Delete Topic for owner */}
      {isTopic && currentUserRole === CHANNEL_ROLES.OWNER && onDeleteTopic && (
        <button className="ermis-channel-info__action-btn ermis-channel-info__action-btn--danger" onClick={onDeleteTopic}>
          <div className="ermis-channel-info__action-icon">
            <DeleteIcon />
          </div>
          <span>{deleteTopicLabel}</span>
        </button>
      )}
      {/* Clear history for everyone (DM or Group owner/moderator) */}
      {!isTopic && onTruncateChannel && (!isTeamChannel || canManageChannel(currentUserRole)) && (
        <button className="ermis-channel-info__action-btn ermis-channel-info__action-btn--danger" onClick={onTruncateChannel}>
          <div className="ermis-channel-info__action-icon">
            <DeleteIcon />
          </div>
          <span>{truncateLabel}</span>
        </button>
      )}
      {/* Clear history for me */}
      {!isTopic && onTruncateChannelForMe && (
        <button className="ermis-channel-info__action-btn ermis-channel-info__action-btn--danger" onClick={onTruncateChannelForMe}>
          <div className="ermis-channel-info__action-icon">
            <DeleteIcon />
          </div>
          <span>{truncateForMeLabel}</span>
        </button>
      )}
      {/* Block/Unblock — messaging (1-1) channels only */}
      {!isTeamChannel && !isTopic && (
        <>
          {isBlocked ? (
          <button className="ermis-channel-info__action-btn" onClick={onUnblockUser}>
            <div className="ermis-channel-info__action-icon">
              <BlockIcon />
            </div>
            <span>{unblockLabel}</span>
          </button>
        ) : (
          <button className="ermis-channel-info__action-btn ermis-channel-info__action-btn--danger" onClick={onBlockUser}>
            <div className="ermis-channel-info__action-icon">
              <BlockIcon />
            </div>
            <span>{blockLabel}</span>
          </button>
          )}
        </>
      )}
    </div>
  );
});
DefaultChannelInfoActions.displayName = 'DefaultChannelInfoActions';

export const ChannelInfo: React.FC<ChannelInfoProps> = React.memo((props) => {
  const {
    channel: channelProp,
    className = '',
    AvatarComponent = Avatar,
    onClose,
    title: titleProp,
    isVisible = true,
    HeaderComponent = DefaultChannelInfoHeader,
    CoverComponent = DefaultChannelInfoCover,
    ActionsComponent = DefaultChannelInfoActions,
    TabHeaderComponent = DefaultChannelInfoTabHeader,
    AddMemberModalComponent,
    EditChannelModalComponent,
    EditTopicModalComponent,
    actionsSearchLabel,
    actionsSettingsLabel,
    actionsDeleteLabel,
    actionsTruncateLabel,
    actionsTruncateForMeLabel,
    actionsLeaveLabel,
    actionsMuteLabel,
    actionsUnmuteLabel,
    actionsCreateTopicLabel,
    MemberItemComponent,
    MediaItemComponent,
    LinkItemComponent,
    FileItemComponent,
    EmptyStateComponent,
    LoadingComponent,
    onSearchClick,
    onLeaveChannel: onLeaveChannelProp,
    onDeleteChannel: onDeleteChannelProp,
    onTruncateChannel: onTruncateChannelProp,
    onTruncateChannelForMe: onTruncateChannelForMeProp,
    onDeleteTopic: onDeleteTopicProp,
    onCreateTopic: onCreateTopicProp,
    onAddMemberClick,
    onRemoveMember: onRemoveMemberProp,
    onBanMember: onBanMemberProp,
    onUnbanMember: onUnbanMemberProp,
    onPromoteMember: onPromoteMemberProp,
    onDemoteMember: onDemoteMemberProp,
    onPinChannel: onPinChannelProp,
    onUnpinChannel: onUnpinChannelProp,
    // Add Member customization
    addMemberModalTitle,
    addMemberSearchPlaceholder,
    addMemberLoadingText,
    addMemberEmptyText,
    addMemberAddLabel,
    addMemberAddingLabel,
    addMemberAddedLabel,
    addMemberButtonLabel,
    MessageSearchPanelComponent,
    ChannelSettingsPanelComponent,
    AddMemberButtonComponent,
    // Edit Channel customization
    onEditChannel: onEditChannelProp,
    editChannelModalTitle,
    editChannelNameLabel,
    editChannelDescriptionLabel,
    editChannelNamePlaceholder,
    editChannelDescriptionPlaceholder,
    editChannelPublicLabel,
    editChannelSaveLabel,
    editChannelCancelLabel,
    editChannelSavingLabel,
    editChannelChangeAvatarLabel,
    editChannelImageAccept,
    editChannelMaxImageSize,
    editChannelMaxImageSizeError,
    // Block/Unblock customization (messaging channels)
    onBlockUser: onBlockUserProp,
    onUnblockUser: onUnblockUserProp,
    actionsBlockLabel,
    actionsUnblockLabel,
    actionsPinLabel,
    actionsUnpinLabel,
    actionsPinTopicLabel,
    actionsUnpinTopicLabel,
    actionsCloseTopicLabel,
    actionsReopenTopicLabel,
    actionsDeleteTopicLabel,
    // Settings panel customizations
    settingsWorkspaceTopicsTitle,
    settingsTopicsFeatureName,
    settingsTopicsFeatureDescription,
    roleLabels,
  } = props;

  const { activeChannel, client } = useChatCore();
  const scrollContainerRef = useRef<HTMLDivElement | null>(null);

  const channel = channelProp || activeChannel;
  const { isBanned } = useBannedState(channel, client?.userID);
  const { isBlocked } = useBlockedState(channel, client?.userID);
  const { isMuted } = useMutedState(channel, client?.userID);
  const { isPreviewMode } = usePreviewState(channel, client?.userID);

  const currentUserId = client?.userID;
  const currentUserRole = currentUserId
    ? (channel?.state?.members?.[currentUserId]?.channel_role ||
       channel?.state?.membership?.channel_role ||
       ((channel?.data as any)?.created_by_id === currentUserId || (channel?.data as any)?.created_by?.id === currentUserId ? CHANNEL_ROLES.OWNER : undefined))
    : undefined;
  const isTeamChannel = isGroupChannel(channel);
  const isTopic = isTopicChannel(channel);
  const isClosedTopic = channel?.data?.is_closed_topic === true;
  const title = titleProp !== undefined ? titleProp : (isTopic ? 'Topic Info' : 'Channel Info');

  const parentCid = channel?.data?.parent_cid as string | undefined;
  const parentChannel = parentCid && client ? client.activeChannels[parentCid] : undefined;
  let parentChannelName = parentChannel?.data?.name || (parentCid ? 'Unknown' : undefined);
  const e2eeChannel = parentChannel || channel;
  const isE2ee = Boolean(e2eeChannel?.data?.mls_enabled);
  const [isRotatingKey, setIsRotatingKey] = useState(false);
  const [isEnablingE2ee, setIsEnablingE2ee] = useState(false);
  const encryptionEpoch =
    isE2ee && e2eeChannel?.cid && typeof client?.encryptionManager?.getEpoch === 'function'
      ? client.encryptionManager.getEpoch(e2eeChannel.cid)
      : undefined;

  const handleDeleteChannel = useCallback(async () => {
    if (onDeleteChannelProp) return onDeleteChannelProp(channel || undefined);
    if (!channel) return;
    try {
      await channel.delete();
    } catch (e) {
      console.error("Error deleting channel", e);
    }
  }, [channel, onDeleteChannelProp]);

  const handleLeaveChannel = useCallback(async () => {
    if (onLeaveChannelProp) return onLeaveChannelProp();
    if (!channel || !currentUserId) return;
    try {
      if (channel.data?.mls_enabled) {
        await channel.leaveChannelE2ee(currentUserId);
      } else {
        await channel.removeMembers([currentUserId]);
      }
    } catch (e) {
      console.error("Error leaving channel", e);
      throw e;
    }
  }, [channel, currentUserId, onLeaveChannelProp]);

  const handleRemoveMember = useCallback(async (memberId: string) => {
    if (onRemoveMemberProp) return onRemoveMemberProp(memberId);
    if (!channel) return;
    try {
      const encryptionManager = channel.getClient().encryptionManager;
      if (channel.data?.mls_enabled) {
        if (!encryptionManager?.initialized || !channel.id || !channel.cid) {
          throw new Error('[E2EE] Cannot remove member from E2EE channel before encryption is initialized');
        }
        await encryptionManager.evictMember(channel.type, channel.id, channel.cid, memberId);
      } else {
        await channel.removeMembers([memberId]);
      }
    } catch (e) {
      console.error("Error removing member", e);
      throw e;
    }
  }, [channel, onRemoveMemberProp]);

  const handleBanMember = useCallback(async (memberId: string) => {
    if (onBanMemberProp) return onBanMemberProp(memberId);
    if (!channel) return;
    try { await channel.banMembers([memberId]); } catch (e) { console.error("Error banning member", e); }
  }, [channel, onBanMemberProp]);

  const handleUnbanMember = useCallback(async (memberId: string) => {
    if (onUnbanMemberProp) return onUnbanMemberProp(memberId);
    if (!channel) return;
    try { await channel.unbanMembers([memberId]); } catch (e) { console.error("Error unbanning member", e); }
  }, [channel, onUnbanMemberProp]);

  const handlePromoteMember = useCallback(async (memberId: string) => {
    if (onPromoteMemberProp) return onPromoteMemberProp(memberId);
    if (!channel) return;
    try { await channel.addModerators([memberId]); } catch (e) { console.error("Error promoting member", e); }
  }, [channel, onPromoteMemberProp]);

  const handleDemoteMember = useCallback(async (memberId: string) => {
    if (onDemoteMemberProp) return onDemoteMemberProp(memberId);
    if (!channel) return;
    try { await channel.demoteModerators([memberId]); } catch (e) { console.error("Error demoting member", e); }
  }, [channel, onDemoteMemberProp]);

  const handleBlockUser = useCallback(async () => {
    if (onBlockUserProp) return onBlockUserProp();
    if (!channel) return;
    try { await channel.blockUser(); } catch (e) { console.error('Error blocking user', e); }
  }, [channel, onBlockUserProp]);

  const handleUnblockUser = useCallback(async () => {
    if (onUnblockUserProp) return onUnblockUserProp();
    if (!channel) return;
    try { await channel.unblockUser(); } catch (e) { console.error('Error unblocking user', e); }
  }, [channel, onUnblockUserProp]);

  const handleRotateKey = useCallback(async () => {
    if (!e2eeChannel?.cid || !client?.encryptionManager?.initialized || parentCid) return;
    try {
      setIsRotatingKey(true);
      await client.encryptionManager.keyRotation(e2eeChannel.cid);
    } catch (e) {
      console.error('Error rotating E2EE key', e);
    } finally {
      setIsRotatingKey(false);
    }
  }, [client, e2eeChannel?.cid, parentCid]);

  const handleEnableE2ee = useCallback(async () => {
    if (!channel?.id || !channel?.cid || parentCid || isE2ee) return;
    if (!client?.encryptionManager?.initialized) {
      const msg = 'Encryption manager is not initialized';
      try {
        const { toast } = await import('sonner');
        toast.error(msg);
      } catch {
        alert(msg);
      }
      return;
    }
    try {
      setIsEnablingE2ee(true);
      const memberUserIds = Object.keys(channel.state?.members || {});
      const recoveryPolicy = (channel.data as any)?.e2ee_recovery_policy || 'member_assisted';
      const result = await client.encryptionManager.enableE2ee(
        channel.type,
        channel.id,
        channel.cid,
        memberUserIds,
        recoveryPolicy,
      );
      channel.data = {
        ...channel.data,
        mls_enabled: true,
        e2ee_recovery_policy:
          result?.channel?.e2ee_recovery_policy || result?.e2ee_recovery_policy || recoveryPolicy,
        mls_enabled_at: result?.channel?.mls_enabled_at || result?.mls_enabled_at || new Date().toISOString(),
        mls_epoch: result?.channel?.mls_epoch ?? result?.epoch ?? channel.data?.mls_epoch,
      } as any;
      channel.getClient().dispatchEvent({
        type: 'channel.updated',
        cid: channel.cid,
        channel_type: channel.type,
        channel_id: channel.id,
        channel: channel.data,
        user: channel.getClient().user,
      } as any);
    } catch (e: any) {
      console.error('Error enabling E2EE', e);
      const backendMessage = e?.response?.data?.message || e?.response?.data?.error || e?.message || String(e);
      try {
        const { toast } = await import('sonner');
        toast.error(backendMessage);
      } catch {
        alert(backendMessage);
      }
    } finally {
      setIsEnablingE2ee(false);
    }
  }, [channel, client, parentCid, isE2ee]);

  const handlePinChannel = useCallback(async () => {
    if (onPinChannelProp) return onPinChannelProp();
    if (!channel) return;
    try { await channel.pin(); } catch (e) { console.error('Error pinning channel', e); }
  }, [channel, onPinChannelProp]);

  const handleUnpinChannel = useCallback(async () => {
    if (onUnpinChannelProp) return onUnpinChannelProp();
    if (!channel) return;
    try { await channel.unpin(); } catch (e) { console.error('Error unpanning channel', e); }
  }, [channel, onUnpinChannelProp]);

  const handleMuteChannel = useCallback(async () => {
    if (!channel) return;
    try { await channel.muteNotification(null); } catch (e) { console.error('Error muting channel', e); }
  }, [channel]);

  const handleUnmuteChannel = useCallback(async () => {
    if (!channel) return;
    try { await channel.unMuteNotification(); } catch (e) { console.error('Error unmuting channel', e); }
  }, [channel]);

  const handleCloseTopic = useCallback(async () => {
    if (!channel || !parentChannel) return;
    try { await parentChannel.closeTopic(channel.cid); } catch (e) { console.error('Error closing topic', e); }
  }, [channel, parentChannel]);

  const handleReopenTopic = useCallback(async () => {
    if (!channel || !parentChannel) return;
    try { await parentChannel.reopenTopic(channel.cid); } catch (e) { console.error('Error reopening topic', e); }
  }, [channel, parentChannel]);

  const handleDeleteTopic = useCallback(async () => {
    if (onDeleteTopicProp) return onDeleteTopicProp(channel as any);
    if (!channel) return;
    try { await channel.delete(); } catch (e) { console.error('Error deleting topic', e); }
  }, [channel, onDeleteTopicProp]);

  const { members } = useChannelMembers(channel);
  const { channelName: profileChannelName, channelImage, channelDescription, isPinned } = useChannelProfile(channel);

  let finalChannelName = profileChannelName;
  let finalParentChannelName = parentChannelName;

  // If this is the proxy 'general' channel, show the team name as the main name and hide the parent name.
  if (isGroupChannel(channel) && channel?.data?.name === 'general' && channel.cid) {
    const realChannelName = client?.activeChannels[channel.cid]?.data?.name;
    if (realChannelName && realChannelName !== 'general') {
      finalChannelName = realChannelName;
      finalParentChannelName = undefined;
    }
  }

  const [showAddMemberModal, setShowAddMemberModal] = useState(false);
  const [showEditChannelModal, setShowEditChannelModal] = useState(false);
  const [showEditTopicModal, setShowEditTopicModal] = useState(false);
  const [showSearchPanel, setShowSearchPanel] = useState(false);
  const [showSettingsPanel, setShowSettingsPanel] = useState(false);

  // Reset open sub-panels whenever target channel changes
  useEffect(() => {
    setShowSearchPanel(false);
    setShowSettingsPanel(false);
    setShowEditChannelModal(false);
    setShowEditTopicModal(false);
    setShowAddMemberModal(false);
  }, [channel?.cid]);

  // Permission: only owner or moderator can edit channel info (banned users cannot)
  const canEditChannel = (isTeamChannel || isTopic) && !isBanned && canManageChannel(currentUserRole);

  const handleEditChannelClick = useCallback(() => {
    if (isTopic) {
      setShowEditTopicModal(true);
    } else {
      setShowEditChannelModal(true);
    }
  }, [isTopic]);

  const handleAddMemberClick = useCallback(() => {
    if (onAddMemberClick) return onAddMemberClick();
    setShowAddMemberModal(true);
  }, [onAddMemberClick]);

  // virtualizer anchors for page-level virtualization
  const virtualizerAnchorRef = useRef<HTMLDivElement | null>(null);
  const [startMargin, setStartMargin] = useState(0);

  // Use the headless tabs hook
  const tabs = useChannelInfoTabs({
    channel: channel as any,
    members: members as any,
    AvatarComponent,
    currentUserId,
    currentUserRole,
    onAddMemberClick: isTeamChannel && !isPreviewMode ? handleAddMemberClick : undefined,
    onRemoveMember: handleRemoveMember,
    onBanMember: handleBanMember,
    onUnbanMember: handleUnbanMember,
    onPromoteMember: handlePromoteMember,
    onDemoteMember: handleDemoteMember,
    addMemberButtonLabel,
    AddMemberButtonComponent,
    MemberItemComponent,
    MediaItemComponent,
    LinkItemComponent,
    FileItemComponent,
    EmptyStateComponent,
    LoadingComponent,
    isVisible,
    isPreviewMode,
    roleLabels,
  });

  // Calculate startMargin for Virtualizer (distance from body top to virtualizer anchor)
  useEffect(() => {
    const body = scrollContainerRef.current;
    const anchor = virtualizerAnchorRef.current;
    if (!body || !anchor) return;
    const bodyRect = body.getBoundingClientRect();
    const anchorRect = anchor.getBoundingClientRect();
    setStartMargin(anchorRect.top - bodyRect.top + body.scrollTop);
  }, [isVisible, tabs.activeTab, isBanned, isPreviewMode]);

  if (!channel) return null;

  return (
    <div className={`ermis-channel-info ${className}`.trim()}>
      <HeaderComponent title={title} onClose={onClose} />
      <div className="ermis-channel-info__body" ref={scrollContainerRef}>
        <CoverComponent
          channelName={finalChannelName}
          channelImage={channelImage}
          channelDescription={channelDescription}
          AvatarComponent={AvatarComponent}
          canEdit={canEditChannel}
          onEditClick={handleEditChannelClick}
          isPublic={Boolean(channel?.data?.public)}
          isTeamChannel={isTeamChannel}
          parentChannelName={finalParentChannelName}
          isTopic={isTopic}
          isE2ee={isE2ee}
          encryptionEpoch={encryptionEpoch}
        />

        {isBanned && (
          <div className="ermis-channel-info__banned-banner">
            <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
              <circle cx="12" cy="12" r="10"></circle>
              <line x1="4.93" y1="4.93" x2="19.07" y2="19.07"></line>
            </svg>
            <span className="ermis-channel-info__banned-banner-text">You have been banned from this channel</span>
          </div>
        )}
        {!isBanned && isPreviewMode && (
          <div className="ermis-channel-info__preview-actions">
            <button
              className="ermis-channel-info__join-btn"
              onClick={() => channel?.acceptInvite('join').catch(e => console.error('Failed to join public channel', e))}
            >
              Join Channel
            </button>
          </div>
        )}
        {!isBanned && (
          <>
            {!isPreviewMode && (
              <ActionsComponent
                channel={channel}
                onSearchClick={() => setShowSearchPanel(true)}
                onSettingsClick={() => setShowSettingsPanel(true)}
                onLeaveChannel={handleLeaveChannel}
                onDeleteChannel={handleDeleteChannel}
                onTruncateChannel={onTruncateChannelProp ? () => onTruncateChannelProp(channel) : undefined}
                onTruncateChannelForMe={onTruncateChannelForMeProp ? () => onTruncateChannelForMeProp(channel) : undefined}
                onBlockUser={handleBlockUser}
                onUnblockUser={handleUnblockUser}
                onPin={handlePinChannel}
                onUnpin={handleUnpinChannel}
                onCloseTopic={handleCloseTopic}
                onReopenTopic={handleReopenTopic}
                onDeleteTopic={handleDeleteTopic}
                onCreateTopic={onCreateTopicProp ? () => onCreateTopicProp(channel) : undefined}
                isTeamChannel={isTeamChannel}
                isTopic={isTopic}
                isClosedTopic={isClosedTopic}
                isBlocked={isBlocked}
                isMuted={isMuted}
                isPinned={isPinned}
                onMuteChannel={handleMuteChannel}
                onUnmuteChannel={handleUnmuteChannel}
                topicsEnabled={channel?.data?.topics_enabled === true}
                currentUserRole={currentUserRole}
                isE2ee={isE2ee}
                encryptionInitialized={Boolean(client?.encryptionManager?.initialized)}
                encryptionEpoch={encryptionEpoch}
                onRotateKey={!isTopic && isE2ee && canManageChannel(currentUserRole) ? handleRotateKey : undefined}
                rotateKeyDisabled={isRotatingKey || isBlocked || isClosedTopic}
                onEnableE2ee={canEnableChannelE2ee({
                  currentUserRole,
                  createdById: (channel?.data as any)?.created_by_id,
                  currentUserId,
                  isTopic,
                  isE2ee,
                }) ? handleEnableE2ee : undefined}
                enableE2eeDisabled={isEnablingE2ee || isBlocked || isClosedTopic || !client?.encryptionManager?.initialized}
                searchLabel={actionsSearchLabel}
                settingsLabel={actionsSettingsLabel}
                deleteLabel={actionsDeleteLabel}
                truncateLabel={actionsTruncateLabel}
                truncateForMeLabel={actionsTruncateForMeLabel}
                leaveLabel={actionsLeaveLabel}
                blockLabel={actionsBlockLabel}
                unblockLabel={actionsUnblockLabel}
                pinLabel={isTopic ? (actionsPinTopicLabel || 'Pin topic') : (actionsPinLabel || 'Pin channel')}
                unpinLabel={isTopic ? (actionsUnpinTopicLabel || 'Unpin topic') : (actionsUnpinLabel || 'Unpin channel')}
                muteLabel={actionsMuteLabel}
                unmuteLabel={actionsUnmuteLabel}
                closeTopicLabel={actionsCloseTopicLabel}
                reopenTopicLabel={actionsReopenTopicLabel}
                deleteTopicLabel={actionsDeleteTopicLabel}
                createTopicLabel={actionsCreateTopicLabel}
              />
            )}

            <TabHeaderComponent
              activeTab={tabs.activeTab}
              onTabChange={tabs.handleTabChange}
              availableTabs={tabs.availableTabs}
              tabCounts={{} as any}
            />

            <div
              ref={virtualizerAnchorRef}
              className="ermis-channel-info__media-content"
              style={tabs.isPending ? PENDING_STYLE : READY_STYLE}
            >
              {tabs.isPending || (tabs.loading && tabs.contentTab !== 'members') ? (
                <tabs.Loading tab={tabs.activeTab} />
              ) : tabs.isTabEmpty ? (
                <tabs.EmptyState label={tabs.emptyLabel} />
              ) : (
                <MemoizedVirtualizer 
                  scrollRef={scrollContainerRef} 
                  startMargin={startMargin} 
                  data={tabs.vlistData} 
                  renderItem={tabs.renderVlistItem} 
                />
              )}
            </div>

            {/* Media Lightbox */}
            {tabs.lightboxItems.length > 0 && (
              <MediaLightbox
                items={tabs.lightboxItems}
                initialIndex={tabs.lightboxIndex}
                isOpen={tabs.lightboxOpen}
                onClose={tabs.closeLightbox}
              />
            )}

            {showAddMemberModal && (() => {
              const ModalComp = AddMemberModalComponent || AddMemberModal;
              return (
                <ModalComp
                  channel={channel}
                  currentMembers={members as any}
                  onClose={() => setShowAddMemberModal(false)}
                  AvatarComponent={AvatarComponent}
                  title={addMemberModalTitle}
                  searchPlaceholder={addMemberSearchPlaceholder}
                  loadingText={addMemberLoadingText}
                  emptyText={addMemberEmptyText}
                  addLabel={addMemberAddLabel}
                />
              );
            })()}

            {showEditChannelModal && (() => {
              const ModalComp = EditChannelModalComponent || EditChannelModal;
              return (
                <ModalComp
                  channel={channel}
                  onClose={() => setShowEditChannelModal(false)}
                  onSave={onEditChannelProp}
                  AvatarComponent={AvatarComponent}
                  title={editChannelModalTitle}
                  nameLabel={editChannelNameLabel}
                  descriptionLabel={editChannelDescriptionLabel}
                  namePlaceholder={editChannelNamePlaceholder}
                  descriptionPlaceholder={editChannelDescriptionPlaceholder}
                  publicLabel={editChannelPublicLabel}
                  saveLabel={editChannelSaveLabel}
                  cancelLabel={editChannelCancelLabel}
                  savingLabel={editChannelSavingLabel}
                  changeAvatarLabel={editChannelChangeAvatarLabel}
                  imageAccept={editChannelImageAccept}
                  maxImageSize={editChannelMaxImageSize}
                  maxImageSizeError={editChannelMaxImageSizeError}
                />
              );
            })()}

            {showEditTopicModal && (() => {
              const ModalComp = EditTopicModalComponent || TopicModal;
              return (
                <ModalComp
                  isOpen={true}
                  onClose={() => setShowEditTopicModal(false)}
                  topic={channel}
                />
              );
            })()}
          </>
        )}
      </div>

      {/* Search Panel — slides over entire ChannelInfo body */}
      {channel && showSearchPanel && (() => {
        const SearchPanel = MessageSearchPanelComponent || MessageSearchPanel;
        return (
          <SearchPanel
            isOpen={showSearchPanel}
            onClose={() => setShowSearchPanel(false)}
            channel={channel}
            AvatarComponent={AvatarComponent}
          />
        );
      })()}

      {/* Settings Panel — slides over entire ChannelInfo body */}
      {channel && showSettingsPanel && (() => {
        const SettingsPanel = ChannelSettingsPanelComponent || ChannelSettingsPanel;
        return (
          <SettingsPanel
            isOpen={showSettingsPanel}
            onClose={() => setShowSettingsPanel(false)}
            channel={channel}
            workspaceTopicsTitle={settingsWorkspaceTopicsTitle}
            topicsFeatureName={settingsTopicsFeatureName}
            topicsFeatureDescription={settingsTopicsFeatureDescription}
          />
        );
      })()}
    </div>
  );
});

ChannelInfo.displayName = 'ChannelInfo';
