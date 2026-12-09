import React, { useCallback, useEffect, useRef, useState } from 'react';
import { formatFileSize, formatRelativeDate, getDisplayName } from '../../utils';
import { getFileIcon, isAudioAttachmentItem } from './utils';
import type { AttachmentItem } from '../../types';
import { useChatCore } from '../../hooks/useChatCore';
import { useE2eeAttachmentRenderer } from '../../hooks/useE2eeAttachmentRenderer';

let activeChannelInfoAudioElement: HTMLAudioElement | null = null;

function claimChannelInfoAudioPlayback(audio: HTMLAudioElement): void {
  if (activeChannelInfoAudioElement && activeChannelInfoAudioElement !== audio) {
    try {
      activeChannelInfoAudioElement.pause();
    } catch {
      // Ignore pause errors on detached audio elements.
    }
  }
  activeChannelInfoAudioElement = audio;
}

function releaseChannelInfoAudioPlayback(audio: HTMLAudioElement | null): void {
  if (audio && activeChannelInfoAudioElement === audio) {
    activeChannelInfoAudioElement = null;
  }
}

function formatAudioSeconds(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds < 0) return '0:00';
  const mins = Math.floor(seconds / 60);
  const secs = Math.floor(seconds % 60);
  return `${mins}:${secs.toString().padStart(2, '0')}`;
}

const PlayAudioIcon = () => (
  <svg width="16" height="16" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
    <path d="M8 5v14l11-7z" />
  </svg>
);

const PauseAudioIcon = () => (
  <svg width="16" height="16" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
    <path d="M6 19h4V5H6v14zm8-14v14h4V5h-4z" />
  </svg>
);

const DownloadFileIcon = () => (
  <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
    <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" />
    <polyline points="7 10 12 15 17 10" />
    <line x1="12" y1="15" x2="12" y2="3" />
  </svg>
);

function useInlineAudioPlayback(resolveSrc: () => Promise<string | undefined>, initialSrc?: string) {
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const pendingAutoPlayRef = useRef(false);
  const [audioSrc, setAudioSrc] = useState<string | undefined>(initialSrc);
  const [isPlaying, setIsPlaying] = useState(false);
  const [progress, setProgress] = useState(0);
  const [currentTime, setCurrentTime] = useState(0);
  const [duration, setDuration] = useState(0);
  const [playbackError, setPlaybackError] = useState<string | undefined>();

  useEffect(() => {
    if (initialSrc && initialSrc !== audioSrc) {
      setAudioSrc(initialSrc);
    }
  }, [initialSrc, audioSrc]);

  useEffect(() => {
    const audio = audioRef.current;
    if (!audio || !audioSrc) return;

    const handleTimeUpdate = () => {
      setCurrentTime(audio.currentTime || 0);
      if (audio.duration && Number.isFinite(audio.duration) && audio.duration > 0) {
        setDuration(audio.duration);
        setProgress(Math.min(100, (audio.currentTime / audio.duration) * 100));
      }
    };
    const handleLoadedMetadata = () => {
      if (audio.duration && Number.isFinite(audio.duration)) {
        setDuration(audio.duration);
      }
    };
    const handlePlay = () => {
      claimChannelInfoAudioPlayback(audio);
      setIsPlaying(true);
      setPlaybackError(undefined);
    };
    const handlePause = () => {
      setIsPlaying(false);
      releaseChannelInfoAudioPlayback(audio);
    };
    const handleEnded = () => {
      setIsPlaying(false);
      setProgress(0);
      setCurrentTime(0);
      releaseChannelInfoAudioPlayback(audio);
    };
    const handleError = () => {
      setIsPlaying(false);
      setPlaybackError('Audio unavailable');
      releaseChannelInfoAudioPlayback(audio);
    };

    audio.addEventListener('timeupdate', handleTimeUpdate);
    audio.addEventListener('loadedmetadata', handleLoadedMetadata);
    audio.addEventListener('play', handlePlay);
    audio.addEventListener('pause', handlePause);
    audio.addEventListener('ended', handleEnded);
    audio.addEventListener('error', handleError);

    if (pendingAutoPlayRef.current) {
      pendingAutoPlayRef.current = false;
      claimChannelInfoAudioPlayback(audio);
      audio.play().catch(() => {
        setIsPlaying(false);
        setPlaybackError('Playback failed');
      });
    }

    return () => {
      audio.removeEventListener('timeupdate', handleTimeUpdate);
      audio.removeEventListener('loadedmetadata', handleLoadedMetadata);
      audio.removeEventListener('play', handlePlay);
      audio.removeEventListener('pause', handlePause);
      audio.removeEventListener('ended', handleEnded);
      audio.removeEventListener('error', handleError);
      releaseChannelInfoAudioPlayback(audio);
    };
  }, [audioSrc]);

  const togglePlay = useCallback(
    async (e?: React.MouseEvent) => {
      e?.stopPropagation();
      setPlaybackError(undefined);
      const audio = audioRef.current;
      if (audioSrc && audio) {
        if (isPlaying) {
          audio.pause();
        } else {
          claimChannelInfoAudioPlayback(audio);
          try {
            await audio.play();
          } catch {
            setIsPlaying(false);
            setPlaybackError('Playback failed');
          }
        }
        return;
      }
      pendingAutoPlayRef.current = true;
      const resolved = await resolveSrc();
      if (!resolved) {
        pendingAutoPlayRef.current = false;
        setPlaybackError('Audio unavailable');
        return;
      }
      setAudioSrc(resolved);
    },
    [audioSrc, isPlaying, resolveSrc],
  );

  return {
    audioRef,
    audioSrc,
    isPlaying,
    progress,
    currentTime,
    duration,
    playbackError,
    togglePlay,
  };
}

