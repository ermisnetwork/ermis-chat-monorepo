import React, { useEffect, useState, useCallback, useRef } from 'react';
import {
  CALL_ERROR_CODES,
  CallAction,
  CallStatus,
  ErmisCallNode,
  isRetryableCallError,
  type Event,
  type UserCallInfo,
  type CallEventData,
} from '@ermis-network/ermis-chat-sdk';
import { ErmisCallContext, type RemoteOngoingCall } from '../context/ErmisCallContext';
import type { ErmisCallProviderProps } from '../types';
import { canStartDirectCall } from '../channelRoleUtils';

export type { ErmisCallProviderProps } from '../types';

export const ErmisCallProvider: React.FC<ErmisCallProviderProps> = ({
  children,
  client,
  sessionId,
  wasmPath = '/ermis_call_node_wasm_bg.wasm',
  relayUrl = 'https://iroh-relay.ermis.network:8443',
  onCallStart,
  onCallEnd,
  onCallError,
  onIncomingCall,
  onCallAccepted,
  onCallRejected,
}) => {
  const [callNode, setCallNode] = useState<ErmisCallNode | null>(null);
  const [callStatus, setCallStatus] = useState<CallStatus | ''>('');
  const [activeCallCid, setActiveCallCid] = useState<string>('');
  const [remoteOngoingCalls, setRemoteOngoingCalls] = useState<Record<string, RemoteOngoingCall>>({});
  const pendingRemoteCallsRef = useRef<
    Map<string, { callId: string; cid: string; isVideo: boolean; callerUserId?: string; callerSessionId?: string }>
  >(new Map());
  const localActiveCallCidRef = useRef<string>('');
  const [localStream, setLocalStream] = useState<MediaStream | null>(null);
  const [remoteStream, setRemoteStream] = useState<MediaStream | null>(null);
  const [callType, setCallType] = useState<string>('audio');
  const [callerInfo, setCallerInfo] = useState<UserCallInfo | undefined>(undefined);
  const [receiverInfo, setReceiverInfo] = useState<UserCallInfo | undefined>(undefined);
  const [isIncoming, setIsIncoming] = useState<boolean>(false);
  const [isMicMuted, setIsMicMuted] = useState(false);
  const [isVideoMuted, setIsVideoMuted] = useState(true); // Default to true until a video track is added
  const [audioDevices, setAudioDevices] = useState<MediaDeviceInfo[]>([]);
  const [videoDevices, setVideoDevices] = useState<MediaDeviceInfo[]>([]);
  const [selectedAudioDeviceId, setSelectedAudioDeviceId] = useState<string>('');
  const [selectedVideoDeviceId, setSelectedVideoDeviceId] = useState<string>('');
  const [isScreenSharing, setIsScreenSharing] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [isRemoteMicMuted, setIsRemoteMicMuted] = useState(false);
  const [isRemoteVideoMuted, setIsRemoteVideoMuted] = useState(false);
  const [isAccepting, setIsAccepting] = useState(false);
  const [isRejecting, setIsRejecting] = useState(false);
  const [isEnding, setIsEnding] = useState(false);

  // Call duration timer (C7 — exposed via context)
  const [callDuration, setCallDuration] = useState(0);
  const timerRef = useRef<ReturnType<typeof setInterval> | null>(null);

  const startTimer = useCallback(() => {
    setCallDuration(0);
    timerRef.current = setInterval(() => {
      setCallDuration((prev) => prev + 1);
    }, 1000);
  }, []);

  const stopTimer = useCallback(() => {
    if (timerRef.current) {
      clearInterval(timerRef.current);
      timerRef.current = null;
    }
    setCallDuration(0);
  }, []);

  useEffect(() => {
    if (callStatus === CallStatus.CONNECTED) {
      startTimer();
      setIsAccepting(false);
    } else {
      stopTimer();
    }
    if (!callStatus) {
      setIsAccepting(false);
      setIsRejecting(false);
      setIsEnding(false);
      setActiveCallCid('');
      localActiveCallCidRef.current = '';
    }
    return () => stopTimer();
  }, [callStatus, startTimer, stopTimer]);

  // Track ongoing calls active on another device of the same user (ios-005 cross-platform parity).
  useEffect(() => {
    pendingRemoteCallsRef.current.clear();
    setRemoteOngoingCalls({});
    if (!client || !sessionId) return;

    const removeRemoteCall = (targetCid?: string, targetCallId?: string) => {
      if (targetCallId) {
        pendingRemoteCallsRef.current.delete(targetCallId);
      }
      setRemoteOngoingCalls((prev) => {
        if (!targetCid && !targetCallId) return prev;
        let changed = false;
        const next = { ...prev };
        if (targetCid) {
          const existing = next[targetCid];
          if (existing && (!targetCallId || existing.callId === targetCallId)) {
            delete next[targetCid];
            changed = true;
          }
        } else if (targetCallId) {
          for (const [key, val] of Object.entries(next)) {
            if (val.callId === targetCallId) {
              delete next[key];
              changed = true;
            }
          }
        }
        return changed ? next : prev;
      });
    };

    const signalSub = client.on('signal', (event: Event) => {
      const action = event.action as CallAction | undefined;
      const callId = typeof (event as any).call_id === 'string' ? ((event as any).call_id as string) : undefined;
      const cid = typeof event.cid === 'string' ? event.cid : (typeof (event as any).channel?.cid === 'string' ? ((event as any).channel.cid as string) : undefined);
      const eventUserId =
        typeof (event as any).user_id === 'string'
          ? ((event as any).user_id as string)
          : typeof event.user?.id === 'string'
            ? event.user.id
            : undefined;
      const eventSessionId = typeof (event as any).session_id === 'string' ? ((event as any).session_id as string) : undefined;
      const isVideoFlag = typeof (event as any).is_video === 'boolean' ? ((event as any).is_video as boolean) : undefined;
      const currentUserId = client.userID;

      switch (action) {
        case CallAction.CREATE_CALL: {
          if (callId && cid) {
            if (pendingRemoteCallsRef.current.size >= 32) {
              pendingRemoteCallsRef.current.clear();
            }
            pendingRemoteCallsRef.current.set(callId, {
              callId,
              cid,
              isVideo: Boolean(isVideoFlag),
              callerUserId: eventUserId,
              callerSessionId: eventSessionId,
            });
          }
          break;
        }
        case CallAction.ACCEPT_CALL: {
          const pending =
            (callId ? pendingRemoteCallsRef.current.get(callId) : undefined) ||
            (cid ? Array.from(pendingRemoteCallsRef.current.values()).find((entry) => entry.cid === cid) : undefined);
          const resolvedCid = cid || pending?.cid;
          const resolvedCallId = callId || pending?.callId || '';
          if (!resolvedCid) break;

          if (eventSessionId && eventSessionId === sessionId) {
            removeRemoteCall(resolvedCid, resolvedCallId);
            break;
          }

          const answeredByCurrentUserElsewhere =
            Boolean(currentUserId && eventUserId === currentUserId && eventSessionId !== sessionId);
          const outgoingFromCurrentUserElsewhere =
            Boolean(currentUserId && pending?.callerUserId === currentUserId && pending?.callerSessionId !== sessionId);
          if (!answeredByCurrentUserElsewhere && !outgoingFromCurrentUserElsewhere) {
            break;
          }

          const resolvedIsVideo = typeof isVideoFlag === 'boolean' ? isVideoFlag : Boolean(pending?.isVideo);
          setRemoteOngoingCalls((prev) => ({
            ...prev,
            [resolvedCid]: {
              callId: resolvedCallId,
              cid: resolvedCid,
              isVideo: resolvedIsVideo,
            },
          }));
          break;
        }
        case CallAction.CONNECT_CALL: {
          if (!currentUserId || eventUserId !== currentUserId || eventSessionId === sessionId) {
            break;
          }
          const pending =
            (callId ? pendingRemoteCallsRef.current.get(callId) : undefined) ||
            (cid ? Array.from(pendingRemoteCallsRef.current.values()).find((entry) => entry.cid === cid) : undefined);
          const resolvedCid = cid || pending?.cid;
          const resolvedCallId = callId || pending?.callId || '';
          if (!resolvedCid || localActiveCallCidRef.current === resolvedCid) break;

          const resolvedIsVideo = typeof isVideoFlag === 'boolean' ? isVideoFlag : Boolean(pending?.isVideo);
          setRemoteOngoingCalls((prev) => {
            if (prev[resolvedCid]) return prev;
            return {
              ...prev,
              [resolvedCid]: {
                callId: resolvedCallId,
                cid: resolvedCid,
                isVideo: resolvedIsVideo,
              },
            };
          });
          break;
        }
        case CallAction.UPGRADE_CALL: {
          if (callId) {
            const pending = pendingRemoteCallsRef.current.get(callId);
            if (pending) {
              pendingRemoteCallsRef.current.set(callId, { ...pending, isVideo: true });
            }
          }
          if (!cid) break;
          setRemoteOngoingCalls((prev) => {
            const existing = prev[cid];
            if (!existing || (callId && existing.callId && existing.callId !== callId) || existing.isVideo) {
              return prev;
            }
            return {
              ...prev,
              [cid]: { ...existing, isVideo: true },
            };
          });
          break;
        }
        case CallAction.END_CALL:
        case CallAction.REJECT_CALL:
        case CallAction.MISS_CALL: {
          removeRemoteCall(cid, callId);
          break;
        }
        default:
          break;
      }
    });

    const msgUpdatedSub = client.on('message.updated', (event: Event) => {
      const msg = event.message as any;
      if (!msg || msg.type !== 'signal' || typeof msg.text !== 'string') return;
      const code = Number(msg.text.trim().split(/\s+/)[0]);
      const cid = event.cid || msg.cid;
      if ([2, 3, 5, 6, 7, 8, 9, 10].includes(code)) {
        removeRemoteCall(cid, msg.id);
      } else if (code === 4 && cid) {
        setRemoteOngoingCalls((prev) => {
          const existing = prev[cid];
          if (!existing || (msg.id && existing.callId && existing.callId !== msg.id) || existing.isVideo) {
            return prev;
          }
          return {
            ...prev,
            [cid]: { ...existing, isVideo: true },
          };
        });
      }
    });

    return () => {
      signalSub.unsubscribe();
      msgUpdatedSub.unsubscribe();
    };
  }, [client, sessionId]);

  useEffect(() => {
    if (!client || !sessionId) return;

    // Create new call node instance
    const node = new ErmisCallNode(client, sessionId, wasmPath, relayUrl);
    setCallNode(node);

    // Register Call Events
    node.onCallEvent = (data: CallEventData) => {
      setIsIncoming(data.type === 'incoming');
      setCallType(data.callType);
      setCallerInfo(data.callerInfo);
      setReceiverInfo(data.receiverInfo);
      if (data.cid) {
        setActiveCallCid(data.cid);
        localActiveCallCidRef.current = data.cid;
      }
      // C1: Lifecycle callback — incoming call
      if (data.type === 'incoming' && data.callerInfo) {
        onIncomingCall?.(data.callerInfo);
      }
    };

    node.onError = (error: string) => {
      const keepIncomingCallRinging = node.callStatus === CallStatus.RINGING && isRetryableCallError(error);
      // For PERMISSION_DENIED while ringing: keep isAccepting=true so the accept
      // button stays disabled. The user cannot retry until they grant permission
      // in browser settings. isAccepting will reset when the call ends (callStatus='').
      if (!keepIncomingCallRinging) {
        setIsAccepting(false);
      }
      setErrorMessage(keepIncomingCallRinging ? null : error);
      // C1: Lifecycle callback - error
      onCallError?.(error);
    };
    node.onDeviceChange = (audio, video) => {
      setAudioDevices(audio);
      setVideoDevices(video);
      const selected = node.getSelectedDevices();
      if (selected.audioDevice) setSelectedAudioDeviceId(selected.audioDevice.deviceId);
      else if (audio.length > 0) setSelectedAudioDeviceId(audio[0].deviceId);

      if (selected.videoDevice) setSelectedVideoDeviceId(selected.videoDevice.deviceId);
      else if (video.length > 0) setSelectedVideoDeviceId(video[0].deviceId);
    };

    node.onScreenShareChange = (isSharing: boolean) => setIsScreenSharing(isSharing);

    node.getDevices().then(({ audioDevices: a, videoDevices: v }) => {
      setAudioDevices(a);
      setVideoDevices(v);
      const selected = node.getSelectedDevices();
      if (selected.audioDevice) setSelectedAudioDeviceId(selected.audioDevice.deviceId);
      else if (a.length > 0) setSelectedAudioDeviceId(a[0].deviceId);

      if (selected.videoDevice) setSelectedVideoDeviceId(selected.videoDevice.deviceId);
      else if (v.length > 0) setSelectedVideoDeviceId(v[0].deviceId);
    });

    node.onCallStatus = (status: string | null) => {
      const parsedStatus = status as CallStatus | '';
      setCallStatus(parsedStatus);
      if (parsedStatus === CallStatus.ENDED || !parsedStatus) {
        setLocalStream(null);
        setRemoteStream(null);
        setIsIncoming(false);
        setCallStatus('');
        setActiveCallCid('');
        localActiveCallCidRef.current = '';
      }
    };

    node.onLocalStream = (stream: MediaStream) => {
      setLocalStream(stream);
      const audioTracks = stream.getAudioTracks();
      setIsMicMuted(audioTracks.length === 0 || !audioTracks[0].enabled);
      const videoTracks = stream.getVideoTracks();
      setIsVideoMuted(videoTracks.length === 0 || !videoTracks[0].enabled);
    };

    node.onRemoteStream = (stream: MediaStream) => setRemoteStream(stream);

    // Listen for remote peer transceiver state via data channel
    node.onDataChannelMessage = (state: { audio_enable?: boolean; video_enable?: boolean }) => {
      if (typeof state?.audio_enable === 'boolean') {
        setIsRemoteMicMuted(!state.audio_enable);
      }
      if (typeof state?.video_enable === 'boolean') {
        setIsRemoteVideoMuted(!state.video_enable);
      }
    };

    // Listen for remote peer requesting to upgrade call (audio → video)
    // Pattern 2: Automatically switch UI layout to video without prompting.
    node.onUpgradeCall = () => {
      setCallType('video');
      // Note: We don't turn on our own camera automatically.
    };

    return () => {
      const cleanup = async () => {
        try {
          await node.endCall();
        } catch (e) {} // ignore during unmount
      };
      cleanup();
    };
  }, [client, sessionId, wasmPath, relayUrl, onIncomingCall, onCallError]);

  const createCall = useCallback(
    async (type: 'audio' | 'video', cid: string) => {
      if (!callNode) return;
      const channel = client.activeChannels[cid];
      if (channel?.type === 'messaging' && !canStartDirectCall(channel, client.userID)) {
        onCallError?.(CALL_ERROR_CODES.FRIENDSHIP_REQUIRED);
        return;
      }
      if (remoteOngoingCalls[cid]) {
        onCallError?.('call_recipient_busy');
        return;
      }
      setCallType(type);
      setIsIncoming(false);
      setActiveCallCid(cid);
      localActiveCallCidRef.current = cid;

      // Tận dụng Local Cache: Phân giải thông tin đồng bộ ngay trước khi bật modal
      callNode.prefillUserInfo(cid);
      setCallerInfo(callNode.callerInfo);
      setReceiverInfo(callNode.receiverInfo);

      setCallStatus(CallStatus.PREPARING);
      try {
        await callNode.createCall(type, cid);
      } catch (err) {
        // Server rejected the call (e.g. invitation not yet accepted, internal error).
        // Reset call status so the UI returns to idle — do NOT show the raw server
        // message which could expose "Internal server error" to the user.
        setCallStatus('');
        onCallError?.(CALL_ERROR_CODES.CONNECTION_FAILED);
        return;
      }
      // C1: Lifecycle callback — call started
      onCallStart?.(type, cid);
    },
    [callNode, client, onCallError, onCallStart, remoteOngoingCalls],
  );

  const acceptCall = useCallback(async () => {
    if (!callNode || isAccepting) return;
    setIsAccepting(true);
    try {
      await callNode.acceptCall();
      onCallAccepted?.();
    } catch (error) {
      const errorCode = error instanceof Error ? error.message : 'call_connection_failed';
      if (errorCode === CALL_ERROR_CODES.CANCELLED) {
        // Call was cancelled while we were waiting — reset accepting state.
        setIsAccepting(false);
      } else if (isRetryableCallError(errorCode)) {
        // PERMISSION_DENIED: keep button disabled so user cannot spam-click
        // while the browser permission prompt is open. The button will
        // re-enable once the call ends (status reset in the callStatus effect).
        // Do NOT call setIsAccepting(false) here.
      } else {
        setErrorMessage((current) => current || errorCode);
        setIsAccepting(false);
      }
    }
  }, [callNode, isAccepting, onCallAccepted]);

  const rejectCall = useCallback(async () => {
    if (!callNode) return;
    setIsRejecting(true);
    try {
      await callNode.rejectCall();
      setCallStatus('');
      setIsIncoming(false);
      onCallRejected?.();
    } finally {
      setIsRejecting(false);
    }
  }, [callNode, onCallRejected]);

  const endCall = useCallback(async () => {
    if (!callNode) return;
    setIsEnding(true);
    try {
      await callNode.endCall();
      const duration = callDuration;
      setCallStatus('');
      setIsIncoming(false);
      setLocalStream(null);
      setRemoteStream(null);
      onCallEnd?.(duration);
    } finally {
      setIsEnding(false);
    }
  }, [callNode, callDuration, onCallEnd]);

  const toggleScreenShare = useCallback(async () => {
    if (!callNode) return;
    if (isScreenSharing) {
      await callNode.stopScreenShare();
    } else {
      await callNode.startScreenShare();
    }
  }, [callNode, isScreenSharing]);

  const switchAudioDevice = useCallback(
    async (deviceId: string) => {
      if (!callNode) return;
      const success = await callNode.switchAudioDevice(deviceId);
      if (success) setSelectedAudioDeviceId(deviceId);
    },
    [callNode],
  );

  const switchVideoDevice = useCallback(
    async (deviceId: string) => {
      if (!callNode) return;
      const success = await callNode.switchVideoDevice(deviceId);
      if (success) setSelectedVideoDeviceId(deviceId);
    },
    [callNode],
  );

  const clearError = useCallback(() => setErrorMessage(null), []);
  const resetCall = useCallback(() => {
    if (callNode) callNode.destroy();
    setCallStatus('');
    setActiveCallCid('');
    localActiveCallCidRef.current = '';
    setErrorMessage(null);
    setIsIncoming(false);
    setCallDuration(0);
    setCallType('audio');
    setIsAccepting(false);
    setIsRejecting(false);
    setIsEnding(false);
  }, [callNode]);

  const upgradeCall = useCallback(async () => {
    if (!callNode) return;
    await callNode.upgradeCall();
    setCallType('video');
  }, [callNode]);

  const toggleMic = useCallback(async () => {
    if (!callNode || !localStream) return;
    const newMutedState = !isMicMuted;
    await callNode.toggleMic(!newMutedState);
    setIsMicMuted(newMutedState);
  }, [callNode, localStream, isMicMuted]);

  const toggleVideo = useCallback(async () => {
    if (!callNode) return;
    if (localStream) {
      if (localStream.getVideoTracks().length > 0) {
        const newMutedState = !isVideoMuted;
        await callNode.toggleCamera(!newMutedState);
        setIsVideoMuted(newMutedState);
      } else {
        // One-way video case: we are in a video call but our camera is off (no track).
        // Clicking toggle video should add our camera track via requestUpgradeCall.
        // This avoids sending the UPGRADE_CALL signal to the backend again.
        await callNode.requestUpgradeCall(true);
        setIsVideoMuted(false);
      }
    }
  }, [callNode, localStream, isVideoMuted]);

  const value = {
    callNode,
    callStatus,
    activeCallCid,
    remoteOngoingCalls,
    localStream,
    remoteStream,
    callType,
    callerInfo,
    receiverInfo,
    isIncoming,
    createCall,
    acceptCall,
    rejectCall,
    endCall,
    toggleMic,
    toggleVideo,
    isMicMuted,
    isVideoMuted,
    audioDevices,
    videoDevices,
    selectedAudioDeviceId,
    selectedVideoDeviceId,
    isScreenSharing,
    errorMessage,
    toggleScreenShare,
    switchAudioDevice,
    switchVideoDevice,
    clearError,
    isRemoteMicMuted,
    isRemoteVideoMuted,
    upgradeCall,
    callDuration,
    isAccepting,
    isRejecting,
    isEnding,
    resetCall,
  };

  return <ErmisCallContext.Provider value={value}>{children}</ErmisCallContext.Provider>;
};

ErmisCallProvider.displayName = 'ErmisCallProvider';
