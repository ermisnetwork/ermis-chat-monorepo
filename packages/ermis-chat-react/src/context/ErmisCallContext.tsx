import React from 'react';
import { CallStatus, type ErmisCallNode, type UserCallInfo } from '@ermis-network/ermis-chat-sdk';

export type RemoteOngoingCall = {
  callId: string;
  cid: string;
  isVideo: boolean;
};

export type CallContextValue = {
  callNode: ErmisCallNode | null;
  callStatus: CallStatus | '';
  activeCallCid: string;
  remoteOngoingCalls: Record<string, RemoteOngoingCall>;
  localStream: MediaStream | null;
  remoteStream: MediaStream | null;
  callType: string;
  callerInfo?: UserCallInfo | undefined;
  receiverInfo?: UserCallInfo | undefined;
  isIncoming: boolean;
  createCall: (type: 'audio' | 'video', cid: string) => Promise<void>;
  acceptCall: () => Promise<void>;
  rejectCall: () => Promise<void>;
  endCall: () => Promise<void>;
  toggleMic: () => void;
  toggleVideo: () => void;
  isMicMuted: boolean;
  isVideoMuted: boolean;
  audioDevices: MediaDeviceInfo[];
  videoDevices: MediaDeviceInfo[];
  selectedAudioDeviceId: string;
  selectedVideoDeviceId: string;
  isScreenSharing: boolean;
  errorMessage: string | null;
  toggleScreenShare: () => Promise<void>;
  switchAudioDevice: (id: string) => Promise<void>;
  switchVideoDevice: (id: string) => Promise<void>;
  clearError: () => void;
  isRemoteMicMuted: boolean;
  isRemoteVideoMuted: boolean;
  upgradeCall: () => Promise<void>;
  callDuration: number;
  isAccepting: boolean;
  isRejecting: boolean;
  isEnding: boolean;
  resetCall: () => void;
};

export const ErmisCallContext = React.createContext<CallContextValue | undefined>(undefined);
