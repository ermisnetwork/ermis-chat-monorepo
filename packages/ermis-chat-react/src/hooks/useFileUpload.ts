import { useState, useCallback, useRef } from 'react';
import {
  DEFAULT_MAX_ATTACHMENTS_PER_MESSAGE,
  isHeicFile,
  resolveMaxAttachmentsPerMessage,
} from '@ermis-network/ermis-chat-sdk';
import type { Channel } from '@ermis-network/ermis-chat-sdk';
import type { FilePreviewItem } from '../types';

let _fileIdCounter = 0;
function nextFileId(): string {
  return `file-${Date.now()}-${++_fileIdCounter}`;
}

export type AttachmentLimitExceededInfo = {
  attemptedTotal: number;
  currentCount: number;
  incomingCount: number;
  limit: number;
};

export type AttachmentSelectionDecision = {
  accepted: boolean;
  attemptedTotal: number;
  currentCount: number;
  incomingCount: number;
  limit: number;
  remaining: number;
};

/**
 * Pure draft-capacity check shared across file picker, drag-drop, paste, and unit tests.
 * Rejects any batch that would push total draft attachments over the effective cap without truncating.
 */
export function evaluateAttachmentSelection(
  currentCount: number,
  incomingCount: number,
  maxAttachments: number = DEFAULT_MAX_ATTACHMENTS_PER_MESSAGE,
): AttachmentSelectionDecision {
  const limit = resolveMaxAttachmentsPerMessage(maxAttachments);
  const safeCurrent = Math.max(0, currentCount);
  const safeIncoming = Math.max(0, incomingCount);
  const attemptedTotal = safeCurrent + safeIncoming;
  return {
    accepted: attemptedTotal <= limit,
    attemptedTotal,
    currentCount: safeCurrent,
    incomingCount: safeIncoming,
    limit,
    remaining: Math.max(0, limit - safeCurrent),
  };
}

export type UseFileUploadOptions = {
  activeChannel: Channel | null;
  editableRef: React.RefObject<HTMLDivElement | null>;
  setHasContent: (value: boolean) => void;
  /** Override maximum total attachments per message (defaults to channel/client limit, 50). */
  maxAttachments?: number;
  /** Called when selecting, dropping, or pasting files would exceed the effective limit. */
  onLimitExceeded?: (info: AttachmentLimitExceededInfo) => void;
};

export function useFileUpload({
  activeChannel,
  editableRef,
  setHasContent,
  maxAttachments,
  onLimitExceeded,
}: UseFileUploadOptions) {
  const fileInputRef = useRef<HTMLInputElement>(null);
  const [files, setFilesState] = useState<FilePreviewItem[]>([]);
  const filesRef = useRef<FilePreviewItem[]>(files);
  filesRef.current = files;
  const [attachmentLimitError, setAttachmentLimitError] = useState<AttachmentLimitExceededInfo | null>(null);

  const effectiveMaxAttachments = resolveMaxAttachmentsPerMessage(
    maxAttachments ??
      (activeChannel as any)?.getMaxAttachmentsPerMessage?.() ??
      (activeChannel as any)?.getClient?.()?.options?.maxAttachmentsPerMessage,
  );

  const setFiles: React.Dispatch<React.SetStateAction<FilePreviewItem[]>> = useCallback((value) => {
    setFilesState((prev) => {
      const next = typeof value === 'function' ? (value as (prev: FilePreviewItem[]) => FilePreviewItem[])(prev) : value;
      filesRef.current = next;
      return next;
    });
  }, []);

  const clearAttachmentLimitError = useCallback(() => {
    setAttachmentLimitError(null);
  }, []);

  const handleFilesSelected = useCallback(
    (selectedFiles: FileList | File[] | null): boolean => {
      if (!selectedFiles || selectedFiles.length === 0) return false;

      const incoming = Array.from(selectedFiles);
      const decision = evaluateAttachmentSelection(filesRef.current.length, incoming.length, effectiveMaxAttachments);
      if (!decision.accepted) {
        const info: AttachmentLimitExceededInfo = {
          attemptedTotal: decision.attemptedTotal,
          currentCount: decision.currentCount,
          incomingCount: decision.incomingCount,
          limit: decision.limit,
        };
        setAttachmentLimitError(info);
        onLimitExceeded?.(info);
        if (fileInputRef.current) {
          fileInputRef.current.value = '';
        }
        return false;
      }

      const newItems: FilePreviewItem[] = incoming.map((file) => {
        const isPreviewable =
          (file.type.startsWith('image/') && !isHeicFile(file)) || file.type.startsWith('video/');
        return {
          id: nextFileId(),
          file,
          previewUrl: isPreviewable ? URL.createObjectURL(file) : undefined,
          // Upload starts only after Send so the message can enter the list immediately.
          status: 'pending' as const,
        };
      });

      setAttachmentLimitError(null);
      setFiles((prev) => [...prev, ...newItems]);
      setHasContent(true);

      if (fileInputRef.current) {
        fileInputRef.current.value = '';
      }

      // Auto-focus the input so user can press Enter to send immediately
      editableRef.current?.focus();
      return true;
    },
    [effectiveMaxAttachments, onLimitExceeded, setFiles, setHasContent, editableRef],
  );

  const handleRemoveFile = useCallback(
    (id: string) => {
      setAttachmentLimitError(null);
      setFiles((prev) => {
        const item = prev.find((f) => f.id === id);
        if (item?.previewUrl) URL.revokeObjectURL(item.previewUrl);
        const remaining = prev.filter((f) => f.id !== id);
        const el = editableRef.current;
        const textContent = el?.textContent?.trim() ?? '';
        if (remaining.length === 0 && textContent.length === 0) {
          setHasContent(false);
        }
        return remaining;
      });
    },
    [editableRef, setFiles, setHasContent],
  );

  const handleAttachClick = useCallback(() => {
    fileInputRef.current?.click();
  }, []);

  // Cleanup blob URLs
  const cleanupFiles = useCallback(() => {
    filesRef.current.forEach((f) => {
      if (f.previewUrl) URL.revokeObjectURL(f.previewUrl);
    });
  }, []);

  return {
    files,
    setFiles,
    fileInputRef,
    handleFilesSelected,
    handleRemoveFile,
    handleAttachClick,
    cleanupFiles,
    maxAttachments: effectiveMaxAttachments,
    attachmentLimitError,
    clearAttachmentLimitError,
  };
}