const E2eeFileListItem: React.FC<{
  item: AttachmentItem;
}> = ({ item }) => {
  const { activeChannel } = useChatCore();
  const manifest = item.e2ee_manifest;
  const original = useE2eeAttachmentRenderer(activeChannel, manifest, 'original');
  const displayName = getDisplayName(item.file_name);
  const ext = item.file_name.split('.').pop()?.toUpperCase() || 'FILE';
  const progressPercent = original.progress?.percentage;
  const isAudio = isAudioAttachmentItem(item);

  const resolveAudioSrc = useCallback(async () => {
    if (!manifest) return undefined;
    if (original.url) return original.url;
    return original.load();
  }, [manifest, original]);

  const audioPlayback = useInlineAudioPlayback(resolveAudioSrc, original.url);

  const handleDownload = useCallback(
    (e?: React.MouseEvent) => {
      e?.stopPropagation();
      if (!manifest || original.loading) return;
      void original.download(item.file_name);
    },
    [item.file_name, manifest, original],
  );

  const handleRowClick = useCallback(
    (e: React.MouseEvent) => {
      if (isAudio) {
        if (!manifest || original.loading) return;
        void audioPlayback.togglePlay(e);
      } else {
        handleDownload(e);
      }
    },
    [audioPlayback, handleDownload, isAudio, manifest, original.loading],
  );

  const statusText = original.loading
    ? progressPercent !== undefined
      ? `${progressPercent}%`
      : '...'
    : audioPlayback.playbackError || original.error
    ? audioPlayback.playbackError || 'Unavailable'
    : isAudio && (audioPlayback.isPlaying || audioPlayback.duration > 0)
    ? `${formatAudioSeconds(audioPlayback.currentTime)} / ${formatAudioSeconds(audioPlayback.duration)}`
    : formatRelativeDate(item.created_at);

  return (
    <div
      className={`ermis-channel-info__file-item${isAudio ? ' ermis-channel-info__file-item--audio' : ''}`}
      onClick={handleRowClick}
    >
      {isAudio ? (
        <button
          type="button"
          className={`ermis-channel-info__file-icon ermis-channel-info__file-icon--audio${audioPlayback.isPlaying ? ' ermis-channel-info__file-icon--playing' : ''}`}
          onClick={(e) => {
            if (!manifest || original.loading) return;
            void audioPlayback.togglePlay(e);
          }}
          disabled={!manifest || original.loading}
          aria-label={audioPlayback.isPlaying ? 'Pause audio' : 'Play audio'}
        >
          {original.loading ? (
            <span className="ermis-channel-info__media-spinner" />
          ) : audioPlayback.isPlaying ? (
            <PauseAudioIcon />
          ) : (
            <PlayAudioIcon />
          )}
        </button>
      ) : (
        <div className="ermis-channel-info__file-icon">
          {getFileIcon(item.content_type, item.file_name)}
          <span className="ermis-channel-info__file-ext">{ext}</span>
        </div>
      )}
      <div className="ermis-channel-info__file-info">
        <span className="ermis-channel-info__file-name" title={item.file_name}>
          {displayName}
        </span>
        <div className="ermis-channel-info__file-meta">
          <span>{formatFileSize(item.content_length)}</span>
          <span className="ermis-channel-info__file-meta-dot">·</span>
          <span className={audioPlayback.playbackError || original.error ? 'ermis-channel-info__audio-error' : undefined}>
            {statusText}
          </span>
        </div>
        {isAudio && (audioPlayback.isPlaying || audioPlayback.progress > 0) && (
          <div className="ermis-channel-info__audio-progress" aria-hidden="true">
            <div
              className="ermis-channel-info__audio-progress-fill"
              style={{ width: `${audioPlayback.progress}%` }}
            />
          </div>
        )}
      </div>
      {isAudio && audioPlayback.audioSrc && (
        <audio
          ref={audioPlayback.audioRef}
          src={audioPlayback.audioSrc}
          preload="metadata"
          className="ermis-channel-info__audio-hidden"
        />
      )}
      <button
        className="ermis-channel-info__file-download"
        onClick={handleDownload}
        disabled={!manifest || original.loading}
        aria-label="Download"
        type="button"
      >
        {original.loading ? <span className="ermis-channel-info__media-spinner" /> : <DownloadFileIcon />}
      </button>
    </div>
  );
};

