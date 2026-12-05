import { replaceCodecNumber } from './utils';
import { FRAME_TYPE, IMediaReceiverEvents, INodeCall, VideoConfig } from './types';
import { HEVCDecoderConfigurationRecord } from './hevc_decoder_config';

import { sdkLog } from './logger';
const MAX_AUDIO_LATENCY = 0.5; // 500ms
const MIN_BUFFER_AHEAD = 0.05; // 50ms

export class MediaStreamReceiver {
  private videoDecoder: VideoDecoder | null = null;
  private audioDecoder: AudioDecoder | null = null;

  // WritableStreamDefaultWriter<VideoFrame> là type chuẩn của WebCodecs
  private videoWriter: WritableStreamDefaultWriter<VideoFrame> | null = null;

  private audioContext: AudioContext | null = null;
  private mediaDestination: MediaStreamAudioDestinationNode | null = null;
  private scheduledAudioNodes: AudioBufferSourceNode[] = [];

  private isWaitingForKeyFrame: boolean = true;
  private nextStartTime: number = 0;
  private lastVideoConfig: VideoConfig | null = null;
  private lastVideoConfigStr: string = '';
  private lastAudioConfigStr: string = '';

  private nodeCall: INodeCall;
  private events: IMediaReceiverEvents;

  private generatedStream: MediaStream | null = null;

  constructor(nodeCall: INodeCall, events: IMediaReceiverEvents = {}) {
    this.nodeCall = nodeCall;
    this.events = events;
  }

  public async acceptConnection(): Promise<void> {
    try {
      await this.nodeCall.acceptConnection();
    } catch (error) {
      sdkLog('error', '❌ Error starting MediaStreamReceiver:', error);
      throw error;
    }
  }

  public getRemoteStream = (): MediaStream | null => {
    return this.generatedStream;
  };

  /**
   * Dừng toàn bộ quá trình và giải phóng tài nguyên
   */
  public stop = (): void => {
    this.resetDecoders();
  };

  // ================= PRIVATE METHODS =================

  private initAudioContext = async (): Promise<void> => {
    if (!this.audioContext || this.audioContext.state === 'closed') {
      const AudioContextClass = window.AudioContext || (window as any).webkitAudioContext;
      this.audioContext = new AudioContextClass({
        sampleRate: 48000,
        latencyHint: 'interactive',
      });

      this.mediaDestination = this.audioContext.createMediaStreamDestination();

      if (this.audioContext.state === 'suspended') {
        await this.audioContext.resume();
      }
      this.nextStartTime = this.audioContext.currentTime + MIN_BUFFER_AHEAD;
    }
  };

  public initDecoders = (callType: string): void => {
    // 1. Audio Decoder Setup
    if (this.audioDecoder) this.audioDecoder.close();

    // 2. Setup Audio Context & Streams
    this.initAudioContext();

    // Đảm bảo mediaDestination đã được tạo trong initAudioContext
    if (this.mediaDestination) {
      const audioTrack = this.mediaDestination.stream.getAudioTracks()[0];

      // Khởi tạo stream với 1 track audio
      this.generatedStream = new MediaStream([audioTrack]);
    }

    this.isWaitingForKeyFrame = true;

    // 3. Init AudioDecoder
    this.audioDecoder = new AudioDecoder({
      output: (audioData) => this.playDecodedAudio(audioData),
      error: (err) => sdkLog('error', 'AudioDecoder error:', err),
    });

    if (callType === 'video') {
      // 4. Setup VideoDecoder
      this.setupVideoDecoder();
    }

    this.receiveLoop();
  };

