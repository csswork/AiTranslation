import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const ctx = vm.createContext({ URL });
vm.runInContext(fs.readFileSync(path.join(root, 'src/lib/stream-subtitles.js'), 'utf8'), ctx);
const S = ctx.AITrStreamSubtitles;

// 1. 站点识别与 YouTube 视频 ID 提取
{
  assert.equal(S.siteOf('https://www.youtube.com/watch?v=dQw4w9WgXcQ'), 'youtube');
  assert.equal(S.siteOf('https://m.youtube.com/shorts/abc12345678'), 'youtube');
  assert.equal(S.siteOf('https://www.bilibili.com/video/BV1xx411c7mD'), 'bilibili');
  assert.equal(S.siteOf('https://www.netflix.com/watch/80100172'), 'netflix');
  assert.equal(S.siteOf('https://www.coursera.org/learn/machine-learning/lecture/abc'), 'coursera');
  assert.equal(S.siteOf('https://www.udemy.com/course/react/learn/lecture/12345'), 'udemy');
  assert.equal(S.siteOf('https://www.ted.com/talks/sir_ken_robinson_do_schools_kill_creativity'), 'ted');
  assert.equal(S.siteOf('https://example.com/lesson'), 'generic');
  assert.equal(S.siteOf('chrome://extensions'), '');
  assert.equal(S.youtubeVideoId('https://www.youtube.com/watch?v=dQw4w9WgXcQ&t=42s'), 'dQw4w9WgXcQ');
  assert.equal(S.youtubeVideoId('https://www.youtube.com/shorts/abc12345678'), 'abc12345678');
  assert.equal(S.youtubeVideoId('https://www.youtube.com/embed/xyz98765432'), 'xyz98765432');
  assert.equal(S.youtubeVideoId('https://www.youtube.com/'), '');
  console.log('✓ 站点识别与 YouTube 视频 ID 提取');
}

// 2. YouTube json3 人工字幕与 ASR 自动碎词合并
{
  const manual = {
    events: [
      { tStartMs: 1000, dDurationMs: 2500, segs: [{ utf8: 'Hello everyone, ' }, { utf8: 'welcome back.' }] },
      { tStartMs: 3600, dDurationMs: 2000, segs: [{ utf8: '\n' }] },
      { tStartMs: 4000, dDurationMs: 2800, segs: [{ utf8: 'Today we build &amp; test subtitles.' }] },
    ],
  };
  const parsed = S.parseYouTubeJson3(manual, { lang: 'en', isAsr: false });
  assert.equal(parsed.length, 2);
  assert.equal(parsed[0].text, 'Hello everyone, welcome back.');
  assert.equal(parsed[0].start, 1000);
  assert.equal(parsed[0].end, 3500);
  assert.equal(parsed[1].text, 'Today we build & test subtitles.');

  // ASR 滚动碎词：按停顿与句末标点合并成完整句
  const asr = {
    events: [
      { tStartMs: 0, dDurationMs: 600, segs: [{ utf8: 'large language' }] },
      { tStartMs: 650, dDurationMs: 700, segs: [{ utf8: 'models can' }] },
      { tStartMs: 1400, dDurationMs: 600, segs: [{ utf8: 'translate fast.' }] },
      // 超过 800ms 停顿，另起一句
      { tStartMs: 3200, dDurationMs: 700, segs: [{ utf8: 'next topic' }] },
      { tStartMs: 3950, dDurationMs: 800, segs: [{ utf8: 'starts here' }] },
    ],
  };
  const merged = S.parseYouTubeJson3(asr, { lang: 'en', isAsr: true });
  assert.equal(merged.length, 2);
  assert.equal(merged[0].text, 'large language models can translate fast.');
  assert.equal(merged[0].start, 0);
  assert.equal(merged[0].end, 2000);
  assert.equal(merged[1].text, 'next topic starts here');
  assert.equal(merged[1].start, 3200);
  console.log('✓ YouTube json3 解析与 ASR 碎词合并');
}

// 3. YouTube XML（timedtext & srv3）解析
{
  const xml = `<?xml version="1.0" encoding="utf-8"?>
    <transcript>
      <text start="1.25" dur="2.5">First &lt;i&gt;line&lt;/i&gt; &amp;amp; more.</text>
      <text start="4.0" dur="1.5">Second &#39;line&#39;.</text>
    </transcript>`;
  const cues = S.parseYouTubeXml(xml, { lang: 'en' });
  assert.equal(cues.length, 2);
  assert.equal(cues[0].start, 1250);
  assert.equal(cues[0].end, 3750);
  assert.equal(cues[0].text, 'First line & more.');
  assert.equal(cues[1].text, "Second 'line'.");

  const srv3 = '<timedtext><body><p t="500" d="1500"><s>こんにちは。</s></p><p t="2200" d="1800"><s>世界。</s></p></body></timedtext>';
  const jp = S.parseYouTubeXml(srv3, { lang: 'ja' });
  assert.equal(jp.length, 2);
  assert.equal(jp[0].text, 'こんにちは。');
  assert.equal(jp[1].start, 2200);
  console.log('✓ YouTube XML 与 srv3 解析');
}

