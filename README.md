# 🎸 SongtoGuitar — 歌曲轉吉他譜

上傳一首歌，或讓它**邊聽邊扒譜**（沒有音檔也可以），自動產生：

- **和弦譜**：逐拍辨識和弦，依 4/4 拍排成小節，播放時同步高亮，點小節即可從該處播放
- **Capo 建議**：自動找出讓和弦最多是開放和弦（最少橫按）的 Capo 位置，並換算成按法
- **和弦指法圖**：列出歌曲用到的每個和弦按法（SVG），標示開放和弦 / 橫按
- **旋律 TAB**（實驗功能）：擷取主旋律音高，換算成最少換把位的指板位置
- **邊聽邊扒譜**：從麥克風或瀏覽器分頁音訊（YouTube、Spotify 網頁版…）即時聆聽，邊播邊顯示目前和弦、指法圖與和弦時間軸；停止後用錄下的聲音產生完整譜，並可下載錄音
- **調性、速度（BPM）、調音偏移** 偵測
- **移調**（±6 半音）、**手動修正和弦**（編輯模式）、**下載文字譜**、**列印 / 存成 PDF**

全部在瀏覽器內運算，**音檔不會上傳到任何伺服器**，不需要安裝任何套件。

## 使用方式

### 線上使用（GitHub Pages）

到 repo 的 **Settings → Pages → Build and deployment → Source** 選擇 **GitHub Actions**。
之後每次推送到 `main`，`.github/workflows/pages.yml` 會先跑測試再自動部署，網址為：

```
https://<你的帳號>.github.io/SongtoGuitar/
```

### 本機使用

因為使用 ES modules 與 Web Worker，需要透過 HTTP 伺服器開啟（直接雙擊 `index.html` 不行）：

```bash
python3 -m http.server 8000
# 開啟 http://localhost:8000
```

### 操作步驟：邊聽邊扒譜（沒有音檔時）

1. 切到「🎧 邊聽邊扒譜」分頁，選擇收音來源：
   - **🎤 麥克風**：用手機、喇叭播放歌曲或現場彈唱，讓裝置收音（戴耳機時收不到）
   - **🖥️ 分頁 / 系統音訊**（電腦版 Chrome、Edge）：選擇正在播歌的分頁並勾選「分享分頁音訊」，音質最好
2. 按「● 開始聆聽」並允許收音權限，畫面會即時顯示現在的和弦、指法圖與和弦進行；可用「即時顯示 Capo」直接看按法跟著彈
3. 按「■ 停止並產生完整譜」，會用錄下的聲音跑完整分析（小節、Capo、TAB 等），也能下載錄音 (.wav)

> 收音需要 https 或 localhost；最長聆聽 15 分鐘。

### 操作步驟：上傳音檔

1. 拖放或選擇音檔（mp3 / wav / m4a / ogg / flac，或含音軌的 mp4）
2. 視需要勾選「辨識七和弦與掛留和弦」、「擷取旋律並產生 TAB」
3. 按「開始轉譜」，一首 3–4 分鐘的歌通常幾秒到十幾秒完成
4. 調整移調 / Capo；開啟「編輯模式」點任一拍可修改和弦
5. 下載文字譜或列印

## 運作原理

| 步驟 | 方法 | 程式 |
| --- | --- | --- |
| 解碼 | Web Audio API 解碼並重新取樣為 22.05 kHz 單聲道 | `js/app.js` |
| 調音校正 | 頻譜峰值拋物線內插 → 與 A440 的加權環狀平均偏移 | `js/dsp.js` `estimateTuning` |
| 特徵 | STFT（4096 點 / hop 512）→ 12 維色度、低音色度、頻譜通量 | `js/dsp.js` `spectralFeatures` |
| 節拍 | 起音強度自相關估速度 + 動態規劃拍點追蹤（Ellis 2007） | `js/analyze.js` `trackBeats` |
| 和弦 | 逐拍色度與和弦樣板做餘弦相似度（加低音根音加權）→ Viterbi 平滑 | `js/analyze.js` `recognizeChords` |
| 小節線 | 依和弦變換最常落在的拍位推定強拍 | `findDownbeatOffset` |
| 調性 | Krumhansl–Schmuckler 調性輪廓相關 | `js/theory.js` `detectKey` |
| Capo | 依和弦時長加權計算各 Capo 位置的按法難度 | `js/guitar.js` `suggestCapo` |
| 旋律 | 高通濾波 → YIN（FFT 加速）→ 切音符 → 對齊十六分音符 | `js/dsp.js` `yinPitchTrack`、`segmentNotes` |
| 即時聆聽 | 低通 → 串流降取樣 → 每 ~0.1 秒算色度並指數平滑 → 新和弦需連續領先才切換（遲滯），同時錄音 | `js/live.js`、`js/capture-worklet.js` |
| 指板位置 | 以「手的把位」為狀態的動態規劃，最少換把 | `js/guitar.js` `mapToFretboard` |

## 限制

自動轉譜無法 100% 正確，請當作起點再用耳朵校正：

- 和弦詞彙為大三、小三（可選 7、m7、maj7、sus4），轉位、增減和弦、九和弦等會被歸到最接近的和弦
- 假設 4/4 拍；3/4、6/8 或變拍號的歌曲小節線可能不準（和弦本身仍可參考）
- 旋律 TAB 在人聲或單一樂器清楚的錄音效果最好，完整混音的歌曲可能漏音或八度錯誤
- 邊聽邊扒譜用麥克風時受環境噪音、喇叭音質影響；即時和弦約有 0.3–0.5 秒延遲，以停止後產生的完整譜為準
- 無明確節拍的音樂（自由速度、純環境音）會以每 0.5 秒為一拍處理

## 開發

```bash
npm test   # Node 22+，以合成音訊驗證 FFT、YIN、調音、拍點、和弦、調性、旋律、指法、Capo、TAB
```

專案結構：

```
index.html          介面
css/style.css       樣式（含深色模式、列印樣式）
js/dsp.js           FFT、頻譜特徵、調音估計、YIN、高通濾波
js/theory.js        和弦型態、命名、移調、調性偵測
js/analyze.js       分析主流程（拍點、和弦、強拍、旋律）
js/guitar.js        和弦按法、難度、Capo、和弦圖、指板對應、文字 TAB
js/live.js          即時聆聽：串流重新取樣、即時和弦追蹤、WAV 編碼
js/capture-worklet.js  AudioWorklet 收音
js/worker.js        背景執行緒分析
js/app.js           介面邏輯
tests/              單元與端對端測試（合成音訊）
```