  public setupVideoDecoder = (): void => {
    if (!this.videoWriter) return;

    if (this.videoDecoder) {
      try {
        if (this.videoDecoder.state !== 'closed') this.videoDecoder.close();
      } catch (e) {
        /* ignore */
      }
    }

    const videoDecoder = new VideoDecoder({
      output: async (frame) => {
        try {
          if (!this.videoWriter) {
            frame.close();
            return;
          }

          // Backpressure check: Nếu writer đang bận, drop frame để tránh overflow
          if (this.videoWriter.desiredSize! <= 0) {
            frame.close();
            return;
          }

          await this.videoWriter.write(frame);
        } catch (err) {
          frame.close();
          // sdkLog('error', 'Frame write error:', err);
        } finally {
          frame.close();
        }
      },
      error: (err) => {
        sdkLog('error', '❌ VideoDecoder CRASHED:', err);
        this.isWaitingForKeyFrame = true;

        if (this.videoWriter) {
          // Tránh hồi sinh ngay lập tức gây vòng lặp vô hạn (Infinite Loop) nếu stream bị hỏng nặng
          sdkLog('info', '♻️ Scheduled VideoDecoder respawn in 1000ms...');
          setTimeout(() => {
            if (!this.videoWriter) return;
            this.setupVideoDecoder();
            if (this.lastVideoConfig && this.videoDecoder) {
              try {
                this.videoDecoder.configure(this.lastVideoConfig);
              } catch (configErr) {}
            }
          }, 1000);
        }
      },
    });

    this.videoDecoder = videoDecoder;
  };

  private playDecodedAudio = (audioData: AudioData): void => {
    try {
      if (!this.audioContext || !this.mediaDestination) {
        audioData.close();
        return;
      }

      const { numberOfChannels, numberOfFrames, sampleRate } = audioData;
      const duration = numberOfFrames / sampleRate;
      const currentTime = this.audioContext.currentTime;

      // --- XỬ LÝ LATENCY & SYNC ---
      if (this.nextStartTime < currentTime) {
        this.nextStartTime = currentTime + MIN_BUFFER_AHEAD;
      } else if (this.nextStartTime > currentTime + MAX_AUDIO_LATENCY) {
        // Nếu buffer quá lớn (latency cao), reset về thời điểm hiện tại cộng khoảng đệm
        this.nextStartTime = currentTime + MIN_BUFFER_AHEAD;

        // Dọn dẹp các audio node cũ đang được lên lịch để tránh phát đè (overlap) gây nổ/méo tiếng
        this.scheduledAudioNodes.forEach((node) => {
          try {
            node.stop();
          } catch (e) {
            /* ignore */
          }
        });
        this.scheduledAudioNodes = [];
      }

      const audioBuffer = this.audioContext.createBuffer(numberOfChannels, numberOfFrames, sampleRate);

      // Lấy data đúng cho từng channel đối với âm thanh stereo/đa kênh
      for (let ch = 0; ch < numberOfChannels; ch++) {
        const channelData = new Float32Array(numberOfFrames);
        audioData.copyTo(channelData, { planeIndex: ch, format: 'f32-planar' });
        audioBuffer.copyToChannel(channelData, ch);
      }

      const source = this.audioContext.createBufferSource();
      source.buffer = audioBuffer;
      source.connect(this.mediaDestination);

      this.scheduledAudioNodes.push(source);

      // Quick Fix: Cap the buffer size to prevent memory/CPU accumulation on jittery networks (e.g. 3G)
      // If we have too many scheduled nodes, it means the network is jittery or the clock is drifting.
      // Dropping oldest nodes prevents a total UI freeze after ~1 minute of instability.
      if (this.scheduledAudioNodes.length > 100) {
        const oldestNode = this.scheduledAudioNodes.shift();
        try {
          oldestNode?.stop();
          oldestNode?.disconnect();
        } catch (e) {
          /* ignore */
        }
      }

      source.onended = () => {
        this.scheduledAudioNodes = this.scheduledAudioNodes.filter((n) => n !== source);
      };

      source.start(this.nextStartTime);
      this.nextStartTime += duration;

      audioData.close();
    } catch (err) {
      sdkLog('error', 'Error in playDecodedAudio:', err);
      audioData?.close();
    }
  };

  private newCodecFromDescription = (buffer: ArrayBuffer, receivedCodec: string): string => {
    // Chỉ check nếu codec là HEVC (hvc1 hoặc hev1)
    if (!receivedCodec.toLowerCase().includes('hvc') && !receivedCodec.toLowerCase().includes('hev')) return '';

    try {
      const record = HEVCDecoderConfigurationRecord.demux(buffer);
      return record.toCodecString();
    } catch (error) {
      return '';
    }
  };