// 4. Bilibili JSON、WebVTT / SRT 与 TextTrackCueList 解析
{
  const bili = S.parseBilibiliJson({
    body: [
      { from: 0.5, to: 2.8, content: '大家好，欢迎来到本频道。' },
      { from: 3.1, to: 5.6, content: '今天聊聊字幕翻译。' },
    ],
  }, { lang: 'zh-CN' });
  assert.equal(bili.length, 2);
  assert.equal(bili[0].start, 500);
  assert.equal(bili[0].end, 2800);

  const vtt = `WEBVTT

NOTE comment block should be skipped

00:00:01.000 --> 00:00:03.500 align:start
<v Alice>Hello <c.hi>world</c>.</v>

00:04.000 --> 00:06.250
Line one
Line two.`;
  const vttCues = S.parseVttOrSrt(vtt, { lang: 'en' });
  assert.equal(vttCues.length, 2);
  assert.equal(vttCues[0].text, 'Hello world.');
  assert.equal(vttCues[1].start, 4000);
  assert.equal(vttCues[1].text, 'Line one Line two.');

  const srt = `1
00:00:02,100 --> 00:00:04,500
<i>Bonjour</i> le monde.

2
00:00:05,000 --> 00:00:07,000
Ça va ?`;
  const srtCues = S.parseVttOrSrt(srt, { lang: 'fr' });
  assert.equal(srtCues.length, 2);
  assert.equal(srtCues[0].start, 2100);
  assert.equal(srtCues[0].text, 'Bonjour le monde.');

  const nativeCues = S.fromTextTrackCues([{ startTime: 1.2, endTime: 3.4, text: 'Native cue.' }], { lang: 'en' });
  assert.equal(nativeCues.length, 1);
  assert.equal(nativeCues[0].start, 1200);
  console.log('✓ Bilibili JSON、WebVTT / SRT 与原生 TextTrack 解析');
}

// 4b. Netflix TTML / DFXP、TED JSON 与 parseAuto 自动格式识别
{
  const ttml = `<?xml version="1.0" encoding="UTF-8"?>
    <tt xml:lang="en" xmlns="http://www.w3.org/ns/ttml" xmlns:ttp="http://www.w3.org/ns/ttml#parameter" ttp:tickRate="10000000" ttp:frameRate="24">
      <body>
        <div>
          <p begin="15000000t" end="38000000t"><span>Hello</span><br/>Netflix world.</p>
          <p begin="00:00:05.000" dur="2.5s">Second line with &amp; entity.</p>
          <p begin="00:00:10:12" end="00:00:12:00">Frame timed cue.</p>
        </div>
      </body>
    </tt>`;
  const nfCues = S.parseTtml(ttml, { lang: 'en' });
  assert.equal(nfCues.length, 3);
  assert.equal(nfCues[0].start, 1500);
  assert.equal(nfCues[0].end, 3800);
  assert.equal(nfCues[0].text, 'Hello Netflix world.');
  assert.equal(nfCues[1].start, 5000);
  assert.equal(nfCues[1].end, 7500);
  assert.equal(nfCues[1].text, 'Second line with & entity.');
  assert.equal(nfCues[2].start, 10500);
  assert.equal(nfCues[2].end, 12000);

  const tedCues = S.parseTedJson({
    captions: [
      { startTime: 1000, duration: 2200, content: 'Good morning everyone.' },
      { startTime: 3400, duration: 2600, content: 'Ideas worth spreading.' },
    ],
  }, { lang: 'en', introDurationMs: 11820 });
  assert.equal(tedCues.length, 2);
  assert.equal(tedCues[0].start, 12820);
  assert.equal(tedCues[0].end, 15020);
  assert.equal(tedCues[1].text, 'Ideas worth spreading.');

  assert.equal(S.parseAuto(ttml, { lang: 'en' }).length, 3, 'parseAuto 自动识别 TTML');
  assert.equal(S.parseAuto(JSON.stringify({ captions: [{ startTime: 0, duration: 1500, content: 'Hi TED.' }] }), { lang: 'en' })[0].text, 'Hi TED.', 'parseAuto 自动识别 TED JSON');
  console.log('✓ Netflix TTML / DFXP、TED JSON 与 parseAuto 自动识别');
}

