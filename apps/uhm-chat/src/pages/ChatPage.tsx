import { useState, useCallback, useMemo, useEffect, useRef } from 'react'
import { useTranslation } from 'react-i18next'
import { useSearchParams } from 'react-router-dom'
import { ChannelList, Channel, VirtualMessageList, ChannelHeader, ChannelInfo, useOptionalCallContext, useChatCore, useRecoveryPin, isGroupChannel, isTopicChannel, isPendingMember, canStartDirectCall } from '@ermis-network/ermis-chat-react'
import type { Channel as ChannelType, Event as SdkEvent, RestoreProgressRecord } from '@ermis-network/ermis-chat-sdk'
import { Info, Phone, Video, Image as ImageIcon, Film, Mic, Paperclip, LockKeyhole, RotateCw, Hash, Music } from 'lucide-react'
import * as Tooltip from '@radix-ui/react-tooltip'
import { UhmMusicRoomPlayer } from '@/features/chat/UhmMusicRoomPlayer'
import { SidebarHeader } from '@/components/SidebarHeader'
import { ContactsPanel } from '@/features/chat/ContactsPanel'
import { InvitesPanel } from '@/features/chat/InvitesPanel'
import { TopicsPanel } from '@/features/chat/TopicsPanel'
import { SearchPanel } from '@/features/chat/SearchPanel'
import { UhmChannelRecoveryIndicator } from "@/features/chat/UhmChannelRecoveryIndicator"
import { ChannelListSkeleton } from '@/features/chat/ChannelListSkeleton'
import { ChannelListEmpty } from '@/features/chat/ChannelListEmpty'
import { UhmChannelActions } from '@/features/chat/UhmChannelActions'
import { ChannelEmptyState } from '@/features/chat/ChannelEmptyState'
import { CustomCreateChannelModal } from '@/components/custom/CustomCreateChannelModal'
import { ConnectionStatusBanner } from '@/features/chat/ConnectionStatusBanner'
import { useConnectionStatus } from '@/hooks/useConnectionStatus'
import { useUIStore } from '@/store/useUIStore'
import { UhmMessageActions, UhmMessageInfoActions } from '@/features/chat/UhmMessageActions'
import { UhmMessageInput } from '@/features/chat/UhmMessageInput'
import { GlobalPickers } from '@/features/chat/GlobalPickers'
import { UhmChannelInfoHeader } from '@/features/chat/UhmChannelInfoHeader'
import { UhmChannelInfoCover } from '@/features/chat/UhmChannelInfoCover'
import { UhmEditChannelModal } from '@/features/chat/UhmEditChannelModal'
import { UhmTopicModal } from '@/features/chat/UhmTopicModal'
import { UhmChannelInfoActions } from '@/features/chat/UhmChannelInfoActions'
import { UhmChannelInfoTabHeader } from '@/features/chat/UhmChannelInfoTabHeader'
import { UhmAddMemberButton } from '@/features/chat/UhmAddMemberButton'
import { UhmAddMemberModal } from '@/features/chat/UhmAddMemberModal'
import { UhmMessageSearchPanel } from '@/features/chat/UhmMessageSearchPanel'
import { UhmChannelSettingsPanel } from '@/features/chat/UhmChannelSettingsPanel'
import { UhmMemberItem } from '@/features/chat/UhmMemberItem'
import { UhmTabEmptyState } from '@/features/chat/UhmTabEmptyState'
import { UhmTabLoadingState } from '@/features/chat/UhmTabLoadingState'
import { UhmSignalMessage } from '@/features/chat/UhmSignalMessage'
import { UhmPollMessage } from '@/features/chat/UhmPollMessage'
import { UserProfileModal } from '@/features/chat/UserProfileModal'
import { UhmRecoveryPinDialog } from '@/features/chat/UhmRecoveryPinDialog'
import { SyncStatusBanner } from '@/features/chat/SyncStatusBanner'
import { MessageGapIndicator } from '@/features/chat/MessageGapIndicator'
import { secureSessionScope } from '@/features/chat/secureSessionNotice'
import { SEO } from '@/components/SEO'
import { useTotalUnreadCount } from '@/hooks/useTotalUnreadCount'
import { useNotification } from '@/hooks/useNotification'
import { useSyncStatus } from '@/hooks/useSyncStatus'
import { useRecoveryGateAcknowledgement } from '@/hooks/useRecoveryGateAcknowledgement'
import { isSafari } from '@/utils/browser'
import { toast } from 'sonner'
import { beginUrlChannelRestore, isUrlChannelRestorePending } from '@/utils/urlChannelRestore'

const CHANNEL_LIST_FILTERS = { type: ['messaging', 'team'] } as any
const UHM_MESSAGE_RENDERERS = { signal: UhmSignalMessage, poll: UhmPollMessage }

const isEffectiveE2eeChannel = (channel: ChannelType | null | undefined, client: any) => {
  if (channel?.data?.mls_enabled === true) return true
  if (channel?.data?.gate === true || channel?.data?.e2ee_group_id === channel?.cid) return false
  const parentCid = channel?.data?.parent_cid as string | undefined
  if (!parentCid) return false
  return client?.activeChannels?.[parentCid]?.data?.mls_enabled === true
}

const isUserGatedRestoreProgress = (progress: RestoreProgressRecord | null | undefined) =>
  Boolean(
    progress &&
    (progress.requires_user_action === 'unlock_recovery_vault' ||
      (progress.target_epochs?.length || 0) > 0 ||
      (progress.permanent_gaps?.length || 0) > 0 ||
      (progress.transient_failures?.length || 0) > 0),
  )