  // Vòng lặp chính xử lý dữ liệu
  public receiveLoop = async (): Promise<void> => {
    const textDecoder = new TextDecoder();
    let lastYieldTime = Date.now();

    while (true) {
      // Force a macro-task yield every 16ms (roughly every frame) to prevent Main Thread starvation.
      // This is crucial because if nodeCall.asyncRecv() returns data from a local buffer,
      // the 'await' might resolve as a micro-task, which blocks UI painting/interaction.
      if (Date.now() - lastYieldTime > 16) {
        await new Promise((resolve) => setTimeout(resolve, 0));
        lastYieldTime = Date.now();
      }

      try {
        if (!this.nodeCall) break;

        // Gọi hàm nhận dữ liệu async
        const data = await this.nodeCall.asyncRecv();

        const dataView = new DataView(data.buffer, data.byteOffset, data.byteLength);
        const frameType = dataView.getUint8(0);

        // const frameTypeName =
        //   {
        //     [FRAME_TYPE.VIDEO_CONFIG]: 'VIDEO_CONFIG',
        //     [FRAME_TYPE.AUDIO_CONFIG]: 'AUDIO_CONFIG',
        //     [FRAME_TYPE.VIDEO_KEY]: 'VIDEO_KEY',
        //     [FRAME_TYPE.VIDEO_DELTA]: 'VIDEO_DELTA',
        //     [FRAME_TYPE.AUDIO]: 'AUDIO',
        //     [FRAME_TYPE.CONNECTED]: 'CONNECTED',
        //     [FRAME_TYPE.TRANSCEIVER_STATE]: 'TRANSCEIVER_STATE',
        //     [FRAME_TYPE.ORIENTATION]: 'ORIENTATION',
        //     [FRAME_TYPE.REQUEST_CONFIG]: 'REQUEST_CONFIG',
        //     [FRAME_TYPE.REQUEST_KEY_FRAME]: 'REQUEST_KEY_FRAME',
        //     [FRAME_TYPE.END_CALL]: 'END_CALL',
        //   }[frameType] || 'UNKNOWN';

        // sdkLog('info', `----frameType ${frameTypeName}----`, frameType);

        const payloadOffset = (
          [
            FRAME_TYPE.VIDEO_CONFIG,
            FRAME_TYPE.AUDIO_CONFIG,
            FRAME_TYPE.CONNECTED,
            FRAME_TYPE.TRANSCEIVER_STATE,
            FRAME_TYPE.ORIENTATION,
            FRAME_TYPE.REQUEST_CONFIG,
            FRAME_TYPE.REQUEST_KEY_FRAME,
            FRAME_TYPE.END_CALL,
            FRAME_TYPE.HEALTH_CALL,
          ] as number[]
        ).includes(frameType)
          ? 1
          : 9; // 1 byte type + 8 bytes timestamp

        const payload = new Uint8Array(data.buffer, data.byteOffset + payloadOffset, data.byteLength - payloadOffset);

        if (frameType !== FRAME_TYPE.END_CALL) {
          this.events.onPeerActivity?.();
        }

        switch (frameType) {
          // --- VIDEO CONFIG ---
          case FRAME_TYPE.VIDEO_CONFIG: {
            try {
              const videoConfigStr = textDecoder.decode(payload);

              // Deduplicate: Don't re-configure if config hasn't changed (saves CPU on unstable networks)
              if (this.lastVideoConfigStr === videoConfigStr && this.videoDecoder?.state === 'configured') {
                break;
              }
              this.lastVideoConfigStr = videoConfigStr;
              const videoConfig = JSON.parse(videoConfigStr);

              sdkLog('info', 'videoConfig', videoConfig);

              // Setup Video Track Writer & Combine Streams
              if (!this.videoWriter) {
                // @ts-ignore: MediaStreamTrackGenerator types
                const videoTrackGenerator = new MediaStreamTrackGenerator({ kind: 'video' });
                this.videoWriter = videoTrackGenerator.writable.getWriter();

                // MERGE: Add Video Track vào Stream Audio đã có sẵn
                if (this.generatedStream) {
                  this.generatedStream.addTrack(videoTrackGenerator);
                }
              }

              if (!this.videoDecoder) {
                this.setupVideoDecoder();
              }

              this.isWaitingForKeyFrame = true;

              let descriptionBuffer: ArrayBuffer | undefined = undefined;
              if (videoConfig.description) {
                try {
                  const binaryString = atob(videoConfig.description);
                  const desc = new Uint8Array(binaryString.length);
                  for (let i = 0; i < binaryString.length; i++) {
                    desc[i] = binaryString.charCodeAt(i);
                  }
                  descriptionBuffer = desc.buffer;
                } catch (e) {}
              }

              // const newCodec = replaceCodecNumber(videoConfig.codec);

              let newCodec: string = '';
              if (descriptionBuffer) {
                newCodec =
                  this.newCodecFromDescription(descriptionBuffer, videoConfig.codec) ||
                  replaceCodecNumber(videoConfig.codec);
              }

              const decoderConfig: VideoConfig = {
                codec: newCodec,
                frameRate: videoConfig.frameRate,
                codedWidth: videoConfig.codedWidth,
                codedHeight: videoConfig.codedHeight,
                ...(videoConfig.orientation && { rotation: videoConfig.orientation }),
                ...(descriptionBuffer && { description: descriptionBuffer }),
              };

              this.lastVideoConfig = decoderConfig;

              if (this.videoDecoder && this.videoDecoder.state !== 'closed') {
                const support = await VideoDecoder.isConfigSupported(decoderConfig);
                if (support.supported) {
                  this.videoDecoder.configure(decoderConfig);
                  this.isWaitingForKeyFrame = true;
                } else {
                  sdkLog('error', '❌ Browser does not support this video config:', decoderConfig);
                }
              }
            } catch (error) {
              sdkLog('error', '❌ Error processing VIDEO_CONFIG:', error);
            }
            break;
          }

          // --- AUDIO CONFIG ---
          case FRAME_TYPE.AUDIO_CONFIG: {
            try {
              const audioConfigStr = textDecoder.decode(payload);

              // Deduplicate audio config
              if (this.lastAudioConfigStr === audioConfigStr && this.audioDecoder?.state === 'configured') {
                break;
              }
              this.lastAudioConfigStr = audioConfigStr;
              const audioConfig = JSON.parse(audioConfigStr);

              sdkLog('info', 'audioConfig', audioConfig);

              if (this.audioDecoder?.state !== 'closed') {
                this.audioDecoder?.configure({
                  codec: audioConfig.codec,
                  sampleRate: audioConfig.sampleRate,
                  numberOfChannels: audioConfig.numberOfChannels,
                });
              }
            } catch (e) {
              sdkLog('error', '❌ Error processing AUDIO_CONFIG:', e);
            }
            break;
          }

          // --- VIDEO DATA ---
          case FRAME_TYPE.VIDEO_KEY:
          case FRAME_TYPE.VIDEO_DELTA: {
            if (!this.videoDecoder || this.videoDecoder.state !== 'configured') break;
            const isKeyFrame = frameType === FRAME_TYPE.VIDEO_KEY;

            if (this.isWaitingForKeyFrame) {
              if (!isKeyFrame) break;
              // sdkLog('info', 'Resumed decoding at KeyFrame');
              this.isWaitingForKeyFrame = false;
            }

            // Stricter Backpressure: Nếu queue > 5, drop ngay lập tức các frame không quan trọng
            if (!isKeyFrame && this.videoDecoder.decodeQueueSize > 5) {
              this.isWaitingForKeyFrame = true;
              break;
            }

            // const timestamp = dataView.getUint32(1, false);
            const timestampBigInt = dataView.getBigUint64(1, false);
            const timestamp = Number(timestampBigInt);

            try {
              this.videoDecoder.decode(
                new EncodedVideoChunk({
                  type: isKeyFrame ? 'key' : 'delta',
                  timestamp: timestamp,
                  data: payload,
                }),
              );
            } catch (decodeErr) {
              sdkLog('error', 'Video decode failed:', decodeErr);
              if ((this.videoDecoder as VideoDecoder).state === 'closed') {
                // this.setupVideoDecoder();
                // if (this.lastVideoConfig) {
                //   this.videoDecoder?.configure(this.lastVideoConfig);
                // }
                this.isWaitingForKeyFrame = true;
              }
            }
            break;
          }

          // --- AUDIO DATA ---
          case FRAME_TYPE.AUDIO: {
            if (this.audioDecoder?.state === 'configured') {
              // const timestamp = dataView.getUint32(1, false);
              const timestampBigInt = dataView.getBigUint64(1, false);
              const timestamp = Number(timestampBigInt);
              this.audioDecoder.decode(
                new EncodedAudioChunk({
                  type: 'key',
                  timestamp: timestamp,
                  data: payload,
                }),
              );
            }
            break;
          }

          case FRAME_TYPE.CONNECTED:
            if (this.events.onConnected) {
              this.events.onConnected();
            }
            break;

          case FRAME_TYPE.TRANSCEIVER_STATE:
            const transceiverState = JSON.parse(textDecoder.decode(payload));
            if (this.events.onTransceiverState) {
              this.events.onTransceiverState(transceiverState);
            }
            break;

          case FRAME_TYPE.ORIENTATION: {
            const orientation = dataView.getInt32(1, false);
            if (this.videoDecoder && this.lastVideoConfig && this.lastVideoConfig.rotation !== orientation) {
              this.lastVideoConfig.rotation = orientation;
              try {
                // 1. Configure lại với rotation mới
                this.videoDecoder.configure(this.lastVideoConfig);

                // 2. QUAN TRỌNG: Phải chờ KeyFrame mới để tránh lỗi decode Delta frame sau khi reset
                this.isWaitingForKeyFrame = true;

                sdkLog('info', '🔄 Reconfigured rotation to', orientation, '- Waiting for next KeyFrame');
              } catch (configErr) {
                sdkLog('error', 'Error reconfiguring VideoDecoder with new orientation:', configErr);
              }
            }
            break;
          }

          case FRAME_TYPE.REQUEST_CONFIG:
            sdkLog('info', '📥 Received REQUEST_CONFIG');
            if (this.events.onRequestConfig) {
              this.events.onRequestConfig();
            }
            break;

          case FRAME_TYPE.REQUEST_KEY_FRAME:
            sdkLog('info', '📥 Received REQUEST_KEY_FRAME');
            if (this.events.onRequestKeyFrame) {
              this.events.onRequestKeyFrame();
            }
            break;

          case FRAME_TYPE.END_CALL:
            sdkLog('info', '📥 Received END_CALL');
            if (this.events.onEndCall) {
              this.events.onEndCall();
            }
            break;

          case FRAME_TYPE.HEALTH_CALL:
            // Keep-alive ping from peer — silently acknowledge
            break;

          default:
            // Mute unknown frame logs to save CPU and RAM
            break;
        }
      } catch (error) {
        // sdkLog('error', 'Stream loop error', error);
        await new Promise((r) => setTimeout(r, 200));
      }
    }
  };