// 5. 智能选轨：非目标语言优先，普通人工优于 ASR 与 CC1 闭路占位轨
{
  const tracks = [
    { id: 'zh', lang: 'zh-CN', name: '中文', isAsr: false },
    { id: 'cc1', lang: 'en', name: '英语 - CC1', isAsr: false },
    { id: 'en-asr', lang: 'en', name: 'English', isAsr: true },
    { id: 'en-man', lang: 'en-US', name: 'English', isAsr: false },
  ];
  assert.equal(S.pickTrack(tracks, 'zh-Hans').id, 'en-man', '目标简中时优先选人工英语轨而非中文轨、ASR 或 CC1');
  const newsTracks = [
    { id: 'cc1', lang: 'en', name: '英语 - CC1', isAsr: false },
    { id: 'en-asr', lang: 'en', name: '英语 (自动生成)', isAsr: true },
  ];
  assert.equal(S.rankTracks(newsTracks, 'zh-Hans')[0].id, 'en-asr', '没有普通人工轨时，自动生成轨优先于 CC1 占位轨');
  assert.equal(S.pickTrack(tracks, 'en').id, 'zh', '目标英语时优先选非英语轨');
  assert.equal(S.pickTrack([{ id: 'zh', lang: 'zh-CN', isAsr: false }], 'zh-Hans').id, 'zh', '只有同语轨时仍可回退');
  console.log('✓ 选轨策略（非目标语言优先、人工优于自动与 CC1 占位轨）');
}

// 6. 进度优先的分批预翻译调度与时间二分查找
{
  const cues = Array.from({ length: 50 }, (_, i) => ({
    index: i,
    start: i * 3000,
    end: i * 3000 + 2500,
    text: `Sentence number ${i}.`,
  }));
  const batches = S.createBatches(cues, { maxCues: 10, maxChars: 1000 });
  assert.equal(batches.length, 5);

  // 刚跳到第 25 秒附近（落在 batch 0 或 1），应优先命中包含当前时间的批次
  // 不限窗口时：当前批 → 未来批 → 回头补最近的过去批
  const all = { aheadMs: Infinity, behindMs: Infinity };
  const first = S.nextBatch(batches, 75000, all); // 75s 落在 batch 2 (60s-89.5s)
  assert.equal(first.id, 2, '拖拽到 75 秒时优先翻包含 75 秒的第 2 批');
  first.state = 'loading';

  const second = S.nextBatch(batches, 75000, all);
  assert.equal(second.id, 3, '其次预翻紧随其后的第 3 批');
  second.state = 'done';

  const third = S.nextBatch(batches, 75000, all);
  assert.equal(third.id, 4, '继续预翻未来的第 4 批');
  third.state = 'done';

  const fourth = S.nextBatch(batches, 75000, all);
  assert.equal(fourth.id, 1, '未来翻完后回头补最近的前一批（第 1 批）');
  fourth.state = 'done';

  const fifth = S.nextBatch(batches, 75000, all);
  assert.equal(fifth.id, 0, '最后补第 0 批');
  fifth.state = 'done';

  assert.equal(S.nextBatch(batches, 75000, all), null, '全部完成返回 null');

  // 默认只翻播放位置附近（前 3 分钟、后 30 秒），不一打开就把整条字幕翻完
  const long = Array.from({ length: 400 }, (_, i) => ({ index: i, start: i * 3000, end: i * 3000 + 2500, text: `Line ${i}.` }));
  const windowed = S.createBatches(long, { maxCues: 10, maxChars: 1000 }); // 每批 30 秒，共 40 批
  const picked = [];
  for (let b = S.nextBatch(windowed, 600000); b; b = S.nextBatch(windowed, 600000)) {
    b.state = 'done';
    picked.push(b.id);
  }
  assert.deepEqual(picked.sort((a, b) => a - b), [19, 20, 21, 22, 23, 24, 25, 26], '第 10 分钟只翻 9:30–13:00 附近的批次');
  assert.equal(windowed.filter((b) => b.state === 'idle').length, 32, '窗口外的批次留到播放到了再翻');

  // 二分查找当前时间字幕
  assert.equal(S.findCueAt(cues, 0)?.index, 0);
  assert.equal(S.findCueAt(cues, 2499)?.index, 0);
  assert.equal(S.findCueAt(cues, 2600), null, '落入句间空白返回 null');
  assert.equal(S.findCueAt(cues, 61000)?.index, 20);
  console.log('✓ 进度优先分批预翻译调度与二分查找');
}

console.log('\n全部通过');
