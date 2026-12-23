export interface AudioFrame {
  timestamp: number;
  rms: number;
  bass: number;
  mid: number;
  treble: number;
  isBeat: boolean;
  bins: number[];
}