export function ChatPage() {
  const { t, i18n } = useTranslation()
  const [searchParams, setSearchParams] = useSearchParams()
  const { client, activeChannel, setActiveChannel } = useChatCore()
  const callContext = useOptionalCallContext()
  const remoteOngoingCall = activeChannel?.cid ? callContext?.remoteOngoingCalls?.[activeChannel.cid] : undefined
  const isLocalCallInActiveChannel = Boolean(
    callContext?.callStatus &&
    callContext.callStatus !== 'ended' &&
    activeChannel?.cid &&
    callContext.activeCallCid === activeChannel.cid,
  )
  const isVoiceCallActiveInChannel =
    (isLocalCallInActiveChannel && callContext?.callType !== 'video') ||
    Boolean(remoteOngoingCall && !remoteOngoingCall.isVideo)
  const isVideoCallActiveInChannel =
    (isLocalCallInActiveChannel && callContext?.callType === 'video') ||
    Boolean(remoteOngoingCall?.isVideo)
  const canCallActiveChannel = canStartDirectCall(activeChannel, client?.userID)
  const recovery = useRecoveryPin()
  const recoveryGateAcknowledgement = useRecoveryGateAcknowledgement(client?.userID ? JSON.stringify([client.baseURL,client.projectId,client.userID]) : undefined, client)
  const { status, retryConnection } = useConnectionStatus(client)
  const totalUnreadCount = useTotalUnreadCount()
  useNotification(activeChannel)
  const syncState = useSyncStatus(client)
  const [sessionProgressHost, setSessionProgressHost] = useState<HTMLDivElement | null>(null)

  // Directly update browser tab title with unread count (more reliable than Helmet)
  useEffect(() => {
    document.title = totalUnreadCount > 0
      ? `(${totalUnreadCount > 99 ? '99+' : totalUnreadCount}) Uhm Chat`
      : 'Uhm Chat'
  }, [totalUnreadCount])

  const [activePanel, setActivePanel] = useState<'channels' | 'contacts' | 'invites' | 'topics'>('channels')
  const [isSearchMode, setIsSearchMode] = useState(false)
  const [searchQuery, setSearchQuery] = useState('')
  const [drillDownChannel, setDrillDownChannel] = useState<ChannelType | null>(null)

  // Auto-clear drill-down when activeChannel switches to a non-topic channel
  // (e.g. user clicks a DM in the collapsed ChannelList — the ChannelList's internal
  // handler calls setActiveChannel but doesn't know about drillDownChannel)
  useEffect(() => {
    if (!activeChannel || !drillDownChannel) return
    // If the activeChannel is NOT a child topic of drillDownChannel, clear drill-down
    const isChildTopic = activeChannel.data?.parent_cid === drillDownChannel.cid
    const isSameChannel = activeChannel.cid === drillDownChannel.cid
    if (!isChildTopic && !isSameChannel) {
      setDrillDownChannel(null)
      setActivePanel('channels')
    }
  }, [activeChannel, drillDownChannel])
  const [showChannelInfo, setShowChannelInfo] = useState(false)
  const [showMusicRoom, setShowMusicRoom] = useState(false)
  const [hasOpenedInfo, setHasOpenedInfo] = useState(false)
  const [infoChannel, setInfoChannel] = useState<ChannelType | null>(null)
  const [profileUserId, setProfileUserId] = useState<string | null>(null)
  const [rotatingKeyCid, setRotatingKeyCid] = useState<string | null>(null)
  const [isRecoveryGateOpen, setIsRecoveryGateOpen] = useState(false)
  const [activeRestoreProgress, setActiveRestoreProgress] = useState<RestoreProgressRecord | null>(null)
  const [activeRestoreProgressCheckedCid, setActiveRestoreProgressCheckedCid] = useState<string | null>(null)
  const activeRestorePromptedCidRef = useRef<string | null>(null)
  const activeRestoreProgressRequestRef = useRef(0)
  const {
    isCreateChannelModalOpen,
    closeCreateChannelModal,
    topicAction,
    openCreateTopicModal,
    openEditTopicModal,
    closeTopicModal,
    openEmojiPicker
  } = useUIStore()

  // Track if we are currently restoring from URL
  const isRestoringRef = useRef(false)
  const [hasAttemptedRestore, setHasAttemptedRestore] = useState(false)
  const [urlRestoreNotice, setUrlRestoreNotice] = useState<'none' | 'slow' | 'error'>('none')
  const [urlRestoreAttempt, setUrlRestoreAttempt] = useState(0)
  const previouslySelectedCidRef = useRef<string | null>(null)
  // Skeleton stays until the message list signals it has loaded and scrolled.
  // This prevents the "double flash" gap between skeleton unmount and fadeListIn.
  const [isMessageListReady, setIsMessageListReady] = useState(false)

  // 1. Restore active channel from URL on mount
  // Instead of calling ch.watch() (which duplicates the queryChannels call from
  // ChannelList and causes double batch API calls + missing topics), we wait for
  // the ChannelList's queryChannels to finish and pick up the hydrated channel.
  useEffect(() => {
    if (!client?.userID) return;

    const channelId = searchParams.get('channel')
    const channelType = searchParams.get('type') || 'messaging'

    if (!channelId || activeChannel || isRestoringRef.current || hasAttemptedRestore) {
      if (!channelId) setHasAttemptedRestore(true)
      return
    }

    isRestoringRef.current = true
    setUrlRestoreNotice('none')
    const ownerUser = client.userID, ownerHost = client.baseURL
    const auth = (client as any)._captureAuthScope?.()
    let disposed = false
    const isCurrent = () => {
      if (disposed || client.userID !== ownerUser || client.baseURL !== ownerHost) return false
      try { auth?.assertCurrent(); return true } catch { return false }
    }

    /** Apply the restored channel to React state.
     *  Do NOT call markChannelAsFullyQueried here — queryChannels only loads
     *  ~1 message per channel (sidebar preview). useChannelMessages must still
     *  call channel.query() to load the full 25 messages for the chat view. */
    const applyChannel = (ch: ChannelType) => {
      if (!isCurrent()) return
      isRestoringRef.current = false
      setUrlRestoreNotice('none')

      if (isTopicChannel(ch) && ch.data?.parent_cid) {
        const parentCid = ch.data.parent_cid as string
        const parent = client.activeChannels[parentCid]
        if (parent) {
          setActiveChannel(ch)
          setDrillDownChannel(parent)
          setActivePanel('topics')
        } else {
          setActiveChannel(ch)
        }
      } else if (isGroupChannel(ch) && ch.data?.topics_enabled) {
        setActiveChannel(ch)
        setDrillDownChannel(ch)
        setActivePanel('topics')
      } else {
        setActiveChannel(ch)
      }

      setHasAttemptedRestore(true)
    }

    const cid = `${channelType}:${channelId}`
    const cancel = beginUrlChannelRestore<ChannelType>({
      getCached: () => {
        if (!isCurrent()) throw new Error('URL restore owner changed')
        const ch = client.activeChannels[cid]
        return ch?.initialized ? ch : undefined
      },
      subscribe: onChannels => {
        const sub = client.on('channels.queried', onChannels)
        return () => sub.unsubscribe()
      },
      loadFallback: async () => {
        if (!isCurrent()) throw new Error('URL restore owner changed')
        const fallback = client.channel(channelType, channelId)
        await fallback.watch({ messages: { limit: 25 } })
        return fallback
      },
      onReady: applyChannel,
      onSlow: () => { if (isCurrent()) setUrlRestoreNotice('slow') },
      onError: () => {
        if (!isCurrent()) return
        isRestoringRef.current = false
        setUrlRestoreNotice('error')
        setHasAttemptedRestore(true)
      },
    })
    return () => {
      disposed = true
      cancel()
      isRestoringRef.current = false
    }
  }, [client, client?.userID, searchParams, activeChannel, hasAttemptedRestore, setActiveChannel, urlRestoreAttempt])

  // 2. Sync actual selection to URL. A slow/failed initial restore is not a deselection.
  useEffect(() => {
    if (isRestoringRef.current) return
    if (activeChannel?.id) {
      previouslySelectedCidRef.current = activeChannel.cid
      if (!hasAttemptedRestore) setHasAttemptedRestore(true)
      const currentId = searchParams.get('channel'), currentType = searchParams.get('type')
      if (currentId !== activeChannel.id || currentType !== activeChannel.type) {
        setSearchParams({ channel: activeChannel.id, type: activeChannel.type }, { replace: true })
      }
    } else if (hasAttemptedRestore && previouslySelectedCidRef.current) {
      previouslySelectedCidRef.current = null
      if (searchParams.get('channel')) setSearchParams({}, { replace: true })
    }
  }, [activeChannel?.id, activeChannel?.type, setSearchParams, searchParams, hasAttemptedRestore])

  // Reset infoChannel whenever activeChannel changes so ChannelInfo stays synced with the active channel
  useEffect(() => {
    setInfoChannel(null);
  }, [activeChannel?.cid]);

  const refreshActiveRestoreProgress = useCallback(async () => {
    const requestId = activeRestoreProgressRequestRef.current + 1
    activeRestoreProgressRequestRef.current = requestId
    setActiveRestoreProgressCheckedCid(null)

    if (!activeChannel?.id || !activeChannel.type || !activeChannel.cid || !isEffectiveE2eeChannel(activeChannel, client)) {
      setActiveRestoreProgress(null)
      return
    }
    const cid = activeChannel.cid
    const progress = await recovery.loadRestoreProgress(activeChannel.type, activeChannel.id)
    if (activeRestoreProgressRequestRef.current !== requestId) return
    setActiveRestoreProgress(progress)
    setActiveRestoreProgressCheckedCid(cid)
  }, [
    activeChannel?.id,
    activeChannel?.type,
    activeChannel?.cid,
    activeChannel?.data?.mls_enabled,
    activeChannel?.data?.parent_cid,
    client,
    recovery,
  ])

  useEffect(() => {
    refreshActiveRestoreProgress()
  }, [refreshActiveRestoreProgress, recovery.recoveryStatus])

  useEffect(() => {
    if (!client?.on) return
    const sub = client.on('e2ee.restore_progress' as any, (event: any) => {
      if (!activeChannel?.cid || event?.cid !== activeChannel.cid) return
      setActiveRestoreProgress(event.restore_progress || null)
      setActiveRestoreProgressCheckedCid(event.cid)
    })
    return () => sub.unsubscribe()
  }, [client, activeChannel?.cid])

  useEffect(() => {
    const status = recovery.recoveryStatus
    if (!status) return
    if (status.unlocked || client?.encryptionManager?.isRecoveryVaultUnlocked() || status.autoUnlockUnavailable) {
      setIsRecoveryGateOpen(false)
      return
    }
    const alreadyAcknowledged = recoveryGateAcknowledgement.areAllAcknowledged(status.incompleteChannels)
    setIsRecoveryGateOpen(!alreadyAcknowledged)
  }, [client, recovery.recoveryStatus, recoveryGateAcknowledgement])

  useEffect(() => {
    if (!activeChannel?.id || !isEffectiveE2eeChannel(activeChannel, client)) return
    if (recovery.recoveryStatus?.autoUnlockUnavailable || recovery.recoveryStatus?.unlocked ||
        client?.encryptionManager?.isRecoveryVaultUnlocked()) return
    if (!activeChannel.cid || activeRestoreProgressCheckedCid !== activeChannel.cid) return

    if (!activeRestoreProgress) {
      if (
        !recoveryGateAcknowledgement.isAcknowledged(activeChannel.cid) &&
        recovery.recoveryStatus?.hasVault &&
        recovery.recoveryStatus?.incompleteChannels.includes(activeChannel.cid) &&
        activeRestorePromptedCidRef.current !== activeChannel.cid
      ) {
        activeRestorePromptedCidRef.current = activeChannel.cid || null
        setIsRecoveryGateOpen(true)
      }
      return
    }

    const needsRestore =
      isUserGatedRestoreProgress(activeRestoreProgress) &&
      ['pending', 'partial', 'failed'].includes(activeRestoreProgress.status)
    if (!needsRestore) return

    if (
      !recoveryGateAcknowledgement.isAcknowledged(activeRestoreProgress.cid) &&
      recovery.recoveryStatus?.hasVault &&
      activeRestorePromptedCidRef.current !== activeRestoreProgress.cid
    ) {
      activeRestorePromptedCidRef.current = activeRestoreProgress.cid
      setIsRecoveryGateOpen(true)
    }
  }, [
    activeChannel?.id,
    activeChannel?.type,
    activeChannel?.cid,
    activeChannel?.data?.mls_enabled,
    activeChannel?.data?.parent_cid,
    activeRestoreProgress,
    activeRestoreProgressCheckedCid,
    recoveryGateAcknowledgement,
    client,
    recovery,
  ])

  const acknowledgeCurrentRecoveryGate = useCallback(() => {
    const cids = [...(recovery.recoveryStatus?.incompleteChannels || [])]
    if (activeRestoreProgress && isUserGatedRestoreProgress(activeRestoreProgress)) {
      cids.push(activeRestoreProgress.cid)
    }
    recoveryGateAcknowledgement.acknowledge(cids)
    activeRestorePromptedCidRef.current = activeChannel?.cid || null
    setIsRecoveryGateOpen(false)
  }, [activeChannel?.cid, activeRestoreProgress, recovery.recoveryStatus, recoveryGateAcknowledgement])

  // Localized action labels passed to SDK ChannelList/TopicList
  const actionLabels = useMemo(() => ({
    pinChannel: t('actions.pin_channel'),
    unpinChannel: t('actions.unpin_channel'),
    pinTopic: t('actions.pin_topic'),
    unpinTopic: t('actions.unpin_topic'),
    blockUser: t('actions.block_user'),
    unblockUser: t('actions.unblock_user'),
    editTopic: t('actions.edit_topic'),
    closeTopic: t('actions.close_topic'),
    reopenTopic: t('actions.reopen_topic'),
    createTopic: t('actions.create_topic'),
    deleteTopic: t('actions.delete_topic'),
    deleteChannel: t('actions.delete_channel'),
    leaveChannel: t('actions.leave_channel'),
    truncateChannel: t('actions.truncate_channel'),
    muteChannel: t('actions.mute_channel'),
    unmuteChannel: t('actions.unmute_channel'),
  }), [t])

  const systemMessageTranslations = useMemo(() => ({
    changeName: t('system_messages.changeName'),
    changeAvatar: t('system_messages.changeAvatar'),
    changeDescription: t('system_messages.changeDescription'),
    removed: t('system_messages.removed'),
    banned: t('system_messages.banned'),
    unbanned: t('system_messages.unbanned'),
    promoted: t('system_messages.promoted'),
    demoted: t('system_messages.demoted'),
    permissionsUpdated: t('system_messages.permissionsUpdated'),
    joined: t('system_messages.joined'),
    declined: t('system_messages.declined'),
    left: t('system_messages.left'),
    clearedHistory: t('system_messages.clearedHistory'),
    changeType: t('system_messages.changeType'),
    cooldownOn: t('system_messages.cooldownOn'),
    cooldownOff: t('system_messages.cooldownOff'),
    bannedWordsUpdated: t('system_messages.bannedWordsUpdated'),
    added: t('system_messages.added'),
    adminTransfer: t('system_messages.adminTransfer'),
    pinned: t('system_messages.pinned'),
    unpinned: t('system_messages.unpinned'),
    pollCreated: t('system_messages.pollCreated'),
    pollClosed: t('system_messages.pollClosed'),
    public: t('system_messages.public'),
    private: t('system_messages.private'),
    userFallback: t('system_messages.user_fallback'),
    adminFallback: t('system_messages.admin_fallback'),
    durationUnitMin: t('signal_messages.durationUnitMin'),
    durationUnitSec: t('signal_messages.durationUnitSec'),
  }), [t])

  const signalMessageTranslations = useMemo(() => ({
    calling: t('signal_messages.calling'),
    incomingAudioCall: t('signal_messages.incomingAudioCall'),
    incomingVideoCall: t('signal_messages.incomingVideoCall'),
    outgoingAudioCall: t('signal_messages.outgoingAudioCall'),
    outgoingVideoCall: t('signal_messages.outgoingVideoCall'),
    missedAudioCall: t('signal_messages.missedAudioCall'),
    missedVideoCall: t('signal_messages.missedVideoCall'),
    cancelAudioCall: t('signal_messages.cancelAudioCall'),
    cancelVideoCall: t('signal_messages.cancelVideoCall'),
    rejectedAudioCallRecipient: t('signal_messages.rejectedAudioCallRecipient'),
    rejectedAudioCallYou: t('signal_messages.rejectedAudioCallYou'),
    rejectedVideoCallRecipient: t('signal_messages.rejectedVideoCallRecipient'),
    rejectedVideoCallYou: t('signal_messages.rejectedVideoCallYou'),
    busyRecipient: t('signal_messages.busyRecipient'),
    durationUnitMin: t('signal_messages.durationUnitMin'),
    durationUnitSec: t('signal_messages.durationUnitSec'),
  }), [t])

  const pendingInviteeLabel = useCallback(
    (name?: string) => t('overlays.pendingInviteeLabel', { name: name || '' }),
    [t],
  )
  const pinnedMessagesLabel = useCallback(
    (count: number) => t('overlays.pinnedMessagesLabel', { count }),
    [t],
  )
  const typingIndicatorLabel = useCallback((users: Array<{ id: string; name?: string }>) => {
    const names = users.map((user) => user.name || user.id)
    if (names.length === 1) return t('overlays.typing.isTyping', { name: names[0] })
    if (names.length === 2) {
      return t('overlays.typing.areTyping', { name1: names[0], name2: names[1] })
    }
    return t('overlays.typing.multipleTyping', {
      name1: names[0],
      name2: names[1],
      count: names.length - 2,
    })
  }, [t])

  const activeRestoreTotal = useMemo(() => {
    if (!activeRestoreProgress) return 0
    const target = activeRestoreProgress.target_epochs?.length || 0
    const known = new Set([
      ...activeRestoreProgress.completed_epochs,
      ...activeRestoreProgress.permanent_gaps.map((gap) => gap.epoch),
      ...activeRestoreProgress.transient_failures.map((failure) => failure.epoch),
    ]).size
    return Math.max(target, known)
  }, [activeRestoreProgress])
  const getRestoreBadge = useCallback((channel: ChannelType): { label: string; tone: 'pending' | 'running' | 'gap' } | null => {
    const cid = channel.cid
    if (!cid) return null
    const progress = activeRestoreProgress?.cid === cid ? activeRestoreProgress : null
    if (progress?.status === 'running') {
      const total = progress.target_epochs?.length || activeRestoreTotal
      return {
        label: total > 0
          ? t('recovery_pin.restore_progress_short', { restored: progress.completed_epochs.length, total })
          : t('recovery_pin.status_restore_running'),
        tone: 'running',
      }
    }
    if (!recovery.recoveryStatus?.unlocked && !client?.encryptionManager?.isRecoveryVaultUnlocked() && (
      (isUserGatedRestoreProgress(progress) && ['pending', 'partial', 'failed'].includes(progress?.status || '')) ||
      recovery.recoveryStatus?.incompleteChannels.includes(cid))
    ) {
      return { label: t('recovery_pin.status_restore_pending'), tone: 'pending' }
    }
    if (progress?.permanent_gaps.length) {
      return { label: t('e2ee.recovery_history_gap'), tone: 'gap' }
    }
    return null
  }, [activeRestoreProgress, activeRestoreTotal, client, recovery.recoveryStatus, t])

  const roleLabels = useMemo(() => ({
    owner: t('roles.owner'),
    moder: t('roles.moder'),
    member: t('roles.member'),
    pending: t('roles.pending'),
  }), [t])

  const handleTopicDrillDown = useCallback((channel: ChannelType) => {
    setDrillDownChannel(channel)
    setActiveChannel(channel)
    setActivePanel('topics')
  }, [setActiveChannel])

  const handleBackFromTopics = useCallback(() => {
    setActivePanel('channels')
    setDrillDownChannel(null)
  }, [])

  const openRecoveryChannel = useCallback((channel: ChannelType) => {
    if (isGroupChannel(channel) && channel.data?.topics_enabled) {
      handleTopicDrillDown(channel)
      return
    }
    const parentCid = channel.data?.parent_cid
    const parent = typeof parentCid === 'string' ? client.activeChannels[parentCid] : undefined
    setActiveChannel(channel)
    setDrillDownChannel(parent || null)
    setActivePanel(parent ? 'topics' : 'channels')
  }, [client, handleTopicDrillDown, setActiveChannel])


  const handleTruncateChannel = useCallback(async (channel: ChannelType) => {
    try {
      await channel.truncate()
      toast.success(t('chat.history_cleared', 'History cleared'));
    } catch (err) {
      console.error('Failed to truncate channel', err)
      toast.error(t('chat.history_clear_failed', 'Failed to clear history'));
    }
  }, [t])

  const handleTruncateChannelForMe = useCallback(async (channel: ChannelType) => {
    try {
      await channel.truncate({ for_me: true })
      toast.success(t('chat.history_cleared', 'History cleared'));
    } catch (err) {
      console.error('Failed to clear history for me', err)
      toast.error(t('chat.history_clear_failed', 'Failed to clear history'));
    }
  }, [t])

  const handleDeleteChannel = useCallback(async (channel?: ChannelType) => {
    const target = channel || infoChannel || activeChannel
    if (!target) return
    try {
      await target.delete()
      if (
        activeChannel?.cid === target.cid ||
        activeChannel?.data?.parent_cid === target.cid ||
        drillDownChannel?.cid === target.cid ||
        infoChannel?.cid === target.cid ||
        infoChannel?.data?.parent_cid === target.cid
      ) {
        setShowChannelInfo(false)
        setInfoChannel(null)
        if (drillDownChannel?.cid === target.cid) {
          setDrillDownChannel(null)
          setActivePanel('channels')
        }
        if (activeChannel?.cid === target.cid || activeChannel?.data?.parent_cid === target.cid) {
          setActiveChannel(null)
        }
      }
      toast.success(t('chat.channel_deleted', 'Channel deleted'))
    } catch (err) {
      console.error('Failed to delete channel', err)
      toast.error(t('chat.channel_delete_failed', 'Failed to delete channel'))
    }
  }, [activeChannel, drillDownChannel, infoChannel, setActiveChannel, t])

  const handleDeleteTopic = useCallback(async (topic: ChannelType) => {
    const target = topic || infoChannel || activeChannel
    if (!target) return
    try {
      await target.delete()
      if (activeChannel?.cid === target.cid || infoChannel?.cid === target.cid) {
        setShowChannelInfo(false)
        setInfoChannel(null)
        if (activeChannel?.cid === target.cid) {
          const parentCid = target.data?.parent_cid as string | undefined
          const parentChannel = parentCid ? client.activeChannels[parentCid] : drillDownChannel
          setActiveChannel(parentChannel || null)
        }
      }
      toast.success(t('chat.topic_deleted', 'Topic deleted'))
    } catch (err) {
      console.error('Failed to delete topic', err)
      toast.error(t('chat.topic_delete_failed', 'Failed to delete topic'))
    }
  }, [activeChannel, client.activeChannels, drillDownChannel, infoChannel, setActiveChannel, t])

  const toggleChannelInfo = useCallback(() => {
    setHasOpenedInfo(true)
    setInfoChannel(null) // use activeChannel from context
    setShowChannelInfo((prev) => !prev)
  }, [])

  const handleMentionClick = useCallback((userId: string) => {
    setProfileUserId(userId);
  }, []);

  const handleAddReactionClick = useCallback((e: React.MouseEvent, messageId: string) => {
    if (!activeChannel) return;
    const rect = e.currentTarget.getBoundingClientRect();
    const layoutId = `emoji-picker-trigger-${messageId}`;
    openEmojiPicker(rect, async (emoji) => {
      try {
        await activeChannel.sendReaction(messageId, emoji);
      } catch (err) {
        console.error('Failed to send reaction from global picker', err);
      }
    }, layoutId);
  }, [activeChannel, openEmojiPicker]);

  const handleSendMessageFromProfile = useCallback(async (userId: string, existingChannel?: ChannelType) => {
    if (!client || !client.userID) return;
    try {
      if (existingChannel) {
        setActiveChannel(existingChannel);
      } else {
        const dmChannel = client.channel('messaging', {
          members: [client.userID, userId]
        });
        await dmChannel.watch();
        setActiveChannel(dmChannel);
      }
      // Reset panels to channels view
      setActivePanel('channels');
      setDrillDownChannel(null);
    } catch (e) {
      console.error('Error navigating to DM', e);
    }
  }, [client, setActiveChannel]);

  const [activeLocalEpoch, setActiveLocalEpoch] = useState<{cid: string; epoch: number} | null>(null)
  const activeEpochScopeCid = activeChannel ? secureSessionScope(activeChannel) : undefined
  useEffect(() => {
    const cid = activeChannel?.cid
    const scopeCid = activeEpochScopeCid
    if (!client || !cid || !scopeCid) return
    const update = () => {
      const epoch = client.encryptionManager?.getEpoch(scopeCid) ?? -1
      setActiveLocalEpoch(prior => prior?.cid === scopeCid && prior.epoch === epoch ? prior : {cid: scopeCid, epoch})
    }
    update()
    const handleScopedEvent = (event: SdkEvent) => {
      if (event.cid === cid || event.cid === scopeCid) update()
    }
    const subscriptions = ['e2ee.state_changed', 'e2ee.channel_ready', 'e2ee.sync_state', 'e2ee.post_join_sync']
      .map((type) => client.on(type as any, handleScopedEvent))
    subscriptions.push(client.on('e2ee.initialized' as any, update))
    return () => { subscriptions.forEach((sub) => sub.unsubscribe()) }
  }, [activeChannel?.cid, activeEpochScopeCid, client, client?.userID])

  /** Info button injected into ChannelHeader's right side */
  const renderHeaderRight = useCallback(
    (channel: ChannelType, actionDisabled?: boolean) => {
      const isE2ee = isEffectiveE2eeChannel(channel, client)
      const isTopic = isTopicChannel(channel) || Boolean(channel.data?.parent_cid)
      const currentUserRole = client.userID ? channel.state?.members?.[client.userID]?.channel_role : undefined
      const canRotateKey = isE2ee && !isTopic && ['owner', 'moder'].includes(String(currentUserRole))
      const encryptionManager = client.encryptionManager
      const rotating = rotatingKeyCid === channel.cid
      const restoreBadge = isE2ee ? getRestoreBadge(channel) : null
      const channelScopeCid = secureSessionScope(channel)
      const liveEpoch = encryptionManager?.getEpoch(channelScopeCid) ?? -1
      const localEpoch = liveEpoch >= 0 ? liveEpoch : (activeLocalEpoch?.cid === channelScopeCid ? activeLocalEpoch.epoch : -1)

      const handleRotateKey = async () => {
        if (!canRotateKey || !encryptionManager?.initialized || !channel.cid || rotating) return
        try {
          setRotatingKeyCid(channel.cid)
          const result = await encryptionManager.keyRotation(channel.cid)
          toast.success(t('e2ee.rotate_success', { epoch: result.epoch }))
        } catch (err: any) {
          console.error('[E2EE] Key rotation failed', err)
          toast.error(err?.message || t('e2ee.rotate_failed'))
        } finally {
          setRotatingKeyCid(null)
        }
      }

      return (
        <>
          {isE2ee && (
            <div
              className="hidden sm:inline-flex items-center gap-1.5 h-7 px-2 rounded-full border border-emerald-200 bg-emerald-50 text-[11px] font-semibold text-emerald-700 dark:border-emerald-500/20 dark:bg-emerald-500/10 dark:text-emerald-300"
              title={t('e2ee.enabled')}
            >
              <LockKeyhole className="w-3.5 h-3.5" />
              <span>{t('e2ee.badge')}</span>
              {typeof encryptionManager?.getEpoch === 'function' && !isTopic && (
                <span className="font-mono opacity-70">{localEpoch >= 0 ? localEpoch : '…'}</span>
              )}
            </div>
          )}
          {restoreBadge?.tone === 'gap' ? (
            <button type="button" onClick={toggleChannelInfo}
              className="inline-flex h-7 items-center rounded-full bg-zinc-100 px-2 text-xs text-zinc-700 dark:bg-zinc-800 dark:text-zinc-200"
              aria-label={t('e2ee.recovery_view_history')}>
              {restoreBadge.label}
            </button>
          ) : restoreBadge && (
            <div className={`hidden md:inline-flex h-7 items-center gap-1.5 rounded-full px-2 text-[11px] font-semibold ${
              restoreBadge.tone === 'running'
                  ? 'bg-sky-50 text-sky-700 dark:bg-sky-500/10 dark:text-sky-300'
                  : 'bg-zinc-100 text-zinc-600 dark:bg-zinc-800 dark:text-zinc-300'
            }`}>
              <span>{restoreBadge.label}</span>
            </div>
          )}
          {canRotateKey && (
            <button
              className="inline-flex items-center justify-center w-8 h-8 rounded-full text-amber-600 dark:text-amber-300 hover:bg-amber-50 dark:hover:bg-amber-500/10 transition-all active:scale-95 disabled:opacity-30 disabled:cursor-not-allowed"
              onClick={handleRotateKey}
              title={t('e2ee.rotate_key')}
              aria-label={t('e2ee.rotate_key')}
              disabled={actionDisabled || !encryptionManager?.initialized || rotating}
            >
              <RotateCw className={`w-[17px] h-[17px] ${rotating ? 'animate-spin' : ''}`} />
            </button>
          )}
          {/* Music Room Toggle Button for Group Channels */}
          {isGroupChannel(channel) && (
            <button
              className={`inline-flex items-center justify-center w-8 h-8 rounded-full transition-all active:scale-95 ${
                showMusicRoom
                  ? 'bg-violet-100 dark:bg-violet-950/60 text-violet-600 dark:text-violet-300'
                  : 'text-zinc-500 dark:text-zinc-400 hover:bg-zinc-100 dark:hover:bg-zinc-800 hover:text-zinc-700 dark:hover:text-zinc-200'
              }`}
              onClick={() => setShowMusicRoom((prev) => !prev)}
              title={t('music.room_title')}
              aria-label={t('music.room_title')}
              disabled={actionDisabled}
            >
              <Music className="w-[17px] h-[17px]" />
            </button>
          )}
          <button
            className="inline-flex items-center justify-center w-8 h-8 rounded-full text-zinc-500 dark:text-zinc-400 hover:bg-zinc-100 dark:hover:bg-zinc-800 hover:text-zinc-700 dark:hover:text-zinc-200 transition-all active:scale-95"
            onClick={toggleChannelInfo}
            title={t('chat.info_title_channel')}
            aria-label={t('chat.info_title_channel')}
            disabled={actionDisabled}
          >
            <Info className="w-[18px] h-[18px]" />
          </button>
        </>
      )
    },
    [activeLocalEpoch, client, getRestoreBadge, rotatingKeyCid, showMusicRoom, t, toggleChannelInfo],
  )

  const safariCallTooltip = t('safari_call.tooltip', 'Calls are not supported on Safari. Please use Chrome or Firefox.')

  /** Wrap a button with Radix Tooltip (Safari only) */
  const withSafariTooltip = (btn: React.ReactNode) => (
    <Tooltip.Provider delayDuration={200}>
      <Tooltip.Root>
        <Tooltip.Trigger asChild>{btn}</Tooltip.Trigger>
        <Tooltip.Portal>
          <Tooltip.Content
            side="bottom"
            sideOffset={6}
            className="z-[99999] max-w-[240px] rounded-lg bg-zinc-900 dark:bg-zinc-100 px-3 py-2 text-xs leading-relaxed text-zinc-100 dark:text-zinc-900 shadow-xl animate-in fade-in-0 zoom-in-95 data-[state=closed]:animate-out data-[state=closed]:fade-out-0 data-[state=closed]:zoom-out-95"
          >
            {safariCallTooltip}
            <Tooltip.Arrow className="fill-zinc-900 dark:fill-zinc-100" />
          </Tooltip.Content>
        </Tooltip.Portal>
      </Tooltip.Root>
    </Tooltip.Provider>
  )

  const handleCallWithDeviceCheck = useCallback(
    async (type: 'audio' | 'video', onClick: () => void) => {
      if (!canCallActiveChannel) {
        toast.error(t('chat.call.friendship_required', 'You need to be friends before starting a call.'))
        return
      }
      if (remoteOngoingCall) {
        toast.info(t('call.call_in_progress_other_device', 'Call in progress on another device'))
        return
      }

      try {
        const isLinux = /Linux/.test(navigator.userAgent) && !/Android/.test(navigator.userAgent);
        if (isLinux) {
          alert(t('call.linux_coming_soon', 'Coming soon: Calls are not yet supported on Linux.'));
          return;
        }

        if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
          toast.error(t('call.unsupported', 'Your browser does not support media devices.'));
          return;
        }

        // Try to acquire the media first to verify devices actually exist and permissions are granted
        const constraints = type === 'video' ? { video: true, audio: true } : { audio: true };
        const stream = await navigator.mediaDevices.getUserMedia(constraints);

        // Stop the tracks immediately, we just wanted to check availability
        stream.getTracks().forEach(track => track.stop());

        // If successful, proceed with the actual call
        onClick();
      } catch (error: any) {
        console.error('Failed to check media devices:', error);
        if (error.name === 'NotFoundError' || error.name === 'DevicesNotFoundError') {
          if (type === 'video') {
            toast.error(t('call.no_cam_mic', 'No camera or microphone found. Cannot start video call.'));
          } else {
            toast.error(t('call.no_mic', 'No microphone found.'));
          }
        } else if (error.name === 'NotAllowedError' || error.name === 'PermissionDeniedError') {
          toast.error(t('call.permission_denied', 'Permission to access camera/microphone was denied.'));
        } else {
          toast.error(t('call.device_error', 'Could not access media devices.'));
        }
      }
    },
    [canCallActiveChannel, remoteOngoingCall, t],
  )

  /** Audio call button injected into ChannelHeader */
  const renderAudioCallButton = useCallback(
    (onClick: () => void, disabled?: boolean) => {
      const btn = (
        <button
          className={`inline-flex items-center justify-center w-8 h-8 rounded-full transition-all active:scale-95 disabled:opacity-30 disabled:cursor-not-allowed ${
            isVoiceCallActiveInChannel
              ? 'bg-emerald-500/15 text-emerald-600 dark:bg-emerald-500/20 dark:text-emerald-400 ring-1 ring-emerald-500/40 hover:bg-emerald-500/25'
              : 'text-zinc-500 dark:text-zinc-400 hover:bg-zinc-100 dark:hover:bg-zinc-800 hover:text-zinc-700 dark:hover:text-zinc-200'
          }`}
          data-call-active={isVoiceCallActiveInChannel ? 'true' : undefined}
          onClick={isSafari ? undefined : () => handleCallWithDeviceCheck('audio', onClick)}
          disabled={isSafari || disabled}
          title={isSafari ? undefined : t('actions.audio_call', 'Audio Call')}
        >
          <Phone className="w-[18px] h-[18px]" />
        </button>
      )
      return isSafari ? withSafariTooltip(btn) : btn
    },
    [handleCallWithDeviceCheck, isVoiceCallActiveInChannel, t, safariCallTooltip],
  )

  /** Video call button injected into ChannelHeader */
  const renderVideoCallButton = useCallback(
    (onClick: () => void, disabled?: boolean) => {
      const btn = (
        <button
          className={`inline-flex items-center justify-center w-8 h-8 rounded-full transition-all active:scale-95 disabled:opacity-30 disabled:cursor-not-allowed ${
            isVideoCallActiveInChannel
              ? 'bg-emerald-500/15 text-emerald-600 dark:bg-emerald-500/20 dark:text-emerald-400 ring-1 ring-emerald-500/40 hover:bg-emerald-500/25'
              : 'text-zinc-500 dark:text-zinc-400 hover:bg-zinc-100 dark:hover:bg-zinc-800 hover:text-zinc-700 dark:hover:text-zinc-200'
          }`}
          data-call-active={isVideoCallActiveInChannel ? 'true' : undefined}
          onClick={isSafari ? undefined : () => handleCallWithDeviceCheck('video', onClick)}
          disabled={isSafari || disabled}
          title={isSafari ? undefined : t('actions.video_call', 'Video Call')}
        >
          <Video className="w-[18px] h-[18px]" />
        </button>
      )
      return isSafari ? withSafariTooltip(btn) : btn
    },
    [handleCallWithDeviceCheck, isVideoCallActiveInChannel, t, safariCallTooltip],
  )

  // Reset UI state when leaving a channel or channel is deleted
  useEffect(() => {
    if (!client) return;
    const notifiedDeletedCids = new Set<string>();

    const handleChannelExit = (event: SdkEvent) => {
      // In member.removed, event.member.user_id is the target; self-leave may only populate event.user.id.
      const removedUserId = event.member?.user_id || event.user?.id;
      const isTargetMe = event.type === 'member.removed' && removedUserId === client.userID;
      const isDelete = event.type === 'channel.deleted' || event.type === 'notification.channel_deleted';
      const eventCid =
        event.cid ||
        event.channel?.cid ||
        (event.channel_type && event.channel_id ? `${event.channel_type}:${event.channel_id}` : undefined);

      if ((isTargetMe || isDelete) && eventCid) {
        const isCurrentContextAffected =
          activeChannel?.cid === eventCid ||
          activeChannel?.data?.parent_cid === eventCid ||
          drillDownChannel?.cid === eventCid ||
          infoChannel?.cid === eventCid ||
          infoChannel?.data?.parent_cid === eventCid;

        if (isCurrentContextAffected) {
          const actorId = event.user?.id || event.user_id;
          if (isDelete && actorId && actorId !== client.userID && !notifiedDeletedCids.has(eventCid)) {
            notifiedDeletedCids.add(eventCid);
            const deletedName =
              event.channel?.name ||
              (activeChannel?.cid === eventCid ? activeChannel?.data?.name : undefined) ||
              (drillDownChannel?.cid === eventCid ? drillDownChannel?.data?.name : undefined) ||
              eventCid;
            toast.info(t('notifications.channel_deleted', { name: deletedName }));
          }
          setShowChannelInfo(false);
          setInfoChannel(null);
          if (drillDownChannel?.cid === eventCid) {
            setDrillDownChannel(null);
            setActivePanel('channels');
          }
          if (activeChannel?.cid === eventCid || activeChannel?.data?.parent_cid === eventCid) {
            setActiveChannel(null);
          }
        }
      }
    };

    const listeners = [
      client.on('member.removed', handleChannelExit),
      client.on('channel.deleted', handleChannelExit),
      client.on('notification.channel_deleted', handleChannelExit),
    ];

    return () => listeners.forEach(l => l.unsubscribe());
  }, [client, activeChannel, drillDownChannel, infoChannel, setActiveChannel, t]);

  // Auto-accept topics when parent channel invitation is accepted
  useEffect(() => {
    if (!client) return;

    const handleInviteAccepted = async (event: any) => {
      const acceptedUserId = event.member?.user_id || event.member?.user?.id || event.user?.id || event.user_id;
      if (acceptedUserId === client.userID) {
        const acceptedCid = event.cid;
        if (!acceptedCid) return;

        // Wait a bit for the SDK state to settle
        setTimeout(async () => {
          const channel = client.activeChannels[acceptedCid];
          if (channel && isGroupChannel(channel)) {
            // Find all pending topics of this team channel
            const topics: ChannelType[] = Object.values(client.activeChannels).filter((ch: any) =>
              isTopicChannel(ch) &&
              (ch.data?.parent_cid === acceptedCid || ch.cid.includes(channel.id))
            ) as ChannelType[];

            for (const topic of topics) {
              const ms = topic.state?.membership as any;
              if (isPendingMember(ms?.channel_role)) {
                topic.acceptInvite('accept').catch(() => { });
              }
            }
          }
        }, 500);
      }
    };

    const sub = client.on('notification.invite_accepted', handleInviteAccepted);
    return () => sub.unsubscribe();
  }, [client]);

  const channelInfoTitle = useMemo(() => {
    const targetChannel = infoChannel || activeChannel
    if (!targetChannel) return ''
    const isTopic = !!targetChannel.data?.parent_cid
    return isTopic ? t('chat.info_title_topic') : t('chat.info_title_channel')
  }, [infoChannel, activeChannel, t])

  // Cover only the initial channel restore/message layout. Global sync failures
  // and background work stay in the existing nonblocking status banner; they
  // cannot hide an initialized, loaded channel indefinitely.
  const hasUrlChannel = !!searchParams.get('channel')
  const isRestoringFromUrl = isUrlChannelRestorePending({
    hasUrlChannel,
    notice: urlRestoreNotice,
    channelRestored: hasAttemptedRestore,
    messagesReady: isMessageListReady,
  })

  const CustomMemberItem = useCallback((props: any) => (
    <UhmMemberItem {...props} onUserClick={setProfileUserId} />
  ), []);

  // Signal from VirtualMessageList that it has finished loading messages and is visible.
  // This lets the skeleton overlay stay until the actual content is ready.
  const handleMessageListReady = useCallback(() => {
    setIsMessageListReady(true)
  }, [])

  return (
    <div className="relative flex h-screen w-full overflow-hidden">
      <SEO title={totalUnreadCount > 0 ? `(${totalUnreadCount > 99 ? '99+' : totalUnreadCount}) Uhm Chat` : 'Uhm Chat'} />


      {/* Sidebar */}
      <div className="w-[380px] border-r border-zinc-200/50 dark:border-zinc-800/50 h-full relative overflow-hidden backdrop-blur-xl z-20 shadow-[1px_0_10px_rgba(0,0,0,0.02)] shrink-0 flex flex-col">
        <SyncStatusBanner syncState={syncState} client={client} container={sessionProgressHost}
          onOpenChannel={openRecoveryChannel}
          activeCid={activeChannel?.cid}
          activeEncrypted={isEffectiveE2eeChannel(activeChannel, client)} />

        {/* Channels + Topics — width-based push animation */}
        {/* Channel list shrinks 380→66px (overflow-hidden clips to avatars on left) */}
        {/* Topics panel fills the remaining 314px, creating a push effect */}
        <div className="relative min-h-0 flex flex-1">
          {/* Channel list — shrinks width, overflow-hidden clips to show only avatars */}
          <div
            className={`shrink-0 overflow-hidden transition-[width] duration-300 ease-in-out ${drillDownChannel ? 'channel-sidebar-collapsed' : ''}`}
            style={{ width: drillDownChannel ? 66 : 380 }}
          >
            {/* Inner always 380px — parent clips it */}
            <div className="w-[380px] h-full flex flex-col">
              {/* SidebarHeader — fades out when collapsed */}
              <div
                className={`transition-opacity duration-250 ${
                  drillDownChannel ? 'opacity-0 pointer-events-none' : 'opacity-100'
                }`}
              >
                <SidebarHeader
                  onNavigate={setActivePanel}
                  isSearchMode={isSearchMode}
                  searchQuery={searchQuery}
                  onSearchQueryChange={setSearchQuery}
                  onSearchOpen={() => setIsSearchMode(true)}
                  onSearchClose={() => { setIsSearchMode(false); setSearchQuery('') }}
                />
              </div>

              <div ref={drillDownChannel ? undefined : setSessionProgressHost} className="pointer-events-none relative z-40 h-0 shrink-0" data-session-progress-host="channels" />

              {/* Metadata rows are usable while Client-owned sync updates previews in place. */}
              <div className="flex-1 overflow-hidden relative">
                <ChannelList
                  sessionReadiness
                  AvatarStatusComponent={UhmChannelRecoveryIndicator}
                  filters={CHANNEL_LIST_FILTERS}
                  showPendingInvites={false}
                  onTopicDrillDown={handleTopicDrillDown}
                  onAddTopic={openCreateTopicModal}
                  onEditTopic={openEditTopicModal}
                  LoadingIndicator={ChannelListSkeleton}
                  EmptyStateIndicator={ChannelListEmpty}
                  ChannelActionsComponent={UhmChannelActions}
                  onDeleteChannel={handleDeleteChannel}
                  onDeleteTopic={handleDeleteTopic}
                  onTruncateChannel={handleTruncateChannel}
                  actionLabels={actionLabels}
                  deletedMessageLabel={t('chat.deleted_message')}
                  stickerMessageLabel={t('chat.preview_sticker')}
                  photoMessageLabel={<span className="inline-flex items-center gap-1"><ImageIcon className="w-3.5 h-3.5" />{t('chat.preview_photo')}</span>}
                  videoMessageLabel={<span className="inline-flex items-center gap-1"><Film className="w-3.5 h-3.5" />{t('chat.preview_video')}</span>}
                  voiceRecordingMessageLabel={<span className="inline-flex items-center gap-1"><Mic className="w-3.5 h-3.5" />{t('chat.preview_voice')}</span>}
                  fileMessageLabel={<span className="inline-flex items-center gap-1"><Paperclip className="w-3.5 h-3.5" />{t('chat.preview_file')}</span>}
                  encryptedMessageLabel={t('chat.encrypted_message', 'Encrypted message')}
                  encryptedMessageUnavailableLabel={t('chat.encrypted_message_unavailable', 'Encrypted message unavailable')}
                  systemMessageTranslations={systemMessageTranslations}
                  signalMessageTranslations={signalMessageTranslations}
                  generalTopicLabel={t('chat.topics_general', 'Chủ đề chung')}
                />

                {/* SearchPanel overlay */}
                <div className={`absolute inset-0 z-10 transition-all duration-200 ease-out ${isSearchMode
                  ? 'scale-100 opacity-100'
                  : 'scale-95 opacity-0 pointer-events-none'
                  }`}>
                  {isSearchMode && (
                    <SearchPanel
                      searchQuery={searchQuery}
                      onSelectChannel={(channel) => { 
                        setIsSearchMode(false); 
                        setSearchQuery('');
                        
                        if (isTopicChannel(channel) && channel.data?.parent_cid) {
                          const parentCid = channel.data.parent_cid as string
                          const parent = client.activeChannels[parentCid]
                          if (parent) {
                            setDrillDownChannel(parent)
                            setActivePanel('topics')
                          }
                        } else if (isGroupChannel(channel) && channel.data?.topics_enabled) {
                          setDrillDownChannel(channel)
                          setActivePanel('topics')
                        } else {
                          setDrillDownChannel(null)
                          setActivePanel('channels')
                        }
                      }}
                    />
                  )}
                </div>
              </div>
            </div>
          </div>

          {/* Topics panel — fills remaining space, pushes in from right */}
          <div
            className={`overflow-hidden border-l border-zinc-200/50 dark:border-zinc-800/50 transition-[width] duration-300 ease-in-out ${
              drillDownChannel ? 'flex-1' : 'w-0 border-l-0'
            }`}
          >
            {drillDownChannel && (
              <TopicsPanel
                channel={drillDownChannel}
                progressHostRef={setSessionProgressHost}
                onBack={handleBackFromTopics}
                onCreateTopic={openCreateTopicModal}
                onEditTopic={openEditTopicModal}
                onDeleteTopic={handleDeleteTopic}
                onShowChannelInfo={() => { setHasOpenedInfo(true); setInfoChannel(drillDownChannel); setShowChannelInfo(true) }}
                deletedMessageLabel={t('chat.deleted_message')}
                stickerMessageLabel={t('chat.preview_sticker')}
                photoMessageLabel={<span className="inline-flex items-center gap-1"><ImageIcon className="w-3.5 h-3.5" />{t('chat.preview_photo')}</span>}
                videoMessageLabel={<span className="inline-flex items-center gap-1"><Film className="w-3.5 h-3.5" />{t('chat.preview_video')}</span>}
                voiceRecordingMessageLabel={<span className="inline-flex items-center gap-1"><Mic className="w-3.5 h-3.5" />{t('chat.preview_voice')}</span>}
                fileMessageLabel={<span className="inline-flex items-center gap-1"><Paperclip className="w-3.5 h-3.5" />{t('chat.preview_file')}</span>}
                encryptedMessageLabel={t('chat.encrypted_message', 'Encrypted message')}
                encryptedMessageUnavailableLabel={t('chat.encrypted_message_unavailable', 'Encrypted message unavailable')}
                systemMessageTranslations={systemMessageTranslations}
                signalMessageTranslations={signalMessageTranslations}
              />
            )}
          </div>
        </div>

        {/* Collapsed menu overlay — renders SidebarHeader but hides search/+ via CSS */}
        <div
          className={`absolute top-0 left-0 w-[66px] z-10 transition-opacity duration-250 collapsed-sidebar-header ${
            drillDownChannel ? 'opacity-100' : 'opacity-0 pointer-events-none'
          }`}
        >
          <SidebarHeader
            onNavigate={setActivePanel}
            isSearchMode={false}
            searchQuery=""
            onSearchQueryChange={() => {}}
            onSearchOpen={() => {}}
            onSearchClose={() => {}}
          />
        </div>

        {/* Contacts Panel — absolute overlay that slides over everything */}
        <div className={`absolute inset-0 z-20 flex flex-col transition-transform duration-300 ease-in-out ${activePanel === 'contacts' ? 'translate-x-0' : 'translate-x-full'}`}>
          <ContactsPanel onBack={() => setActivePanel('channels')} />
        </div>

        {/* Invites Panel — absolute overlay that slides over everything */}
        <div className={`absolute inset-0 z-20 flex flex-col transition-transform duration-300 ease-in-out ${activePanel === 'invites' ? 'translate-x-0' : 'translate-x-full'}`}>
          <InvitesPanel onBack={() => setActivePanel('channels')} />
        </div>
      </div>

      {/* Main Chat Area */}
      <div className="flex-1 flex flex-col relative min-w-0">
        {/* Message area skeleton — only covers the chat area (not the sidebar).
            Stays visible until URL restore and initial message layout are done. */}
        {hasUrlChannel && (
          <div className={`absolute inset-0 z-[50] flex flex-col bg-white dark:bg-[#13111c] transition-opacity duration-300 ease-out ${
            isRestoringFromUrl ? 'opacity-100' : 'opacity-0 pointer-events-none'
          }`}>
            {/* Chat header skeleton */}
            <div className="flex items-center gap-3 px-5 py-3 border-b border-zinc-200/50 dark:border-zinc-800/50">
              <div className="w-9 h-9 rounded-full bg-zinc-200 dark:bg-[#2a2640] animate-pulse" />
              <div className="flex flex-col gap-1.5 flex-1">
                <div className="h-4 w-36 rounded-md bg-zinc-200 dark:bg-[#2a2640] animate-pulse" />
                <div className="h-3 w-20 rounded-md bg-zinc-100 dark:bg-[#2a2640]/50 animate-pulse" />
              </div>
              <div className="flex gap-2">
                <div className="w-8 h-8 rounded-full bg-zinc-100 dark:bg-[#2a2640]/60 animate-pulse" />
                <div className="w-8 h-8 rounded-full bg-zinc-100 dark:bg-[#2a2640]/60 animate-pulse" />
                <div className="w-8 h-8 rounded-full bg-zinc-100 dark:bg-[#2a2640]/60 animate-pulse" />
              </div>
            </div>
            {/* Messages area skeleton */}
            <div className="flex-1 flex flex-col justify-end gap-4 p-5">
              {Array.from({ length: 5 }).map((_, i) => (
                <div key={i} className={`flex items-end gap-2.5 ${i % 2 === 0 ? '' : 'flex-row-reverse'}`} style={{ animationDelay: `${i * 120}ms` }}>
                  {i % 2 === 0 && <div className="w-8 h-8 rounded-full bg-zinc-200 dark:bg-[#2a2640] animate-pulse shrink-0" />}
                  <div className={`flex flex-col gap-1 ${i % 2 === 0 ? 'items-start' : 'items-end'}`}>
                    <div className={`h-10 rounded-2xl bg-zinc-100 dark:bg-[#2a2640]/40 animate-pulse ${['w-52', 'w-36', 'w-64', 'w-44', 'w-56'][i]}`} style={{ animationDelay: `${i * 100}ms` }} />
                  </div>
                </div>
              ))}
            </div>
            {/* Input skeleton */}
            <div className="px-5 pb-5">
              <div className="h-12 rounded-2xl bg-zinc-100 dark:bg-[#2a2640]/40 animate-pulse" />
            </div>
          </div>
        )}

        <div className="pointer-events-none absolute inset-x-0 top-0 z-30">
          {/* Connection Status Banner — Slack-style, non-blocking, outside Channel to always render */}
          <ConnectionStatusBanner status={status} onRetry={retryConnection} />
          {/* Sync Progress Banner — shows during active sync */}
          {hasUrlChannel && urlRestoreNotice !== 'none' && !activeChannel && (
            <div role="status" data-url-channel-restore={urlRestoreNotice} className="pointer-events-auto flex items-center justify-between gap-3 border-b border-zinc-200 bg-zinc-50 px-4 py-3 text-sm dark:border-zinc-800 dark:bg-zinc-900">
              <span>{t(urlRestoreNotice === 'slow' ? 'chat.channel_restore_slow' : 'chat.channel_restore_failed')}</span>
              {urlRestoreNotice === 'error' && (
                <button type="button" onClick={() => { setHasAttemptedRestore(false); setUrlRestoreAttempt(value => value + 1) }} className="shrink-0 font-semibold text-violet-600">
                  {t('app.retry', 'Try Again')}
                </button>
              )}
            </div>
          )}
        </div>

        <Channel EmptyStateIndicator={ChannelEmptyState}>
          <ChannelHeader
            title={activeChannel && isGroupChannel(activeChannel) && activeChannel.data?.topics_enabled ? t('chat.topics_general', 'Chủ đề chung') : undefined}
            AvatarComponent={activeChannel && isGroupChannel(activeChannel) && activeChannel.data?.topics_enabled ? () => (
              <div className="w-8 h-8 rounded-full flex items-center justify-center text-zinc-400 dark:text-zinc-500 text-sm font-bold bg-zinc-100 dark:bg-[#2a2640]">
                <Hash className="w-6 h-6" />
              </div>
            ) : undefined}
            renderRight={renderHeaderRight}
            renderAudioCallButton={renderAudioCallButton}
            renderVideoCallButton={renderVideoCallButton}
          />

          {/* Ongoing call status banner when answered on another device */}
          {remoteOngoingCall && !isLocalCallInActiveChannel && (
            <button
              type="button"
              role="status"
              data-testid="remote-ongoing-call-banner"
              onClick={() => toast.info(t('call.call_in_progress_other_device', 'Call in progress on another device'))}
              className="flex w-full cursor-pointer items-center justify-center gap-2 bg-emerald-500 px-4 py-1.5 text-sm font-medium text-white shadow-xs hover:bg-emerald-600 transition-colors"
            >
              <span className="h-2 w-2 rounded-full bg-white animate-pulse" />
              {remoteOngoingCall.isVideo ? (
                <Video className="w-4 h-4 shrink-0" />
              ) : (
                <Phone className="w-4 h-4 shrink-0" />
              )}
              <span>
                {remoteOngoingCall.isVideo
                  ? t('call.ongoing_video', 'Video call in progress')
                  : t('call.ongoing_voice', 'Voice call in progress')}
              </span>
            </button>
          )}

          {/* Music Room Player for Group Channels */}
          {activeChannel && isGroupChannel(activeChannel) && (
            <UhmMusicRoomPlayer
              channel={activeChannel}
              clientUserId={client?.userID}
              isOpen={showMusicRoom}
              onClose={() => setShowMusicRoom(false)}
              onOpen={() => setShowMusicRoom(true)}
            />
          )}

          <VirtualMessageList
            MessageActionsBoxComponent={UhmMessageActions}
            SpecialMessageActionsBoxComponent={UhmMessageInfoActions}
            messageRenderers={UHM_MESSAGE_RENDERERS}
            dateLocale={i18n.language}
            bannedOverlayTitle={t('overlays.bannedTitle', 'You are banned')}
            bannedOverlaySubtitle={t('overlays.bannedSubtitle', 'You have been banned from this channel and cannot send or receive messages.')}
            pendingOverlayTitle={t('overlays.pendingTitle', 'Channel Invitation')}
            pendingOverlaySubtitle={t('overlays.pendingSubtitle', 'You have been invited to join this channel. Do you accept?')}
            pendingRejectLabel={t('overlays.reject', 'Decline')}
            pendingAcceptLabel={t('overlays.accept', 'Accept')}
            pendingSkipLabel={t('overlays.skip', 'Skip')}
            skippedOverlayTitle={t('overlays.skippedTitle', 'Invitation Skipped')}
            skippedOverlaySubtitle={t('overlays.skippedSubtitle', 'You skipped this invitation. You will not receive messages.')}
            skippedAcceptLabel={t('overlays.accept', 'Accept')}
            closedTopicOverlayTitle={t('overlays.closedTopicTitle', 'Topic Closed')}
            closedTopicOverlaySubtitle={t('overlays.closedTopicSubtitle', 'This topic is closed. No new messages can be sent.')}
            closedTopicReopenLabel={t('overlays.reopen', 'Reopen')}
            emptyTitle={t('chat.empty_title')}
            emptySubtitle={t('chat.empty_subtitle')}
            jumpToLatestLabel={t('overlays.jumpToLatest')}
            repairingOverlayTitle={t('encrypted_history.repair_overlay_title')}
            repairingOverlaySubtitle={t('encrypted_history.repair_overlay_description')}
            GapIndicatorComponent={MessageGapIndicator}
            blockedOverlayTitle={t('overlays.blockedTitle')}
            blockedOverlaySubtitle={t('overlays.blockedSubtitle')}
            pendingInviteeLabel={pendingInviteeLabel}
            pinnedMessagesLabel={pinnedMessagesLabel}
            seeAllLabel={t('overlays.seeAll')}
            collapseLabel={t('overlays.collapse')}
            unpinLabel={t('overlays.unpin')}
            stickerLabel={t('overlays.sticker')}
            attachmentLabel={t('chat.preview_attachment', 'Attachment')}
            unavailableMessageLabel={t('chat.message_unavailable', 'Message unavailable')}
            encryptedMessageLabel={t('chat.encrypted_message', 'Encrypted message')}
            encryptedMessageFailedLabel={t('chat.encrypted_message', 'Encrypted message')}
            encryptedMessageDecryptingLabel={t('chat.encrypted_message_decrypting', 'Decrypting encrypted message...')}
            encryptedMessageUnavailableLabel={t('chat.encrypted_message_unavailable', 'Encrypted message unavailable')}
            seeMoreLabel={t('chat.see_more', 'See more')}
            showLessLabel={t('chat.show_less', 'Show less')}
            typingIndicatorLabel={typingIndicatorLabel}
            deletedMessageLabel={t('chat.deleted_message', 'This message was deleted')}
            systemMessageTranslations={systemMessageTranslations}
            signalMessageTranslations={signalMessageTranslations}
            onMentionClick={handleMentionClick}
            onUserNameClick={handleMentionClick}
            onAddReactionClick={handleAddReactionClick}
            onReady={handleMessageListReady}
          />

          {/* Message Input Floating Card */}
          <UhmMessageInput />
        </Channel>
      </div>

      {/* Right Panel — ChannelInfo (instant layout snap + smooth content fade) */}
      <div className={`shrink-0 overflow-hidden border-l border-zinc-200/50 dark:border-zinc-800/50 ${showChannelInfo ? 'w-[380px]' : 'w-0 border-l-0'}`}>
        <div className={`w-[380px] h-full bg-white dark:bg-[#1a1828] transition-opacity duration-200 ease-in ${showChannelInfo ? 'opacity-100' : 'opacity-0'}`}>
          {hasOpenedInfo && (
            <ChannelInfo
              channel={infoChannel || undefined}
              isVisible={showChannelInfo}
              onClose={() => setShowChannelInfo(false)}
              title={channelInfoTitle}
              HeaderComponent={UhmChannelInfoHeader}
              CoverComponent={UhmChannelInfoCover}
              ActionsComponent={UhmChannelInfoActions}
              TabHeaderComponent={UhmChannelInfoTabHeader}
              MessageSearchPanelComponent={UhmMessageSearchPanel}
              ChannelSettingsPanelComponent={UhmChannelSettingsPanel}
              AddMemberButtonComponent={UhmAddMemberButton}
              AddMemberModalComponent={UhmAddMemberModal}
              addMemberButtonLabel={t('actions.add_member')}
              MemberItemComponent={CustomMemberItem}
              EmptyStateComponent={UhmTabEmptyState}
              LoadingComponent={UhmTabLoadingState}
              // MediaItemComponent={UhmMediaItem}
              // LinkItemComponent={UhmLinkItem}
              // FileItemComponent={UhmFileItem}
              EditChannelModalComponent={UhmEditChannelModal}
              EditTopicModalComponent={UhmTopicModal}
              actionsSearchLabel={t('actions.search')}
              actionsSettingsLabel={t('actions.settings')}
              actionsPinLabel={t('actions.pin_channel')}
              actionsUnpinLabel={t('actions.unpin_channel')}
              actionsPinTopicLabel={t('actions.pin_topic')}
              actionsUnpinTopicLabel={t('actions.unpin_topic')}
              actionsBlockLabel={t('actions.block_user')}
              actionsUnblockLabel={t('actions.unblock_user')}
              actionsMuteLabel={t('actions.mute_channel')}
              actionsUnmuteLabel={t('actions.unmute_channel')}
              actionsDeleteLabel={t('actions.delete_channel')}
              actionsTruncateLabel={t('actions.truncate_channel')}
              actionsTruncateForMeLabel={t('actions.truncate_channel_for_me')}
              actionsLeaveLabel={t('actions.leave_channel')}
              actionsCloseTopicLabel={t('actions.close_topic')}
              actionsReopenTopicLabel={t('actions.reopen_topic')}
              actionsDeleteTopicLabel={t('actions.delete_topic')}
              actionsCreateTopicLabel={t('actions.create_topic')}
              onDeleteChannel={handleDeleteChannel}
              onDeleteTopic={handleDeleteTopic}
              onTruncateChannel={handleTruncateChannel}
              onTruncateChannelForMe={handleTruncateChannelForMe}
              onCreateTopic={openCreateTopicModal}
              roleLabels={roleLabels}
            />
          )}
        </div>
      </div>

      {isCreateChannelModalOpen && (
        <CustomCreateChannelModal
          isOpen={isCreateChannelModalOpen}
          onClose={closeCreateChannelModal}
        />
      )}
      {topicAction.type === 'create' && topicAction.channel && (
        <UhmTopicModal
          isOpen={true}
          onClose={closeTopicModal}
          parentChannel={topicAction.channel}
        />
      )}
      {topicAction.type === 'edit' && topicAction.channel && (
        <UhmTopicModal
          isOpen={true}
          onClose={closeTopicModal}
          topic={topicAction.channel}
        />
      )}
      <UserProfileModal
        isOpen={!!profileUserId}
        onClose={() => setProfileUserId(null)}
        userId={profileUserId}
        onSendMessage={handleSendMessageFromProfile}
      />
      <UhmRecoveryPinDialog
        isOpen={isRecoveryGateOpen}
        onClose={acknowledgeCurrentRecoveryGate}
        variant="gate"
        onSkip={acknowledgeCurrentRecoveryGate}
        onUnlocked={() => {
          // Unlock success is not a persistent Not now choice. The protected
          // key suppresses future prompts while available; if local key storage
          // is lost, the account may need its PIN again.
          setIsRecoveryGateOpen(false)
          recovery.refresh()
          refreshActiveRestoreProgress()
        }}
      />
      <GlobalPickers />
    </div>
  )
}