const StandardFileListItem: React.FC<{
  item: AttachmentItem;
  onClick: (url: string) => void;
}> = ({ item, onClick }) => {
  const displayName = getDisplayName(item.file_name);
  const ext = item.file_name.split('.').pop()?.toUpperCase() || 'FILE';
  const isAudio = isAudioAttachmentItem(item);

  const resolveStandardSrc = useCallback(async () => item.url || undefined, [item.url]);
  const audioPlayback = useInlineAudioPlayback(resolveStandardSrc, isAudio ? item.url : undefined);

  const handleRowClick = useCallback(
    (e: React.MouseEvent) => {
      if (isAudio && item.url) {
        void audioPlayback.togglePlay(e);
      } else {
        onClick(item.url);
      }
    },
    [audioPlayback, isAudio, item.url, onClick],
  );

  const metaText = audioPlayback.playbackError
    ? audioPlayback.playbackError
    : isAudio && (audioPlayback.isPlaying || audioPlayback.duration > 0)
    ? `${formatAudioSeconds(audioPlayback.currentTime)} / ${formatAudioSeconds(audioPlayback.duration)}`
    : formatRelativeDate(item.created_at);

  return (
    <div
      className={`ermis-channel-info__file-item${isAudio ? ' ermis-channel-info__file-item--audio' : ''}`}
      onClick={handleRowClick}
    >
      {isAudio ? (
        <button
          type="button"
          className={`ermis-channel-info__file-icon ermis-channel-info__file-icon--audio${audioPlayback.isPlaying ? ' ermis-channel-info__file-icon--playing' : ''}`}
          onClick={(e) => {
            if (!item.url) return;
            void audioPlayback.togglePlay(e);
          }}
          disabled={!item.url}
          aria-label={audioPlayback.isPlaying ? 'Pause audio' : 'Play audio'}
        >
          {audioPlayback.isPlaying ? <PauseAudioIcon /> : <PlayAudioIcon />}
        </button>
      ) : (
        <div className="ermis-channel-info__file-icon">
          {getFileIcon(item.content_type, item.file_name)}
          <span className="ermis-channel-info__file-ext">{ext}</span>
        </div>
      )}
      <div className="ermis-channel-info__file-info">
        <span className="ermis-channel-info__file-name" title={item.file_name}>
          {displayName}
        </span>
        <div className="ermis-channel-info__file-meta">
          <span>{formatFileSize(item.content_length)}</span>
          <span className="ermis-channel-info__file-meta-dot">·</span>
          <span className={audioPlayback.playbackError ? 'ermis-channel-info__audio-error' : undefined}>
            {metaText}
          </span>
        </div>
        {isAudio && (audioPlayback.isPlaying || audioPlayback.progress > 0) && (
          <div className="ermis-channel-info__audio-progress" aria-hidden="true">
            <div
              className="ermis-channel-info__audio-progress-fill"
              style={{ width: `${audioPlayback.progress}%` }}
            />
          </div>
        )}
      </div>
      {isAudio && audioPlayback.audioSrc && (
        <audio
          ref={audioPlayback.audioRef}
          src={audioPlayback.audioSrc}
          preload="metadata"
          className="ermis-channel-info__audio-hidden"
        />
      )}
      <button
        className="ermis-channel-info__file-download"
        onClick={(e) => {
          e.stopPropagation();
          onClick(item.url);
        }}
        aria-label="Download"
        type="button"
      >
        <DownloadFileIcon />
      </button>
    </div>
  );
};

export const FileListItem: React.FC<{
  item: AttachmentItem;
  onClick: (url: string) => void;
}> = React.memo(({ item, onClick }) => {
  if (item.e2ee_manifest || item.e2ee_manifest_missing) {
    return <E2eeFileListItem item={item} />;
  }
  return <StandardFileListItem item={item} onClick={onClick} />;
}, (prev, next) => prev.item.id === next.item.id && prev.item.url === next.item.url);
(FileListItem as any).displayName = 'FileListItem';