  private resetDecoders = (): void => {
    if (this.videoWriter) {
      try {
        this.videoWriter.abort('Stream stopped').catch(() => {});
        this.videoWriter.releaseLock();
      } catch (e) {
        sdkLog('warn', 'Error closing video writer:', e);
      }
      this.videoWriter = null;
    }

    if (this.videoDecoder) {
      try {
        if (this.videoDecoder.state !== 'closed') {
          this.videoDecoder.reset();
          this.videoDecoder.close();
        }
      } catch (e) {}
      this.videoDecoder = null;
    }

    if (this.audioDecoder) {
      try {
        if (this.audioDecoder.state !== 'closed') {
          this.audioDecoder.reset();
          this.audioDecoder.close();
        }
      } catch (e) {}
      this.audioDecoder = null;
    }

    // Đóng AudioContext
    if (this.audioContext) {
      try {
        this.audioContext.close();
      } catch (e) {
        sdkLog('warn', 'Error closing audio context:', e);
      }
      this.audioContext = null;
    }

    this.scheduledAudioNodes.forEach((node) => {
      try {
        node.stop();
      } catch (e) {}
    });
    this.scheduledAudioNodes = [];

    // Reset các biến
    this.isWaitingForKeyFrame = true;
    this.mediaDestination = null;
    this.nextStartTime = 0;
    this.lastVideoConfig = null;

    if (this.generatedStream) {
      this.generatedStream.getTracks().forEach((track) => track.stop());
      this.generatedStream = null;
    }
  };
}
