// 在背景執行緒進行分析，避免畫面卡住。
import { analyzeSong } from './analyze.js';

self.onmessage = (e) => {
  const { samples, sampleRate, options } = e.data;
  try {
    const result = analyzeSong(samples, sampleRate, options, (progress, stage) => {
      self.postMessage({ type: 'progress', progress, stage });
    });
    self.postMessage({ type: 'done', result });
  } catch (err) {
    self.postMessage({ type: 'error', message: String(err && err.stack ? err.stack : err) });
  }
};
