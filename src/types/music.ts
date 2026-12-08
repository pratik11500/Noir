export interface Track {
  id: string;
  title: string;
  artist: string;
  durationText: string;
  durationSeconds: number;
  viewsText: string;
  publishedText: string;
  thumbnail: string;
}

export type DownloadFormat = 'mp3-320' | 'mp3-192' | 'm4a' | 'webm' | 'mp4';

export interface StreamFormatInfo {
  itag: number;
  kind: 'audio' | 'video';
  container: string;
  codec: string;
  bitrateKbps: number;
  qualityLabel: string;
  sizeBytes: number | null;
  client: string;
}

export interface DownloadAttempt {
  service:
    | 'YouTube'
    | 'YouTube (yt-dlp)'
    | 'JioSaavn'
    | 'SoundCloud'
    | 'Audius'
    | 'Dailymotion'
    | 'Internet Archive'
    | 'Live Capture';
  status: 'success' | 'failed';
  detail: string;
}

export interface DownloadJob {
  jobId: string;
  track: Track;
  format: DownloadFormat;
  formatLabel: string;
  status: 'preparing' | 'downloading' | 'completed' | 'error';
  receivedBytes: number;
  totalBytes: number | null;
  engine?: string;
  sourceService?: string;
  attempts?: DownloadAttempt[];
  error?: string;
  createdAt: number;
  completedAt?: number;
}

export type AccentTheme = 'orange' | 'lime' | 'cobalt';

export type ActiveTab = 'discover' | 'queue' | 'saved' | 'downloads' | 'docs' | 'demo' | 'admin';
