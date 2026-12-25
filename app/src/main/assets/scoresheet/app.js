/* ============================================================
   バスケ スコアシート（一般用）アプリ本体
   - 入力 UI（試合情報 / 選手登録 / 記録 / 修正）
   - 公式シートは JBA 公式様式画像の上に canvas で記入を重ね描き
   - 音声入力・メンバー表 OCR・バックアップ・スリープ防止は
     MainActivity 側のブリッジ（AndroidVoice / AndroidOcr /
     AndroidSave / AndroidBackup / AndroidScreen）と連携する
   - データは localStorage に自動保存
   ============================================================ */
'use strict';

var APP_VERSION = '1.76';
var APP_VERSION_CODE = 78;
/* 両チームのキー（A=白 / B=青）。走査はすべてこの定数を使う */
var TEAMS = ['A', 'B'];
/* 記録するピリオド（Q1〜Q4＋延長3回まで）。
   延長1回目は既存データ互換のためキー 'OT' のまま、2・3回目は 'OT2'/'OT3'。
   ピリオド判定・順序・表示名はすべてここに集約する（各所に 'OT' を直書きしない） */
var PERIODS = ['1', '2', '3', '4', 'OT', 'OT2', 'OT3'];
var OT_PERIODS = ['OT', 'OT2', 'OT3'];
var PERIOD_ORDER = { '1': 1, '2': 2, '3': 3, '4': 4, 'OT': 5, 'OT2': 6, 'OT3': 7 };
function isOT(q) { return PERIOD_ORDER[q] >= 5; }
function periodOrder(q) { return PERIOD_ORDER[q] || 0; }
/* 表示名（Q1〜Q4 / OT / OT2 / OT3） */
function qLabel(q) { return isOT(q) ? String(q) : 'Q' + q; }
/* 様式側キー（1〜4、延長は5・6・7で区別する。ランニングスコアの境目や
   クォーター別集計で OT/OT2/OT3 を分けるために必要） */
function qKey(q) { var o = PERIOD_ORDER[q]; return o ? String(o) : String(q); }

var STORE_KEY = 'basketball-scoresheet-v1';
var PRACTICE_KEY = 'basketball-scoresheet-practice-v1';
var ARCHIVE_KEY = 'basketball-scoresheet-archive-v1';
var PRACTICE_ARCHIVE_KEY = 'basketball-scoresheet-practice-archive-v1';
var MODE_KEY = 'basketball-scoresheet-mode-v1';
/* 初回案内（サンプル試合の5ステップ）の完了・進行中ステップ。
   完了フラグが立つと自動表示は二度としない（設定から再表示はできる）。
   進行中ステップは、案内の途中でアプリを閉じても続きから出せるよう残す */
var GUIDE_DONE_KEY = 'basketball-scoresheet-guide-done-v1';
var GUIDE_STEP_KEY = 'basketball-scoresheet-guide-step-v1';
var guideStep = 0;   // 0=案内なし / 1〜5=表示中のステップ
function isPractice() {
  return readText(MODE_KEY) === 'practice';
}
function storeKey() { return isPractice() ? PRACTICE_KEY : STORE_KEY; }
function archiveKey() { return isPractice() ? PRACTICE_ARCHIVE_KEY : ARCHIVE_KEY; }

/* ---------- localStorage の読み書き（共通ヘルパー） ----------
   JSON 値の読み書きはここに集約する。読めない・壊れている場合は
   fallback を返し、書き込みの失敗は黙って無視する（従来どおり）。
   生文字列の読み書きが要る場所（モードや画面設定のキー）は
   writeText / 直接の getItem を使う。 */
function readJson(key, fallback) {
  try {
    var v = JSON.parse(localStorage.getItem(key));
    return v == null ? fallback : v;
  } catch (e) { return fallback; }
}
function writeJson(key, value) {
  try { localStorage.setItem(key, JSON.stringify(value)); } catch (e) {}
}
function writeText(key, value) {
  try { localStorage.setItem(key, value); } catch (e) {}
}
/* 生文字列の読み出し。読めない場合は null（従来の直接 getItem と同じ） */
function readText(key) {
  try { return localStorage.getItem(key); } catch (e) { return null; }
}
/* 状態データ（JSON 化できるものだけ）のディープコピー */
function deepCopy(o) { return JSON.parse(JSON.stringify(o)); }

/* 初回起動かどうかは、保存データが何も無いうちに判定しておく
   （起動直後の初期化で保存が始まる前に見る必要がある）。
   案内の自動開始はアプリ内（Androidブリッジあり）だけにする。
   ブラウザで開いた確認・テスト環境では勝手に始めない */
var SAVED_DATA_KEYS = [STORE_KEY, PRACTICE_KEY, ARCHIVE_KEY, PRACTICE_ARCHIVE_KEY,
  MODE_KEY, GUIDE_DONE_KEY, GUIDE_STEP_KEY];
var HAS_SAVED_DATA = SAVED_DATA_KEYS.some(function (k) { return readText(k) != null; });
var GUIDE_FIRST_LAUNCH = !HAS_SAVED_DATA &&
  !!(window.AndroidSave || window.AndroidUpdate);

/* ---------- 状態 ---------- */
function emptyPlayer() { return { no: '', name: '', license: '' }; }
function emptyTeam(color) {
  return {
    name: '', color: color,
    coach: { name: '', license: '' },
    acoach: { name: '', license: '' },
    players: Array.from({ length: 18 }, emptyPlayer)
  };
}
function defaultState() {
  return {
    game: {
      tournament: '', date: '', time: '', venue: '', gameNo: '', endTime: '',
      crewChief: '', umpire: '', umpire2: '', scorer: '', timer: '', aScorer: '', shotClock: '',
      finished: false, qLen: 10
    },
    teams: { A: emptyTeam('白'), B: emptyTeam('青') },
    quarter: '1',
    events: [],        // {team, idx, no, pts, q} 得点イベント（時系列）
    fouls: [],         // {team, who: 選手index | 'coach' | 'acoach', type, q}
    participation: { A: {}, B: {} }, // idx -> { 'in': 最初に出場したQ, on: いま出場中か }
    timeouts: { A: {}, B: {} },      // q -> [経過分,...]（前半2・後半3・延長3まで）
    toSeq: { A: {}, B: {} },         // timeouts と同じ形で、入力順(seq)を並行保持
    seqNext: 1,                      // 次に割り当てる入力順(seq)
    sample: false,                   // サンプル試合（練習モードの見本）かどうか
    history: []
  };
}
/* タイムアウトは前半（Q1・Q2）で2回まで、後半（Q3・Q4）で3回まで、
   延長は3枠まで（様式のボックス配置どおり）。値は「経過時間（分）」。
   あわせて旧データの選手配列を18人にそろえる。 */
function timeoutPool(q) {
  if (q === '1' || q === '2') return 'H1';
  if (q === '3' || q === '4') return 'H2';
  return 'OT'; /* OT/OT2/OT3 は様式どおり延長の3枠を共有する */
}
var TIMEOUT_POOLS = ['H1', 'H2', 'OT'];
var TIMEOUT_POOL_MAX = { H1: 2, H2: 3, OT: 3 };
/* クォーターの長さ（分）。設定は game.qLen（8か10）。旧データや不正値は10として扱う */
function stateQLen(s) {
  var n = Number(s && s.game ? s.game.qLen : NaN);
  return (n === 8 || n === 10) ? n : 10;
}
function qLen() { return stateQLen(S); }
/* タイムアウト経過分の上限：通常Qはクォーター長まで、延長は5分まで */
function toMaxMin(q) { return isOT(q) ? 5 : qLen(); }
function timeoutPoolCount(team, q) {
  var pool = timeoutPool(q);
  var n = 0;
  Object.keys(S.timeouts[team] || {}).forEach(function (qq) {
    if (timeoutPool(qq) === pool) n += (S.timeouts[team][qq] || []).length;
  });
  return n;
}
function normalizeTimeouts(s) {
  if (!s) return s;
  if (!s.timeouts) s.timeouts = { A: {}, B: {} };
  if (!s.toSeq) s.toSeq = { A: {}, B: {} };
  var ql = stateQLen(s);
  TEAMS.forEach(function (t) {
    if (!s.timeouts[t]) s.timeouts[t] = {};
    Object.keys(s.timeouts[t]).forEach(function (q) {
      var arr = s.timeouts[t][q];
      if (Array.isArray(arr)) s.timeouts[t][q] = arr.map(function (v) {
        var n = Number(v);
        if (!isFinite(n) || n < 1) return 1;
        /* 上限（通常Qはクォーター長、延長は5分）を超える値は上限に丸める
           （以前は範囲外として 1 に化けていた） */
        var max = (isOT(q) ? 5 : ql);
        return Math.min(Math.floor(n), max);
      });
    });
    var team = s.teams && s.teams[t];
    if (team && Array.isArray(team.players)) {
      while (team.players.length < 18) team.players.push(emptyPlayer());
    }
  });
  return s;
}
function loadFrom(key) {
  try {
    var raw = localStorage.getItem(key);
    if (!raw) return null;
    var s = JSON.parse(raw);
    if (!s || !s.teams || !s.game) return null;
    // 旧データ移行: Bチームの色が空なら初期値の「青」を補う（A=白と対の扱い）
    if (s.teams.B && !s.teams.B.color) s.teams.B.color = '青';
    normalizeTimeouts(s);
    return s;
  } catch (e) { return null; }
}
function load() { return loadFrom(storeKey()); }
var S = load() || defaultState();
function save() { writeJson(storeKey(), S); }
/* 記録系の変更後に共通で呼ぶ保存＋再描画（記録タブとシート） */
function saveAndRenderRecordSheet() { save(); renderRecord(); requestSheetRender(); }
function snapshot() {
  S.history.push(JSON.stringify({
    events: S.events, fouls: S.fouls,
    participation: S.participation, timeouts: S.timeouts, toSeq: S.toSeq
  }));
  if (S.history.length > 100) S.history.shift();
}
function undo() {
  var h = S.history.pop();
  if (!h) { alert('これ以上戻れません。'); return; }
  var d = JSON.parse(h);
  S.events = d.events; S.fouls = d.fouls;
  S.participation = d.participation; S.timeouts = d.timeouts;
  S.toSeq = d.toSeq || { A: {}, B: {} };
  saveAndRenderRecordSheet(); renderFix();
}

/* ---------- ユーティリティ ---------- */
function esc(s) {
  return String(s == null ? '' : s)
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}
function trimStr(v) {
  return String(v == null ? '' : v).replace(/^\s+|\s+$/g, '');
}
/* 保存形式 yyyy-mm-dd の日付を表示用 yyyy/mm/dd にする（空なら空） */
function fmtDateSlash(d) { return d ? String(d).replace(/-/g, '/') : ''; }
/* 登録済み選手数 = 名前か背番号のある最後の行 + 1（データ上は枠が多めにある） */
function lastRegisteredCount(players) {
  var n = 0;
  players.forEach(function (p, idx) {
    if (trimStr(p.name) !== '' || trimStr(p.no) !== '') n = idx + 1;
  });
  return n;
}
/* そのチームのファウルを who（選手index / 'coach' / 'acoach'）ごとに時系列でまとめる */
function foulsByWho(teamKey) {
  var map = {};
  S.fouls.forEach(function (f) {
    if (f.team === teamKey) {
      (map[f.who] || (map[f.who] = [])).push(f);
    }
  });
  return map;
}
function totalScore(team) {
  return scoreOfState(S, team);
}
function playerFouls(team, idx) {
  return S.fouls.filter(function (f) { return f.team === team && f.who === idx; });
}

/* 記録タブの選手行バッジ（未出場・あと1回）。名前の真下の行にまとめて出し、
   名前の長さで位置がバラつかないようにする */
function recordBadgesHtml(t, i, fc) {
  var badges = (playerHasPlayed(t, i) ? '' : '<span class="notyet">未出場</span>') +
    (fc === 4 ? ' <span class="foulwarn">あと1回</span>' : '');
  return badges ? '<div class="pbadges">' + badges + '</div>' : '';
}

/* ---------- タブ切り替え ---------- */
/* 固定帯の位置合わせ：タブ帯はアプリバーの真下に張り付く。アプリバーの高さは
   端末のフォント等で変わるため、固定値（45px）ではなく実測値を CSS 変数に入れる
   （固定値のままだと、実測49pxの環境でタブ帯の上端がアプリバーの裏に隠れた） */
function syncAppbarHeight() {
  var bar = document.getElementById('appbar');
  if (bar && bar.offsetHeight) {
    document.documentElement.style.setProperty('--appbar-h', bar.offsetHeight + 'px');
  }
}
syncAppbarHeight();
window.addEventListener('resize', syncAppbarHeight);
window.addEventListener('load', syncAppbarHeight);

/* ---------- バナー広告の表示制御 ----------
   広告は試合情報タブと設定タブ（試合一覧画面含む）の下部だけに出す。
   記録・修正・スコアシート・選手登録タブでは隠す（誤タップ防止）。
   ネイティブ側の枠を AndroidAd ブリッジで切り替える。ブラウザでは何もしない。 */
var adsRemoved = false; /* 広告削除の購入済みか（ネイティブが通知） */
function updateBannerVisibility(tabName) {
  var visible = !adsRemoved && (tabName === 'info' || tabName === 'settings');
  if (window.AndroidAd && window.AndroidAd.setBannerVisible) {
    try { window.AndroidAd.setBannerVisible(visible); } catch (e) { /* 広告の失敗で本体を止めない */ }
  }
}

/* タブ切り替えの共通処理（タブボタンと初回案内から使う） */
function switchTab(name) {
  document.querySelectorAll('#tabs button').forEach(function (x) {
    x.classList.toggle('active', x.dataset.tab === name);
  });
  document.querySelectorAll('.tabpage').forEach(function (p) { p.classList.remove('active'); });
  document.getElementById('tab-' + name).classList.add('active');
  updateBannerVisibility(name);
  /* タブを切り替えたら先頭から見えるようにする（前のタブのスクロール位置を引き継がない） */
  window.scrollTo(0, 0);
  if (name === 'sheet') renderSheet();
  if (name === 'record') { renderRecord(); if (sheetDirty) requestSheetRender(); }
  if (name === 'fix') renderFix();
  /* 初回案内：最後のステップでシートを開いたら完了。
     記録タブに戻ってきたときは強調を付け直す */
  if (guideStep === 5 && name === 'sheet') finishGuide(true);
  else if (guideStep > 0) applyGuideHighlight(false);
}
document.querySelectorAll('#tabs button').forEach(function (b) {
  b.addEventListener('click', function () { switchTab(b.dataset.tab); });
});

/* ---------- 試合情報 ---------- */
var INFO_FIELDS = [
  ['gTournament', 'tournament'], ['gDate', 'date'], ['gTime', 'time'],
  ['gVenue', 'venue'], ['gGameNo', 'gameNo'], ['gEndTime', 'endTime'],
  ['gCrewChief', 'crewChief'], ['gUmpire', 'umpire'], ['gUmpire2', 'umpire2'], ['gScorer', 'scorer'],
  ['gTimer', 'timer'], ['gAScorer', 'aScorer'], ['gShotClock', 'shotClock']
];
function bindInfo() {
  INFO_FIELDS.forEach(function (pair) {
    var el = document.getElementById(pair[0]);
    el.value = S.game[pair[1]] || '';
    el.oninput = function () { S.game[pair[1]] = el.value; save(); };
  });
  var gDateEl = document.getElementById('gDate');
  var gDateText = document.getElementById('gDateText');
  if (gDateEl && gDateText) {
    gDateText.value = fmtDateSlash(S.game.date);
    gDateEl.onchange = function () {
      S.game.date = gDateEl.value; save();
      gDateText.value = fmtDateSlash(gDateEl.value);
    };
    gDateText.onclick = function () {
      try { gDateEl.showPicker(); } catch (e) { gDateEl.focus(); gDateEl.click(); }
    };
  }
  var cf = document.getElementById('gFinished');
  cf.checked = !!S.game.finished;
  cf.onchange = function () { setGameFinished(cf.checked); };
  /* クォーターの長さ（8分／10分）。旧データは10分として扱う */
  var ql = document.getElementById('gQLen');
  if (ql) {
    ql.value = String(qLen());
    ql.onchange = function () {
      S.game.qLen = Number(ql.value) === 8 ? 8 : 10;
      /* すでに記録済みのタイムアウト経過分も、新しい上限に合わせて丸める */
      normalizeTimeouts(S);
      save();
    };
  }
  /* スコアシートタブ側の「試合終了」「試合終了時間」も同じ状態に同期する */
  var cfS = document.getElementById('gFinishedSheet');
  if (cfS) {
    cfS.checked = !!S.game.finished;
    cfS.onchange = function () { setGameFinished(cfS.checked); };
  }
  var etS = document.getElementById('gEndTimeSheet');
  if (etS) {
    etS.value = S.game.endTime || '';
    etS.oninput = function () {
      S.game.endTime = etS.value; save();
      var m = document.getElementById('gEndTime');
      if (m) m.value = etS.value;
      requestSheetRender();
    };
  }
  /* 試合情報タブ側で終了時間を変えたら、シートタブ側にも写す */
  var etM = document.getElementById('gEndTime');
  if (etM) {
    var prevEt = etM.oninput;
    etM.oninput = function () {
      if (prevEt) prevEt();
      var s2 = document.getElementById('gEndTimeSheet');
      if (s2) s2.value = etM.value;
    };
  }
  closeHistLists();
}

/* 試合終了チェックの状態を、試合情報タブとスコアシートタブの両方に反映する */
function syncFinishedUI() {
  ['gFinished', 'gFinishedSheet'].forEach(function (id) {
    var el = document.getElementById(id);
    if (el) el.checked = !!S.game.finished;
  });
  var et = document.getElementById('gEndTimeSheet');
  if (et) et.value = S.game.endTime || '';
}
/* 現在時刻を "HH:MM" で返す（試合終了チェック時の自動入力用） */
function nowTimeStr() {
  var d = new Date();
  return String(d.getHours()).padStart(2, '0') + ':' + String(d.getMinutes()).padStart(2, '0');
}
/* 「試合終了」の切り替えは、どちらのタブから操作してもこの経路を通す。
   同点確認（進めることはできる）→ 終了時間の自動入力 →
   締めの線の再描画 → 自動バックアップ、までが1セット。 */
function setGameFinished(checked) {
  if (checked) {
    /* 同点のままの試合終了はあり得ない（延長が必要）ので確認する（警告のみ） */
    if (totalScore('A') === totalScore('B')) {
      if (!confirm('同点です。延長が必要です。\nこのまま試合終了にしますか？')) { syncFinishedUI(); return; }
    }
    /* 終了時間が空なら、チェックした時点の現在時刻を入れる（入力済みの場合は何もしない） */
    if (!trimStr(S.game.endTime)) S.game.endTime = nowTimeStr();
  }
  S.game.finished = !!checked; save(); requestSheetRender();
  syncFinishedUI();
  /* 試合終了にしたら、その時点のデータを自動バックアップする（v29） */
  if (checked && typeof runAutoBackup === 'function') runAutoBackup();
}

/* ---------- 履歴ドロップダウン（大会名・会場） ----------
   過去の試合（アーカイブ）に記録された大会名・会場を、入力欄にフォーカス
   したときに欄の下へドロップダウンで出す。アーカイブは新しい順に並んで
   いるので、その順のまま重複を取り除き、空のものと今入力されている値を
   除いて最大8件まで。項目を選ぶと、通常の手入力と同じ保存経路で値が入る。
   履歴が無い欄では何も出ない。欄の外をタップすると閉じる。 */
var HIST_FIELDS = [
  { input: 'gTournament', list: 'tournamentHist', field: 'tournament' },
  { input: 'gVenue', list: 'venueHist', field: 'venue' }
];
function historyValues(field) {
  var cur = trimStr(S.game[field]);
  var seen = {}, out = [];
  loadArchive().forEach(function (item) {
    var v = (item && item.state && item.state.game) ? trimStr(item.state.game[field]) : '';
    if (!v || v === cur || seen[v]) return;
    seen[v] = true;
    out.push(v);
  });
  return out.slice(0, 8);
}
function closeHistLists() {
  HIST_FIELDS.forEach(function (h) {
    var list = document.getElementById(h.list);
    if (list) { list.innerHTML = ''; list.style.display = 'none'; }
  });
}
function openHistList(h) {
  var list = document.getElementById(h.list);
  if (!list) return;
  var values = historyValues(h.field);
  closeHistLists();
  if (!values.length) return;
  list.innerHTML = values.map(function (v) {
    return '<button type="button" class="hist-item" data-hist-value="' + esc(v) + '">' + esc(v) + '</button>';
  }).join('');
  list.style.display = '';
}
HIST_FIELDS.forEach(function (h) {
  var el = document.getElementById(h.input);
  if (el) {
    el.onfocus = function () { openHistList(h); };
    el.onclick = function () { openHistList(h); };
  }
  var list = document.getElementById(h.list);
  if (list) {
    list.addEventListener('click', function (e) {
      var btn = e.target.closest('[data-hist-value]');
      if (!btn) return;
      var input = document.getElementById(h.input);
      input.value = btn.dataset.histValue;
      S.game[h.field] = input.value; save();
      closeHistLists();
    });
  }
});
document.querySelectorAll('[data-hist-btn]').forEach(function (btn) {
  btn.addEventListener('click', function () {
    var h = null;
    HIST_FIELDS.forEach(function (x) { if (x.field === btn.dataset.histBtn) h = x; });
    if (!h) return;
    var list = document.getElementById(h.list);
    if (list && list.style.display !== 'none') { closeHistLists(); return; }
    document.getElementById(h.input).focus();
    openHistList(h);
  });
});
document.addEventListener('pointerdown', function (e) {
  HIST_FIELDS.forEach(function (h) {
    var list = document.getElementById(h.list);
    if (!list || list.style.display === 'none') return;
    var label = list.closest('label');
    if (label && label.contains(e.target)) return;
    list.innerHTML = ''; list.style.display = 'none';
  });
});

/* ---------- 選手登録 ---------- */
/* 同じチーム内で重複している背番号の一覧（空文字は除く） */
function dupNumbers(team) {
  var seen = {}, dups = [];
  (team.players || []).forEach(function (p) {
    var no = trimStr(p.no);
    if (!no) return;
    if (seen[no] && dups.indexOf(no) === -1) dups.push(no);
    seen[no] = true;
  });
  return dups;
}
/* 背番号の重複警告を、その場で書き換える（入力のたびに再評価する。
   名簿全体を再描画すると入力中のフォーカスが外れるため、警告文だけ更新する） */
function refreshDupWarn(t) {
  var el = document.getElementById('dupWarn' + t);
  if (!el) return;
  var dups = dupNumbers(S.teams[t]);
  if (dups.length) {
    el.textContent = '背番号 ' + dups.join('、') + ' が重複しています';
    el.style.display = '';
  } else {
    el.textContent = '';
    el.style.display = 'none';
  }
}
/* 先発の指定（p.starter）の付け外し。1チーム5人まで。
   指定が1人でもあれば、シートの先発の赤○は自動推定ではなく指定どおりになる */
function toggleStarter(t, idx) {
  var team = S.teams[t];
  var p = team.players[idx];
  if (!p) return;
  if (p.starter) {
    p.starter = false;
  } else {
    var n = team.players.filter(function (x) { return x.starter; }).length;
    if (n >= 5) { alert('先発は5人までです。'); return; }
    p.starter = true;
  }
  save(); renderRoster(); requestSheetRender();
}
function renderRoster() {
  var root = document.getElementById('rosterEditors');
  root.innerHTML = TEAMS.map(function (t) {
    var team = S.teams[t];
    var rows = team.players.map(function (p, i) {
      return '<tr><td>' + (i + 1) + '</td>' +
        '<td><input class="no" data-team="' + t + '" data-idx="' + i + '" data-field="no" value="' + esc(p.no) + '" inputmode="numeric" placeholder="No."></td>' +
        '<td><span class="input-row"><input data-team="' + t + '" data-idx="' + i + '" data-field="name" value="' + esc(p.name) + '" placeholder="選手氏名"><button type="button" class="mic-btn" title="音声入力">🎤</button></span></td>' +
        '<td><input class="lic" data-team="' + t + '" data-idx="' + i + '" data-field="license" value="' + esc(p.license) + '" maxlength="3" inputmode="numeric" placeholder="3桁"></td>' +
        '<td><button type="button" class="starter-toggle' + (p.starter ? ' on' : '') + '" data-starter-team="' + t + '" data-starter-idx="' + i + '">先発</button></td></tr>';
    }).join('');
    var dups = dupNumbers(team);
    var dupHtml = '<p class="dup-warn" id="dupWarn' + t + '"' + (dups.length ? '' : ' style="display:none"') + '>' +
      (dups.length ? '背番号 ' + esc(dups.join('、')) + ' が重複しています' : '') + '</p>';
    return '<div class="team-editor team-editor-' + t.toLowerCase() + '">' +
      '<h3>チーム' + t + '</h3>' +
      '<div class="row">' +
      '<input class="tname" data-team="' + t + '" data-field="name" value="' + esc(team.name) + '" placeholder="チーム名">' +
      '<button type="button" class="mic-btn" title="音声入力">🎤</button>' +
      '<input class="tcolor" data-team="' + t + '" data-field="color" value="' + esc(team.color) + '" placeholder="ユニフォーム色（例：白）">' +
      '</div>' +
      '<div class="row"><button type="button" class="ocr-open" data-ocr-team="' + t + '">📷 メンバー表を取り込む</button></div>' +
      '<div class="row"><button type="button" class="roster-save" data-roster-save="' + t + '">💾 この名簿を保存</button>' +
      '<button type="button" class="roster-load" data-roster-load="' + t + '">📂 名簿を呼び出す</button></div>' +
      '<table class="roster"><thead><tr><th style="width:8%">#</th><th style="width:16%">背番号</th><th>選手氏名</th><th style="width:22%">ライセンスNo.<br>下3桁</th><th style="width:13%">先発</th></tr></thead>' +
      '<tbody>' + rows + '</tbody></table>' +
      dupHtml +
      '<div class="coach-rows">' +
      '<div class="row"><label>コーチ 氏名 <input data-team="' + t + '" data-who="coach" data-field="name" value="' + esc(team.coach.name) + '"> <button type="button" class="mic-btn" title="音声入力">🎤</button> ライセンス下3桁 <input data-team="' + t + '" data-who="coach" data-field="license" value="' + esc(team.coach.license) + '" maxlength="3" inputmode="numeric" style="width:70px"></label></div>' +
      '<div class="row"><label>Aコーチ 氏名 <input data-team="' + t + '" data-who="acoach" data-field="name" value="' + esc(team.acoach.name) + '"> <button type="button" class="mic-btn" title="音声入力">🎤</button> ライセンス下3桁 <input data-team="' + t + '" data-who="acoach" data-field="license" value="' + esc(team.acoach.license) + '" maxlength="3" inputmode="numeric" style="width:70px"></label></div>' +
      '</div></div>';
  }).join('');
}
document.getElementById('rosterEditors').addEventListener('input', function (e) {
  var el = e.target;
  if (!el.dataset || !el.dataset.team) return;
  var team = S.teams[el.dataset.team];
  if (el.dataset.who) {
    team[el.dataset.who][el.dataset.field] = el.value;
  } else if (el.dataset.idx !== undefined && el.dataset.idx !== '') {
    team.players[Number(el.dataset.idx)][el.dataset.field] = el.value;
  } else {
    team[el.dataset.field] = el.value;
  }
  save();
  if (el.dataset.field === 'no') refreshDupWarn(el.dataset.team);
  setVoiceTeam(voiceTeam);
});
document.getElementById('rosterEditors').addEventListener('click', function (e) {
  var st = e.target.closest('[data-starter-team]');
  if (st) { toggleStarter(st.dataset.starterTeam, Number(st.dataset.starterIdx)); return; }
  var b = e.target.closest('[data-ocr-team]');
  if (b) { openOcrSource(b.dataset.ocrTeam); return; }
  var sv = e.target.closest('[data-roster-save]');
  if (sv) { saveRosterToLib(sv.dataset.rosterSave); return; }
  var ld = e.target.closest('[data-roster-load]');
  if (ld) { openRosterLoad(ld.dataset.rosterLoad); return; }
});

/* ---------- 名簿の保存・呼び出し ----------
   いつものチームの名簿をアプリ内に保存しておき、新しい試合で呼び出す。
   過去の試合の名簿からも呼び出せる。保存先は端末内（localStorage）のみ。 */
var ROSTER_LIB_KEY = 'basketball-scoresheet-rosters-v1';
function loadRosterLib() {
  var v = readJson(ROSTER_LIB_KEY, []);
  return Array.isArray(v) ? v : [];
}
function writeRosterLib(lib) { writeJson(ROSTER_LIB_KEY, lib); }
function saveRosterToLib(t) {
  var team = S.teams[t];
  var label = team.name || ('チーム' + t);
  var lib = loadRosterLib();
  var idx = -1;
  lib.forEach(function (e, i) { if ((e.team.name || '') === (team.name || '')) idx = i; });
  if (idx >= 0) {
    if (!confirm('「' + label + '」の名簿はすでに保存されています。いまの内容で上書きしますか？')) return;
    lib[idx] = { savedAt: new Date().toISOString(), team: deepCopy(team) };
  } else {
    lib.unshift({ savedAt: new Date().toISOString(), team: deepCopy(team) });
  }
  writeRosterLib(lib.slice(0, 20));
  alert('名簿を保存しました：' + label);
}
var rosterLoadTarget = 'A';
function rosterEntryLabel(team) {
  var n = 0;
  team.players.forEach(function (p) { if (p.name || p.no) n++; });
  return (team.name || '（チーム名なし）') + '（選手' + n + '人）';
}
function openRosterLoad(t) {
  rosterLoadTarget = t;
  document.getElementById('rosterModalTitle').textContent =
    '名簿を呼び出す（チーム' + t + 'へ）';
  var list = document.getElementById('rosterModalList');
  var html = '';
  var lib = loadRosterLib();
  lib.forEach(function (e, i) {
    var d = new Date(e.savedAt);
    var when = isNaN(d.getTime()) ? '' : d.toLocaleDateString('ja-JP');
    html += '<button type="button" class="pick-item" data-lib="' + i + '">' +
      esc(rosterEntryLabel(e.team)) + '<span class="pick-sub">保存した名簿' +
      (when ? '・' + when : '') + '</span></button>';
  });
  var arc = [];
  try { arc = loadArchive() || []; } catch (e) {}
  arc.forEach(function (g, gi) {
    TEAMS.forEach(function (side) {
      var tm = g.state && g.state.teams ? g.state.teams[side] : null;
      if (!tm || !(tm.name || tm.players.some(function (p) { return p.name || p.no; }))) return;
      var sub = '過去の試合';
      if (g.state.game) {
        if (g.state.game.date) sub += '・' + fmtDateSlash(g.state.game.date);
        if (g.state.game.tournament) sub += '・' + g.state.game.tournament;
      }
      html += '<button type="button" class="pick-item" data-arc="' + gi + '" data-side="' + side + '">' +
        esc(rosterEntryLabel(tm)) + '<span class="pick-sub">' + esc(sub) + '</span></button>';
    });
  });
  list.innerHTML = html || '<p class="hint">呼び出せる名簿がまだありません。「この名簿を保存」で保存すると、次から呼び出せます。</p>';
  document.getElementById('rosterModal').classList.remove('hidden');
}
function applyRoster(team) {
  var t = rosterLoadTarget;
  var cur = S.teams[t];
  var has = cur.name || cur.players.some(function (p) { return p.name || p.no; });
  if (has && !confirm('チーム' + t + 'には入力済みの名簿があります。呼び出した名簿で上書きしますか？')) return;
  S.teams[t] = deepCopy(team);
  save();
  renderRoster();
  renderRecord();
  requestSheetRender();
  setVoiceTeam(voiceTeam);
  document.getElementById('rosterModal').classList.add('hidden');
  alert('名簿を呼び出しました：' + (team.name || ('チーム' + t)));
}
document.getElementById('rosterModalList').addEventListener('click', function (e) {
  var b = e.target.closest('button[data-lib], button[data-arc]');
  if (!b) return;
  if (b.dataset.lib !== undefined) {
    var lib = loadRosterLib();
    var ent = lib[Number(b.dataset.lib)];
    if (ent) applyRoster(ent.team);
    return;
  }
  var arc = [];
  try { arc = loadArchive() || []; } catch (err) {}
  var g = arc[Number(b.dataset.arc)];
  var tm = g && g.state && g.state.teams ? g.state.teams[b.dataset.side] : null;
  if (tm) applyRoster(tm);
});
document.getElementById('rosterModalCancel').addEventListener('click', function () {
  document.getElementById('rosterModal').classList.add('hidden');
});

/* ---------- 記録 ---------- */
/* 記録タブの選択状態を全部未選択に戻す（Q切り替え時）。
   選手選択、ファウル種別・タイムアウト経過分の選択待ち（モーダル）、
   ボタンに残ったフォーカス（押されたままの見た目）を外す */
function clearRecordSelection() {
  selectedPlayer = null;
  foulTarget = null;
  toTarget = null;
  ['foulModal', 'toModal'].forEach(function (id) {
    var el = document.getElementById(id);
    if (el) el.classList.add('hidden');
  });
  var active = document.activeElement;
  if (active && active.blur && active.closest && active.closest('#tab-record')) {
    active.blur();
  }
}
document.getElementById('quarterBtns').addEventListener('click', function (e) {
  var b = e.target.closest('button[data-q]');
  if (!b) return;
  var changed = S.quarter !== b.dataset.q;
  if (changed) {
    /* 前のQに得点が入っている状態で先のQへ進むときだけ、スコア確認を出す */
    var cur = S.quarter;
    var curHasEvents = S.events.some(function (ev) { return ev.q === cur; });
    if (periodOrder(b.dataset.q) > periodOrder(cur) && curHasEvents) {
      var msg = qLabel(cur) + 'を終了しますか？\n現在のスコア\n' +
        (S.teams.A.name || 'チームA') + ' ' + totalScore('A') + ' - ' + totalScore('B') + ' ' + (S.teams.B.name || 'チームB');
      if (!confirm(msg)) return;
    }
  }
  S.quarter = b.dataset.q;
  /* Qを切り替えたら記録タブの選択状態は全部未選択に戻すのが原則
     （選手選択・ファウル種別／タイムアウトの選択待ち・ボタンの
     押されたままの見た目＝フォーカス）。同じQボタンを押したときは
     選択をそのままにする */
  if (changed) clearRecordSelection();
  syncQuarterBtns();
  save(); renderRecord();
});

/* ---------- 出場（participation）まわりの共通処理 ---------- */
/* 登録済み選手（背番号か氏名がある行）の一覧 [{p, i}] */
function registeredList(t) {
  return S.teams[t].players.map(function (p, i) { return { p: p, i: i }; })
    .filter(function (x) { return x.p.no !== '' || x.p.name !== ''; });
}
/* 出場まわりは2つに分けて持つ（v1.63で分離。以前は1つで兼ねていたため、
   交代で出場中を外すとシートのPlayer in印まで消え、先発は外せなかった）：
   - participation[idx]['in'] … 最初に出場したクォーター。シートのPlayer in
     ×印（先発は赤○）の元。一度付いたら交代で外しても消さない
   - participation[idx].on … いまコートに出ているか（出場中表示・人数）。
     未設定の旧データは「先発指定あり、または出場印あり＝出場中」とみなす */
function partMark(t, idx) { return S.participation[t][idx] || {}; }
/* その選手がこの試合で出場したことがあるか（先発指定も出場として扱う） */
function playerHasPlayed(t, idx) {
  var p = S.teams[t].players[idx];
  return !!((p && p.starter) || partMark(t, idx)['in']);
}
/* いまコートに出ているか */
function isOnCourt(t, idx) {
  var m = partMark(t, idx);
  if (typeof m.on === 'boolean') return m.on;
  return playerHasPlayed(t, idx);
}
/* 出場中（いまコートに出ている）人数 */
function onCourtCount(t) {
  var n = 0;
  S.teams[t].players.forEach(function (pl, idx) { if (pl && isOnCourt(t, idx)) n++; });
  return n;
}
/* 背番号の数値（番号なし・数字でないものは後ろに回す） */
function jerseyNum(p) {
  var n = parseInt(p && p.no, 10);
  return isNaN(n) ? Infinity : n;
}
/* 番号順（同番号は登録順）。表示順だけの並べ替えで、元の配列は変えない */
function byJersey(a, b) {
  return (jerseyNum(a.p) - jerseyNum(b.p)) || (a.i - b.i);
}
/* 出場中選手の一覧 [{p, i}]（交代相手の選択表示に使う。番号順） */
function onCourtList(t) {
  return registeredList(t).filter(function (x) { return isOnCourt(t, x.i); }).sort(byJersey);
}
/* 記録タブの選手カードの表示順：出場中を先に、その中では番号順。
   出場していない選手も番号順。記録データやシートの並びには影響しない */
function recordCardList(t) {
  return registeredList(t).sort(function (a, b) {
    var d = (isOnCourt(t, b.i) ? 1 : 0) - (isOnCourt(t, a.i) ? 1 : 0);
    return d || byJersey(a, b);
  });
}
/* 得点・ファウル記録時の自動出場を付けてよいか。
   出場中が5人未満のときだけ自動で入れ、5人以上いるときは勝手に増やさない
   （交代で入る選手は「出場」ボタンで明示的に付ける） */
function canAutoMarkPlayerIn(t, idx) {
  if (isOnCourt(t, idx)) return true; /* 既に出場中ならそのまま */
  return onCourtCount(t) < 5;
}
/* 出場済み人数の表示（表示のみ。記録はブロックしない） */
function participationStatusText(t) {
  var reg = registeredList(t);
  if (!reg.length) return '';
  var played = 0;
  reg.forEach(function (x) { if (playerHasPlayed(t, x.i)) played++; });
  return '出場済み ' + played + '人／登録 ' + reg.length + '人';
}

/* 記録タブの「説明」トグル：音声コマンド例などの説明文は初期状態では
   折りたたみ、選手行が最初の画面に入るようにする（ミニバス用と同じ仕様） */
var btnRecordHelp = document.getElementById('btnRecordHelp');
if (btnRecordHelp) {
  btnRecordHelp.addEventListener('click', function () {
    var box = document.getElementById('recordHelp');
    if (!box) return;
    var open = box.style.display !== 'none';
    box.style.display = open ? 'none' : '';
    btnRecordHelp.textContent = open ? '説明を表示 ▽' : '説明を閉じる △';
  });
}

/* 記録タブは両チームを左右に並べて表示する（チーム切替なし）。
   音声入力の対象チーム（voiceTeam）は、対象パネルの枠で示す */
function applyVoiceTarget() {
  var t = (typeof voiceTeam !== 'undefined' && voiceTeam === 'B') ? 'B' : 'A';
  var pa = document.querySelector('#recordPanels .panel-a');
  var pb = document.querySelector('#recordPanels .panel-b');
  if (pa) pa.classList.toggle('voice-target', t === 'A');
  if (pb) pb.classList.toggle('voice-target', t === 'B');
}

/* 記録タブで選んでいる選手（両チーム左右表示。選手カードをタップすると
   画面下のドックにその選手の得点・ファウル・出場ボタンが出る。
   ミニバス用と同じ操作感。チーム切替は無い） */
var selectedPlayer = null;   // { team: 'A'|'B', idx: 選手index } | null

/* ---------- 直前の記録（記録画面でその場で直す／取り消す） ---------- */
function lastFixItem() {
  var items = fixItems();
  return items.length ? items[items.length - 1] : null;
}
/* 直前の記録を記録画面でその場で直す（修正モーダルを共用） */
function editLastRecord() {
  var it = lastFixItem();
  if (it) openEdit(it);
}
/* 直前の記録を取り消す（「キャンセル」ボタン）。
   snapshot() を積むので「元に戻す」で戻せる */
function cancelLastRecord() {
  var it = lastFixItem();
  if (!it) return;
  snapshot();
  deleteFixItem(it);
  save(); renderFix(); renderRecord(); requestSheetRender();
}

/* 記録ドック（画面下に張り付く操作バー）の描画：
   上段＝直前の記録と「直す」「キャンセル」、
   下段＝選んだ選手の出場・得点（1・2・3点常時）・ファウルボタン
   （選手未選択時は案内文）。ミニバス用とそろえた見た目・操作 */
function renderRecordDock() {
  var dock = document.getElementById('recordDock');
  if (!dock) return;
  var last = lastFixItem();
  var lastHtml = '<div class="dock-last">' +
    '<span class="dock-last-text">' +
    (last ? '直前の記録：' + esc(qLabel(last.q) + ' ' + fixItemText(last)) : '直前の記録：まだありません') +
    '</span>' +
    '<button type="button" class="dock-fix" data-act="editlast"' + (last ? '' : ' disabled') + '>直す</button>' +
    '<button type="button" class="dock-cancel" data-act="cancellast"' + (last ? '' : ' disabled') + '>キャンセル</button>' +
    '</div>';
  var selHtml;
  var sel = selectedPlayer;
  var selPlayer = sel ? S.teams[sel.team].players[sel.idx] : null;
  if (!sel || !selPlayer || (selPlayer.no === '' && selPlayer.name === '')) {
    selectedPlayer = null;
    selHtml = '<div class="dock-hint">選手をタップすると、ここに得点・ファウルのボタンが出ます</div>';
  } else {
    var t = sel.team, i = sel.idx;
    var part = isOnCourt(t, i);
    selHtml = '<div class="dock-player dock-' + t.toLowerCase() + '">' +
      '<span class="dock-who"><span class="dock-team">' + esc(teamLabel(t)) + '</span>' +
      '<span class="dock-no">' + esc(selPlayer.no || '―') + '</span>' +
      '<span class="dock-name">' + esc(selPlayer.name || '（無名）') + '</span></span>' +
      '<span class="dock-btns">' +
      '<button type="button" class="play' + (part ? ' on' : '') + '" data-act="play" data-team="' + t + '" data-idx="' + i + '">' + (part ? '出場中' : '出場') + '</button>' +
      (playerHasPlayed(t, i)
        ? '<button type="button" class="dock-reset" data-act="resetplay" data-team="' + t + '" data-idx="' + i + '">未出場に戻す</button>'
        : '') +
      '<button type="button" class="pts" data-act="score" data-team="' + t + '" data-idx="' + i + '" data-pts="1">+1</button>' +
      '<button type="button" class="pts" data-act="score" data-team="' + t + '" data-idx="' + i + '" data-pts="2">+2</button>' +
      '<button type="button" class="pts" data-act="score" data-team="' + t + '" data-idx="' + i + '" data-pts="3">+3</button>' +
      '<button type="button" class="foul" data-act="foul" data-team="' + t + '" data-idx="' + i + '">F</button>' +
      '<button type="button" class="dock-close" data-act="deselect" aria-label="選択を解除">×</button>' +
      '</span></div>';
  }
  dock.innerHTML = lastHtml + selHtml;
}

/* 選手をコートに出す（出場中にする）。初めての出場なら、シートの
   Player in印として出場したクォーターも記録する（以後は消さない） */
function setOnCourt(team, idx, on) {
  var pr = S.participation[team][idx] || (S.participation[team][idx] = {});
  pr.on = !!on;
  if (on && !pr['in']) pr['in'] = S.quarter;
}
/* 出場／出場中の付け外し。交代で外してもシートのPlayer in印と名前は残る。
   出場中が既に5人いるときに新しい選手を出そうとしたら、誰と交代するか
   （外す選手）を選ぶ表示を出す。退場選手を戻すときは確認する */
function togglePlayerIn(team, idx) {
  if (isOnCourt(team, idx)) {
    snapshot();
    setOnCourt(team, idx, false);
    saveAndRenderRecordSheet();
    return;
  }
  if (!confirmOutPlayer(team, idx)) return;
  if (onCourtCount(team) >= 5) { openSubPicker(team, idx); return; }
  snapshot();
  setOnCourt(team, idx, true);
  saveAndRenderRecordSheet();
}

/* 間違えて出場にした選手を未出場に戻す（出場印・出場中・先発指定を消す）。
   得点・ファウルの記録がある選手は、記録と食い違うため戻せない
   （先に「修正」タブでその選手の記録を消す／付け替えること） */
function clearParticipation(team, idx) {
  var hasRecord = S.events.some(function (e) { return e.team === team && e.idx === idx; }) ||
    S.fouls.some(function (f) { return f.team === team && f.who === idx; });
  if (hasRecord) {
    alert(playerLabel(team, idx) + ' には得点・ファウルの記録があるため、未出場に戻せません。\n' +
      '先に「修正」タブで、その選手の記録を削除するか別の選手に付け替えてください。');
    return;
  }
  var p = S.teams[team].players[idx] || {};
  if (!confirm(playerLabel(team, idx) + ' を未出場に戻しますか？\n' +
      'シートの出場印（Player in）も消えます。' +
      (p.starter ? '\n先発の指定も外れます。' : ''))) return;
  snapshot();
  delete S.participation[team][idx];
  if (p.starter) p.starter = false;
  save(); renderRoster(); renderRecord(); requestSheetRender();
}

/* ---------- 交代相手の選択（出場中が5人のとき） ---------- */
var subPick = null;   // { team, idx: 入る選手 } | null
function openSubPicker(team, idx) {
  subPick = { team: team, idx: idx };
  document.getElementById('subModalTitle').textContent =
    playerLabel(team, idx) + ' と交代する選手';
  document.getElementById('subModalHint').textContent =
    '出場中の選手から、外す選手を選んでください。';
  document.getElementById('subModalList').innerHTML = onCourtList(team).map(function (x) {
    return '<button type="button" class="pick-item" data-sub-out="' + x.i + '">' +
      esc(playerLabel(team, x.i)) + ' を外す</button>';
  }).join('');
  document.getElementById('subModal').classList.remove('hidden');
}
function closeSubPicker() {
  subPick = null;
  document.getElementById('subModal').classList.add('hidden');
}
/* 交代の確定。outIdx が null なら誰も外さず出場だけ追加する（6人以上も可） */
function applySubstitution(outIdx) {
  if (!subPick) return;
  var team = subPick.team, idx = subPick.idx;
  snapshot();
  if (outIdx !== null && outIdx !== undefined) setOnCourt(team, outIdx, false);
  setOnCourt(team, idx, true);
  closeSubPicker();
  saveAndRenderRecordSheet();
}
document.getElementById('subModalList').addEventListener('click', function (e) {
  var b = e.target.closest('[data-sub-out]');
  if (b) applySubstitution(Number(b.dataset.subOut));
});
document.getElementById('subModalAdd').addEventListener('click', function () {
  applySubstitution(null);
});
document.getElementById('subModalCancel').addEventListener('click', closeSubPicker);

/* そのクォーターのチームファウル数（選手のファウルだけを数える。
   コーチ・ベンチのテクニカルとマンツーマンペナルティは数えない＝TOの決まり）。
   延長（OT/OT2/OT3）は第4Qの続きとして数え続けるので、Q4から
   その延長までの累計を返す（Q4表示のときはQ4分だけ） */
function teamFoulCount(t, q) {
  var ord = periodOrder(q);
  var n = 0;
  S.fouls.forEach(function (f) {
    if (f.team !== t || f.who === 'coach' || f.who === 'acoach') return;
    var fo = periodOrder(f.q);
    if (ord >= 4 ? (fo >= 4 && fo <= ord) : fo === ord) n++;
  });
  return n;
}
/* 記録タブ上部に、今のクォーターのチームファウル数を大きく出す */
function updateTfBar() {
  var el = document.getElementById('tfBar');
  if (!el) return;
  var qText = qLabel(S.quarter);
  el.innerHTML = TEAMS.map(function (t) {
    var name = S.teams[t].name || ('チーム' + t);
    return '<span class="tf-chip"><span class="tf-team">' + esc(name) + '</span>' +
      '<span class="tf-label">' + qText + ' チームファウル</span>' +
      '<span class="tf-num">' + teamFoulCount(t, S.quarter) + '</span></span>';
  }).join('');
}

/* 選手カード1枚分（背番号・名前・出場状態・ファウル数・バッジ）。
   タップで選択し、ドックに操作ボタンが出る（ミニバス用と同じ） */
function playerCardHtml(t, x) {
  var pl = x.p, i = x.i;
  var part = isOnCourt(t, i);
  var fc = playerFouls(t, i).length;
  var selected = selectedPlayer && selectedPlayer.team === t && selectedPlayer.idx === i;
  var status = part ? '<span class="pstatus in">出場中</span>'
    : (playerHasPlayed(t, i) ? '<span class="pstatus played">出場済み</span>' : '');
  return '<button type="button" class="player-card' +
    (selected ? ' selected' : '') + (part ? ' in playing' : '') +
    (fc >= 5 ? ' out' : (fc === 4 ? ' warn4' : '')) +
    '" data-act="select" data-team="' + t + '" data-idx="' + i + '">' +
    '<span class="pcard-main"><span class="pno">' + esc(pl.no || '―') + '</span>' +
    '<span class="pname-text">' + esc(pl.name || '（無名）') + '</span>' +
    (fc ? '<span class="foulcount">F' + fc + (fc >= 5 ? '（退場）' : '') + '</span>' : '') +
    '</span>' +
    '<span class="pcard-badges">' + status + recordBadgesHtml(t, i, fc) + '</span>' +
    '</button>';
}

/* チームパネル1つ分（見出し・スコア・タイムアウト/コーチF・選手カード一覧）。
   タイムアウトは前半2回・後半3回・延長の枠で数える（一般用固有） */
function teamPanelHtml(t, q) {
  var team = S.teams[t];
  var pool = timeoutPool(q);
  var poolLabel = pool === 'H1' ? '前半' : (pool === 'H2' ? '後半' : '延長');
  var poolQs = pool === 'H1' ? ['1', '2'] : (pool === 'H2' ? ['3', '4'] : OT_PERIODS);
  var chips = '';
  poolQs.forEach(function (pq) {
    ((S.timeouts[t] || {})[pq] || []).forEach(function (m, i) {
      chips += '<span class="chip">' + qLabel(pq) + ' ' + m + '分<b data-act="delto" data-team="' + t + '" data-q="' + pq + '" data-i="' + i + '">×</b></span>';
    });
  });
  var toUsed = timeoutPoolCount(t, q);
  var toFull = toUsed >= TIMEOUT_POOL_MAX[pool];
  var registered = recordCardList(t);
  var partStatus = participationStatusText(t);
  var cards = registered.length === 0
    ? '<p class="hint">「選手登録」タブで選手を登録してください。</p>'
    : '<div class="player-cards">' +
      registered.map(function (x) { return playerCardHtml(t, x); }).join('') + '</div>';
  return '<div class="team-panel panel-' + (t === 'A' ? 'a' : 'b') + '">' +
    '<header><h3><span class="panel-team">チーム' + t + (team.color ? '（' + esc(team.color) + '）' : '') + '</span>' +
    '<span class="panel-name">' + esc(team.name || '（未入力）') + '</span></h3>' +
    '<span class="score-now">' + totalScore(t) + '</span>' +
    '<span class="panel-btns">' +
    (toFull
      ? '<button type="button" class="to-btn" disabled title="' + poolLabel + 'のタイムアウトは使い切りました">タイムアウト済み</button>'
      : '<button type="button" class="to-btn" data-act="to" data-team="' + t + '">タイムアウト（' + poolLabel + ' あと' + (TIMEOUT_POOL_MAX[pool] - toUsed) + '）</button>') +
    '<button type="button" data-act="foul" data-team="' + t + '" data-who="coach">コーチF</button>' +
    '<button type="button" data-act="foul" data-team="' + t + '" data-who="acoach">AコーチF</button>' +
    '</span></header>' +
    '<div class="to-chips">' + (chips ? 'TO（' + poolLabel + '）: ' + chips : '') + '</div>' +
    (partStatus ? '<div class="part-status">' + esc(partStatus) + '</div>' : '') +
    cards + '</div>';
}

var quarterBtnEls = null; /* 静的なボタン群は一度だけ取得して使い回す */
function syncQuarterBtns() {
  if (!quarterBtnEls) quarterBtnEls = document.querySelectorAll('#quarterBtns button');
  quarterBtnEls.forEach(function (x) {
    x.classList.toggle('active', x.dataset.q === S.quarter);
  });
}
function renderRecord() {
  syncQuarterBtns();
  updateTfBar();
  /* 両チームを左右に並べて表示する（チーム切替なし） */
  document.getElementById('recordPanels').innerHTML = TEAMS.map(function (t) {
    return teamPanelHtml(t, S.quarter);
  }).join('');
  renderRecordDock();
  applyVoiceTarget();
  /* 再描画でDOMが作り直されるため、初回案内の強調を付け直す */
  if (guideStep > 0) applyGuideHighlight(false);
}

/* ---------- 得点・ファウルの追加（ボタン操作と音声入力で共用） ---------- */
function nextSeq() {
  if (typeof S.seqNext !== 'number' || S.seqNext < 1) S.seqNext = 1;
  return S.seqNext++;
}
/* 5ファウルで退場した選手への記録は公式ルールではあり得ないので確認する
   （警告のみ。訂正などの事情があれば「OK」でそのまま記録できる） */
function confirmOutPlayer(team, idx) {
  if (typeof idx !== 'number') return true;
  if (playerFouls(team, idx).length < 5) return true;
  var p = S.teams[team].players[idx] || {};
  return confirm((p.no ? p.no + '番 ' : '') + (p.name || 'この選手') +
    ' は5ファウルで退場しています。\nこのまま記録しますか？');
}
/* 得点・ファウルを記録した選手は出場扱いにする（Player in の印。
   既に出場マークがある場合は、最初に入ったクォーターを保つ）。
   ただし出場中が既に5人以上いるときは自動では増やさない（記録自体は入る） */
function markPlayerIn(team, idx) {
  if (!canAutoMarkPlayerIn(team, idx)) return;
  setOnCourt(team, idx, true);
}
function addScore(team, idx, pts) {
  if (!confirmOutPlayer(team, idx)) return false;
  snapshot();
  S.events.push({ team: team, idx: idx, no: S.teams[team].players[idx].no, pts: pts, q: S.quarter, seq: nextSeq() });
  markPlayerIn(team, idx);
  saveAndRenderRecordSheet();
  return true;
}
function addFoul(team, who, type) {
  if (typeof who === 'number' && !confirmOutPlayer(team, who)) return false;
  snapshot();
  S.fouls.push({ team: team, who: who, type: type, q: S.quarter, seq: nextSeq() });
  if (typeof who === 'number') markPlayerIn(team, who);
  saveAndRenderRecordSheet();
  return true;
}

/* 記録画面の操作（選手カード・パネル・ドック共通の委譲ハンドラ。
   ミニバス用とそろえた操作：カード選択→ドックのボタンで記録） */
function handleRecordAction(e) {
  var b = e.target.closest('[data-act]');
  if (!b || b.disabled) return;
  var act = b.dataset.act, t = b.dataset.team, q = S.quarter;
  if (act === 'select') {
    var si = Number(b.dataset.idx);
    /* 同じ選手をもう一度タップしたら選択を解除する */
    selectedPlayer = (selectedPlayer && selectedPlayer.team === t && selectedPlayer.idx === si)
      ? null : { team: t, idx: si };
    if (selectedPlayer) setVoiceTeam(t);
    renderRecord();
    if (selectedPlayer) guideNotify('select');
  } else if (act === 'deselect') {
    selectedPlayer = null;
    renderRecord();
  } else if (act === 'editlast') {
    editLastRecord();
  } else if (act === 'cancellast') {
    cancelLastRecord();
  } else if (act === 'score') {
    setVoiceTeam(t);
    if (addScore(t, Number(b.dataset.idx), Number(b.dataset.pts))) guideNotify('score');
  } else if (act === 'play') {
    setVoiceTeam(t);
    togglePlayerIn(t, Number(b.dataset.idx));
  } else if (act === 'resetplay') {
    clearParticipation(t, Number(b.dataset.idx));
  } else if (act === 'foul') {
    setVoiceTeam(t);
    foulTarget = { team: t, who: b.dataset.who !== undefined ? b.dataset.who : Number(b.dataset.idx) };
    openFoulModal();
  } else if (act === 'to') {
    setVoiceTeam(t);
    openToModal(t);
  } else if (act === 'delto') {
    var dq = b.dataset.q || q;
    snapshot();
    S.timeouts[t][dq].splice(Number(b.dataset.i), 1);
    if (S.toSeq && S.toSeq[t] && S.toSeq[t][dq]) S.toSeq[t][dq].splice(Number(b.dataset.i), 1);
    saveAndRenderRecordSheet();
  }
}
document.getElementById('recordPanels').addEventListener('click', handleRecordAction);
document.getElementById('recordDock').addEventListener('click', handleRecordAction);

/* ---------- ファウルピッカー ---------- */
var foulTarget = null;
var FOUL_TYPES_PLAYER = ['P', 'P1', 'P2', 'P3', 'U', 'U1', 'U2', 'T', 'T1', 'D'];
var FOUL_TYPES_COACH = ['C', 'C1', 'C2', 'B', 'B1', 'B2', 'M', 'M1'];
var FOUL_DESC_PLAYER = 'P＝パーソナル（通常のファウル）／U＝アンスポーツマンライク／T＝テクニカル／D＝ディスクォリファイイング（即退場）です。後ろの数字は、相手チームに与えるフリースローの本数です（数字なしはフリースローなし）。';
var FOUL_DESC_COACH = 'C＝コーチ自身のテクニカルファウル／B＝ベンチメンバーのテクニカルファウル／M＝マンツーマンペナルティ（U12・U15のみ）です。後ろの数字は、相手チームに与えるフリースローの本数です（数字なしはフリースローなし）。';
function setModalTeam(modalId, team) {
  var box = document.querySelector('#' + modalId + ' .modal-box');
  if (!box) return;
  box.classList.toggle('team-a', team === 'A');
  box.classList.toggle('team-b', team === 'B');
}
function openFoulModal() {
  var isCoach = typeof foulTarget.who === 'string';
  document.getElementById('foulModalTitle').textContent =
    'ファウルの種別（チーム' + foulTarget.team + ' / ' + qLabel(S.quarter) + '）';
  document.getElementById('foulDesc').textContent = isCoach ? FOUL_DESC_COACH : FOUL_DESC_PLAYER;
  var types = isCoach ? FOUL_TYPES_COACH : FOUL_TYPES_PLAYER;
  document.getElementById('foulTypeBtns').innerHTML = types.map(function (ty) {
    return '<button type="button" data-type="' + ty + '">' + ty + '</button>';
  }).join('');
  setModalTeam('foulModal', foulTarget.team);
  document.getElementById('foulModal').classList.remove('hidden');
  if (guideStep > 0) applyGuideHighlight(false);
}
document.getElementById('foulTypeBtns').addEventListener('click', function (e) {
  var b = e.target.closest('button[data-type]');
  if (!b || !foulTarget) return;
  var target = foulTarget;
  foulTarget = null;
  document.getElementById('foulModal').classList.add('hidden');
  if (addFoul(target.team, target.who, b.dataset.type) &&
      typeof target.who === 'number') guideNotify('foul');
});
document.getElementById('foulCancel').addEventListener('click', function () {
  foulTarget = null;
  document.getElementById('foulModal').classList.add('hidden');
  if (guideStep > 0) applyGuideHighlight(false);
});

/* ---------- タイムアウト ----------
   JBA TOマニュアルどおり、各Q・OTの「経過時間（分単位）」を枠に記録する。
   前半（Q1・Q2）で2回、後半（Q3・Q4）で3回、延長で3枠まで。 */
function timeoutTaken(team, q) {
  return timeoutPoolCount(team, q) >= TIMEOUT_POOL_MAX[timeoutPool(q)];
}
function addTimeout(team, minute) {
  if (timeoutTaken(team, S.quarter)) return false;
  var min = Number(minute);
  if (!isFinite(min) || min < 1) min = 1;
  snapshot();
  var arr = S.timeouts[team][S.quarter] || (S.timeouts[team][S.quarter] = []);
  arr.push(Math.floor(min));
  if (!S.toSeq) S.toSeq = { A: {}, B: {} };
  if (!S.toSeq[team]) S.toSeq[team] = {};
  var sarr = S.toSeq[team][S.quarter] || (S.toSeq[team][S.quarter] = []);
  sarr.push(nextSeq());
  saveAndRenderRecordSheet();
  return true;
}
/* タイムアウトの経過分ピッカー */
var toTarget = null;
function openToModal(team) {
  if (timeoutTaken(team, S.quarter)) return;
  toTarget = team;
  document.getElementById('toModalTitle').textContent =
    'タイムアウト（チーム' + team + ' / ' + qLabel(S.quarter) + '）の経過分';
  var maxMin = toMaxMin(S.quarter);
  var html = '';
  for (var mm = 1; mm <= maxMin; mm++) {
    html += '<button type="button" data-min="' + mm + '">' + mm + '分</button>';
  }
  document.getElementById('toMinutes').innerHTML = html;
  setModalTeam('toModal', team);
  document.getElementById('toModal').classList.remove('hidden');
  if (guideStep > 0) applyGuideHighlight(false);
}
function closeToModal() {
  toTarget = null;
  document.getElementById('toModal').classList.add('hidden');
}
document.getElementById('toMinutes').addEventListener('click', function (e) {
  var b = e.target.closest('[data-min]');
  if (!b || !toTarget) return;
  var team = toTarget;
  closeToModal();
  if (addTimeout(team, Number(b.dataset.min))) guideNotify('timeout');
});
document.getElementById('toCancel').addEventListener('click', function () {
  closeToModal();
  if (guideStep > 0) applyGuideHighlight(false);
});

/* ---------- 記録の修正 ----------
   得点・ファウル・タイムアウトを入力順（seq）に1つの一覧で表示し、
   行タップでその記録そのものを直接書き換える画面。
   seq は記録の入力順を示す通し番号で、得点/ファウルは各オブジェクトに、
   タイムアウトは S.toSeq（timeouts と同じ形の並行配列）に保持する。
   旧データ（seq 無し）は ensureSeq() が読み込み時に補完する。 */
function ensureSeq() {
  var changed = false;
  if (!S.toSeq) { S.toSeq = { A: {}, B: {} }; changed = true; }
  TEAMS.forEach(function (t) {
    if (!S.toSeq[t]) { S.toSeq[t] = {}; changed = true; }
    Object.keys(S.timeouts[t] || {}).forEach(function (q) {
      var arr = S.timeouts[t][q] || [];
      var sarr = S.toSeq[t][q] || (S.toSeq[t][q] = []);
      while (sarr.length < arr.length) { sarr.push(null); changed = true; }
      if (sarr.length > arr.length) { sarr.length = arr.length; changed = true; }
    });
  });
  var max = 0;
  function see(v) { if (typeof v === 'number' && v > max) max = v; }
  S.events.forEach(function (e) { see(e.seq); });
  S.fouls.forEach(function (f) { see(f.seq); });
  TEAMS.forEach(function (t) {
    Object.keys(S.toSeq[t]).forEach(function (q) { S.toSeq[t][q].forEach(see); });
  });
  var next = max + 1;
  /* 欠けている seq は、クォーター順 → 得点・ファウル・タイムアウトの順で補完する */
  PERIODS.forEach(function (q) {
    S.events.forEach(function (e) { if (e.q === q && typeof e.seq !== 'number') { e.seq = next++; changed = true; } });
    S.fouls.forEach(function (f) { if (f.q === q && typeof f.seq !== 'number') { f.seq = next++; changed = true; } });
    TEAMS.forEach(function (t) {
      var sarr = (S.toSeq[t] || {})[q] || [];
      for (var j = 0; j < sarr.length; j++) {
        if (typeof sarr[j] !== 'number') { sarr[j] = next++; changed = true; }
      }
    });
  });
  S.events.forEach(function (e) { if (typeof e.seq !== 'number') { e.seq = next++; changed = true; } });
  S.fouls.forEach(function (f) { if (typeof f.seq !== 'number') { f.seq = next++; changed = true; } });
  if (typeof S.seqNext !== 'number' || S.seqNext < next) { S.seqNext = next; changed = true; }
  if (changed) save();
}

function playerLabel(team, idx) {
  var p = S.teams[team].players[idx];
  if (!p) return '#―';
  return '#' + (p.no || '―') + (p.name ? ' ' + p.name : '');
}
/* 修正画面の1行分の説明文（クォーター表記は含まない。行のバッジと削除確認で別途付ける） */
function fixItemText(it) {
  if (it.kind === 'score') {
    var e = S.events[it.i];
    if (!e) return '';
    return teamLabel(e.team) + ' ' + playerLabel(e.team, e.idx) + ' ' + e.pts + '点';
  }
  if (it.kind === 'foul') {
    var f = S.fouls[it.i];
    if (!f) return '';
    var who = typeof f.who === 'number' ? playerLabel(f.team, f.who)
      : (f.who === 'coach' ? 'コーチ' : 'Aコーチ');
    return teamLabel(f.team) + ' ' + who + ' ファウル ' + f.type;
  }
  var tmin = ((S.timeouts[it.team] || {})[it.q] || [])[it.ai];
  return teamLabel(it.team) + ' タイムアウト' + (typeof tmin === 'number' ? ' ' + tmin + '分' : '');
}
/* 得点・ファウル・タイムアウトを横断した統合リスト（入力順） */
function fixItems() {
  var items = [];
  S.events.forEach(function (e, i) {
    items.push({ kind: 'score', i: i, team: e.team, q: e.q, ai: -1, seq: e.seq });
  });
  S.fouls.forEach(function (f, i) {
    items.push({ kind: 'foul', i: i, team: f.team, q: f.q, ai: -1, seq: f.seq });
  });
  TEAMS.forEach(function (t) {
    Object.keys(S.timeouts[t] || {}).forEach(function (q) {
      (S.timeouts[t][q] || []).forEach(function (m, j) {
        var s = (S.toSeq && S.toSeq[t] && S.toSeq[t][q]) ? S.toSeq[t][q][j] : null;
        items.push({ kind: 'to', i: -1, team: t, q: q, ai: j, seq: s });
      });
    });
  });
  items.sort(function (a, b) {
    var sa = typeof a.seq === 'number' ? a.seq : Number.MAX_SAFE_INTEGER;
    var sb = typeof b.seq === 'number' ? b.seq : Number.MAX_SAFE_INTEGER;
    return sa - sb;
  });
  return items;
}
function renderFix() {
  var root = document.getElementById('fixList');
  if (!root) return;
  var items = fixItems();
  if (!items.length) {
    root.innerHTML = '<p class="hint">まだ記録がありません。「記録」タブで得点やファウルを入力すると、ここに一覧が出て修正できるようになります。</p>';
    return;
  }
  root.innerHTML = items.map(function (it, pos) {
    var k = qKey(it.q);
    var cls = (k === '1' || k === '3') ? 'qred' : 'qblue';
    return '<button type="button" class="fix-item fix-' + String(it.team).toLowerCase() + '" data-kind="' + it.kind + '" data-i="' + it.i +
      '" data-team="' + it.team + '" data-q="' + esc(it.q) + '" data-ai="' + it.ai + '" data-pos="' + pos + '">' +
      '<span class="fix-drag">≡</span>' +
      '<span class="fix-q ' + cls + '">' + qLabel(it.q) + '</span>' +
      '<span class="fix-text">' + esc(fixItemText(it)) + '</span>' +
      '<span class="fix-arrow">›</span></button>';
  }).join('');
}
document.getElementById('fixList').addEventListener('click', function (e) {
  if (suppressFixClick) { suppressFixClick = false; return; }
  var b = e.target.closest('.fix-item');
  if (!b) return;
  openEdit({
    kind: b.dataset.kind,
    i: Number(b.dataset.i),
    team: b.dataset.team,
    q: b.dataset.q,
    ai: Number(b.dataset.ai)
  });
});

/* 修正画面のドラッグ並び替え：seq（入力順の通し番号）を新しい並びに振り直す。
   得点・ファウル・タイムアウトはすべて seq で一元的に並ぶので、これで全体の順番が変わる。 */
var suppressFixClick = false;
function moveFixItem(fromPos, toPos) {
  var items = fixItems();
  if (fromPos === toPos || fromPos < 0 || toPos < 0 || fromPos >= items.length || toPos >= items.length) return;
  var seqs = items.map(function (it) { return it.seq; });
  var moved = items.splice(fromPos, 1)[0];
  items.splice(toPos, 0, moved);
  items.forEach(function (it, k) {
    var s = seqs[k];
    if (it.kind === 'score') S.events[it.i].seq = s;
    else if (it.kind === 'foul') S.fouls[it.i].seq = s;
    else if (S.toSeq && S.toSeq[it.team] && S.toSeq[it.team][it.q]) S.toSeq[it.team][it.q][it.ai] = s;
  });
  save(); renderFix(); renderRecord(); requestSheetRender();
}
(function () {
  var list = document.getElementById('fixList');
  if (!list) return;
  var dragEl = null, startPos = -1, curPos = -1, startY = 0;
  function rows() { return Array.prototype.slice.call(list.querySelectorAll('.fix-item')); }
  function onMove(e) {
    if (!dragEl) return;
    var y = e.clientY;
    var rs = rows();
    var idx = rs.indexOf(dragEl);
    while (idx > 0) {
      var prev = rs[idx - 1];
      var pb = prev.getBoundingClientRect();
      if (y < pb.top + pb.height / 2) {
        list.insertBefore(dragEl, prev);
        startY -= prev.offsetHeight + 8;
        rs = rows(); idx = rs.indexOf(dragEl); curPos = idx;
      } else break;
    }
    rs = rows(); idx = rs.indexOf(dragEl);
    while (idx >= 0 && idx < rs.length - 1) {
      var next = rs[idx + 1];
      var nb = next.getBoundingClientRect();
      if (y > nb.top + nb.height / 2) {
        list.insertBefore(next, dragEl);
        startY += next.offsetHeight + 8;
        rs = rows(); idx = rs.indexOf(dragEl); curPos = idx;
      } else break;
    }
    dragEl.style.transform = 'translateY(' + (y - startY) + 'px)';
  }
  function cleanup() {
    document.removeEventListener('pointermove', onMove);
    document.removeEventListener('pointerup', onUp);
    document.removeEventListener('pointercancel', onCancel);
    if (dragEl) { dragEl.classList.remove('dragging'); dragEl.style.transform = ''; }
  }
  function onUp() {
    var f = startPos, t = curPos, el = dragEl;
    cleanup();
    dragEl = null;
    setTimeout(function () { suppressFixClick = false; }, 350);
    if (el && t !== f) moveFixItem(f, t);
  }
  function onCancel() {
    cleanup();
    dragEl = null;
    suppressFixClick = false;
    renderFix();
  }
  list.addEventListener('pointerdown', function (e) {
    var h = e.target.closest('.fix-drag');
    if (!h) return;
    var item = h.closest('.fix-item');
    if (!item) return;
    e.preventDefault();
    suppressFixClick = true;
    dragEl = item;
    startPos = curPos = Number(item.dataset.pos);
    startY = e.clientY;
    dragEl.classList.add('dragging');
    document.addEventListener('pointermove', onMove);
    document.addEventListener('pointerup', onUp);
    document.addEventListener('pointercancel', onCancel);
  });
})();

/* ---------- 修正モーダル ---------- */
var editTarget = null;
function quarterOptions(cur) {
  return PERIODS.map(function (q) {
    return '<option value="' + q + '"' + (String(cur) === q ? ' selected' : '') + '>' + qLabel(q) + '</option>';
  }).join('');
}
function playerOptions(team, curIdx) {
  return S.teams[team].players.map(function (p, i) {
    var label = '#' + (p.no || '―') + ' ' + (p.name || '（未登録）');
    return '<option value="' + i + '"' + (i === curIdx ? ' selected' : '') + '>' + esc(label) + '</option>';
  }).join('');
}
function fillEditFoulTypes(preferred) {
  var whoRaw = document.getElementById('efWho').value;
  var isCoach = (whoRaw === 'coach' || whoRaw === 'acoach');
  var types = isCoach ? FOUL_TYPES_COACH : FOUL_TYPES_PLAYER;
  var sel = document.getElementById('efType');
  var cur = preferred || sel.value;
  /* 選手⇔コーチの切替で種別がその区分に無い場合は、先頭の種別に合わせる */
  if (types.indexOf(cur) < 0) cur = types[0];
  sel.innerHTML = types.map(function (ty) {
    return '<option value="' + ty + '"' + (ty === cur ? ' selected' : '') + '>' + ty + '</option>';
  }).join('');
}
function openEdit(it) {
  /* 対象データが存在しない場合は何もしない */
  if (it.kind === 'score' && !S.events[it.i]) return;
  if (it.kind === 'foul' && !S.fouls[it.i]) return;
  if (it.kind === 'to' && ((S.timeouts[it.team] || {})[it.q] || [])[it.ai] === undefined) return;
  editTarget = it;
  document.getElementById('editDesc').textContent = qLabel(it.q) + ' ' + fixItemText(it);
  var fields = '';
  if (it.kind === 'score') {
    var e = S.events[it.i];
    var ptsOpts = [1, 2, 3].map(function (p) {
      return '<option value="' + p + '"' + (p === e.pts ? ' selected' : '') + '>' + p + '点</option>';
    }).join('');
    fields =
      '<label class="flabel">選手<select id="efPlayer">' + playerOptions(e.team, e.idx) + '</select></label>' +
      '<label class="flabel">点数<select id="efPts">' + ptsOpts + '</select></label>' +
      '<label class="flabel">クォーター<select id="efQ">' + quarterOptions(e.q) + '</select></label>';
  } else if (it.kind === 'foul') {
    var f = S.fouls[it.i];
    var whoOpts = playerOptions(f.team, typeof f.who === 'number' ? f.who : -1) +
      '<option value="coach"' + (f.who === 'coach' ? ' selected' : '') + '>コーチ</option>' +
      '<option value="acoach"' + (f.who === 'acoach' ? ' selected' : '') + '>Aコーチ</option>';
    fields =
      '<label class="flabel">選手・コーチ<select id="efWho">' + whoOpts + '</select></label>' +
      '<label class="flabel">ファウルの種別<select id="efType"></select></label>' +
      '<label class="flabel">クォーター<select id="efQ">' + quarterOptions(f.q) + '</select></label>';
  } else {
    var curMin = ((S.timeouts[it.team] || {})[it.q] || [])[it.ai];
    /* 経過分の選択肢は入力時ピッカーと揃える（通常Qはクォーター長まで、延長は5分まで）。
       既存値が上限を超えている場合に備え、その値までは選択肢を用意する */
    var maxMinE = Math.max(toMaxMin(it.q), curMin || 0);
    var minOpts = '';
    for (var mi = 1; mi <= maxMinE; mi++) {
      minOpts += '<option value="' + mi + '"' + (curMin === mi ? ' selected' : '') + '>' + mi + '分</option>';
    }
    fields =
      '<label class="flabel">経過分<select id="efMin">' + minOpts + '</select></label>' +
      '<label class="flabel">クォーター<select id="efQ">' + quarterOptions(it.q) + '</select></label>';
  }
  document.getElementById('editFields').innerHTML = fields;
  if (it.kind === 'foul') {
    fillEditFoulTypes(S.fouls[it.i].type);
    document.getElementById('efWho').addEventListener('change', function () { fillEditFoulTypes(null); });
  }
  document.getElementById('editModal').classList.remove('hidden');
}
function closeEdit() {
  editTarget = null;
  document.getElementById('editModal').classList.add('hidden');
}
function afterEdit() {
  closeEdit();
  save(); renderFix(); renderRecord(); requestSheetRender();
}
document.getElementById('editSave').addEventListener('click', function () {
  if (!editTarget) return;
  var t = editTarget;
  if (t.kind === 'score') {
    var e = S.events[t.i];
    if (!e) { closeEdit(); return; }
    var idx = Number(document.getElementById('efPlayer').value);
    snapshot();
    e.idx = idx;
    e.no = S.teams[e.team].players[idx].no;
    e.pts = Number(document.getElementById('efPts').value);
    e.q = document.getElementById('efQ').value;
  } else if (t.kind === 'foul') {
    var f = S.fouls[t.i];
    if (!f) { closeEdit(); return; }
    var whoRaw = document.getElementById('efWho').value;
    snapshot();
    f.who = (whoRaw === 'coach' || whoRaw === 'acoach') ? whoRaw : Number(whoRaw);
    f.type = document.getElementById('efType').value;
    f.q = document.getElementById('efQ').value;
  } else {
    var nq = document.getElementById('efQ').value;
    var nmin = Number(document.getElementById('efMin').value);
    /* 移動先クォーターの上限（通常Qはクォーター長、延長は5分）を超えないように丸める */
    nmin = Math.min(nmin, toMaxMin(nq));
    if (nq === t.q) {
      snapshot();
      S.timeouts[t.team][t.q][t.ai] = nmin;
    } else {
      /* 移動先の区分（前半／後半／延長）に空きがあるか確認する */
      var poolN = timeoutPool(nq);
      var cntN = timeoutPoolCount(t.team, nq);
      if (timeoutPool(t.q) !== poolN && cntN >= TIMEOUT_POOL_MAX[poolN]) {
        alert('その区分のタイムアウトは、すでに使い切っています。');
        return;
      }
      snapshot();
      var seq = (S.toSeq[t.team][t.q] || [])[t.ai];
      S.timeouts[t.team][t.q].splice(t.ai, 1);
      if (S.toSeq[t.team][t.q]) S.toSeq[t.team][t.q].splice(t.ai, 1);
      var arr = S.timeouts[t.team][nq] || (S.timeouts[t.team][nq] = []);
      arr.push(nmin);
      var sarr = S.toSeq[t.team][nq] || (S.toSeq[t.team][nq] = []);
      sarr.push(typeof seq === 'number' ? seq : nextSeq());
    }
  }
  afterEdit();
});
/* 記録1件の削除（修正モーダルと記録画面「キャンセル」で共用。snapshot は呼び出し側） */
function deleteFixItem(t) {
  if (t.kind === 'score') {
    S.events.splice(t.i, 1);
  } else if (t.kind === 'foul') {
    S.fouls.splice(t.i, 1);
  } else {
    S.timeouts[t.team][t.q].splice(t.ai, 1);
    if (S.toSeq[t.team] && S.toSeq[t.team][t.q]) S.toSeq[t.team][t.q].splice(t.ai, 1);
  }
}
document.getElementById('editDelete').addEventListener('click', function () {
  if (!editTarget) return;
  var t = editTarget;
  var text = qLabel(t.q) + ' ' + fixItemText(t);
  if (!confirm(text + ' を削除しますか？')) return;
  snapshot();
  deleteFixItem(t);
  afterEdit();
});
document.getElementById('editCancel').addEventListener('click', closeEdit);

/* ---------- スコアシート描画（canvas方式） ----------
   JBA公式様式（一般用）そのものの画像（form_image.js の base64）を全面に
   描き、その上に記録データを「ペイント」するように重ね描きする。
   座標は docs/OVERLAY_SPEC_GENERAL.md の実測値（基準キャンバス 3319x4291 px）。 */
var SHEET_W = 3319, SHEET_H = 4291;
var COL_RED = 'rgb(198,30,30)';    // 第1・第3クォーター
var COL_BLUE = 'rgb(28,38,140)';   // 第2・第4クォーター・延長（OT/OT2/OT3とも青）
var COL_BLACK = 'rgb(20,20,20)';
/* 右下スコア欄（Q1〜Q4・OT・最終スコア）の記入線中心xと、OT欄の中心y・記入線の半幅。
   合計・内訳・斜線で同じ幾何を使うためここに集約する（描画のたびに作り直さない） */
var SCORE_CELL_CX = { A: 2626, B: 3036 };
var OT_CELL_Y = 3700, OT_CELL_HALF_W = 121;

function qColorCanvas(q) {
  var k = qKey(q);
  return (k === '1' || k === '3') ? COL_RED : COL_BLUE;
}

/* 公式様式画像は、シートを初めて描くときまで読み込まない
   （3319x4291 のデコードで約54MB使うため、起動時には確保しない）。
   読み込み完了後に再描画する。保存・共有・印刷は ensureFormImage の
   完了を待ってから描くので、様式なしの画像が出ることはない。 */
var formImg = null, formImgLoaded = false, formImgState = 'idle'; /* idle|loading|loaded|error|none */
var formImgWaiters = [];
function ensureFormImage(cb) {
  if (formImgState === 'loaded' || formImgState === 'error' || formImgState === 'none') {
    if (cb) cb();
    return;
  }
  if (cb) formImgWaiters.push(cb);
  if (formImgState === 'loading') return;
  if (typeof window.FORM_IMAGE_B64 !== 'string' || !window.FORM_IMAGE_B64) {
    formImgState = 'none';
    formImgWaiters.splice(0).forEach(function (f) { f(); });
    return;
  }
  formImgState = 'loading';
  formImg = new Image();
  formImg.onload = function () {
    formImgLoaded = true; formImgState = 'loaded';
    drawSheetCanvas();
    formImgWaiters.splice(0).forEach(function (f) { f(); });
  };
  formImg.onerror = function () {
    formImgLoaded = false; formImgState = 'error';
    drawSheetCanvas();
    formImgWaiters.splice(0).forEach(function (f) { f(); });
  };
  formImg.src = 'data:image/png;base64,' + window.FORM_IMAGE_B64;
}
/* 保存・共有・印刷の入口：様式画像がまだなら読み込みを待ってから再実行する */
function waitFormImage(retry) {
  if (formImgState === 'loaded' || formImgState === 'error' || formImgState === 'none') return false;
  ensureFormImage(retry);
  return true;
}

function setFont(ctx, size, bold) {
  ctx.font = (bold ? 'bold ' : '') + size + 'px "Hiragino Kaku Gothic ProN", "Noto Sans JP", sans-serif';
}
function fitSize(ctx, s, baseSize, maxW, bold) {
  var size = baseSize;
  s = String(s);
  while (size > 16) {
    setFont(ctx, size, bold);
    if (ctx.measureText(s).width <= maxW) return size;
    size -= 2;
  }
  return size;
}
function textC(ctx, cx, cy, s, size, color, bold) {
  ctx.fillStyle = color || COL_BLACK;
  setFont(ctx, size, !!bold);
  ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
  ctx.fillText(String(s), cx, cy);
}
function textL(ctx, x, cy, s, size, color, bold) {
  ctx.fillStyle = color || COL_BLACK;
  setFont(ctx, size, !!bold);
  ctx.textAlign = 'left'; ctx.textBaseline = 'middle';
  ctx.fillText(String(s), x, cy);
}
function drawLine(ctx, x0, y0, x1, y1, color, w) {
  ctx.strokeStyle = color; ctx.lineWidth = w;
  ctx.beginPath(); ctx.moveTo(x0, y0); ctx.lineTo(x1, y1); ctx.stroke();
}
function ellipseOutline(ctx, cx, cy, rx, ry, color, w) {
  ctx.strokeStyle = color; ctx.lineWidth = w;
  ctx.beginPath(); ctx.ellipse(cx, cy, rx, ry, 0, 0, Math.PI * 2); ctx.stroke();
}
function ellipseFill(ctx, cx, cy, rx, ry, color) {
  ctx.fillStyle = color;
  ctx.beginPath(); ctx.ellipse(cx, cy, rx, ry, 0, 0, Math.PI * 2); ctx.fill();
}
/* ライセンス下3桁を1桁ずつ描く（ゼロ埋めして末尾3文字） */
function drawLicense(ctx, license, centersX, cy) {
  var s = trimStr(license);
  if (!s) return;
  var digits = ('000' + s).slice(-3);
  for (var k = 0; k < 3; k++) textC(ctx, centersX[k], cy, digits.charAt(k), 40, COL_BLACK, true);
}

function drawSheetCanvas() {
  ensureFormImage();
  var canvas = document.getElementById('sheetCanvas');
  if (!canvas) return;
  var ctx = canvas.getContext('2d');
  if (!ctx) return;
  var scale = canvas.width / SHEET_W;
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  /* 以後の座標はすべて 3319x4291 基準で指定する */
  ctx.setTransform(scale, 0, 0, scale, 0, 0);
  if (formImg && formImgLoaded) {
    ctx.drawImage(formImg, 0, 0, SHEET_W, SHEET_H);
  }

  var game = S.game, teams = S.teams, events = S.events;

  /* ---------- 幾何（docs/OVERLAY_SPEC_GENERAL.md の実測値） ---------- */
  var ROW_H = 65.667;
  var rowTop0 = { A: 749, B: 2455 };
  var coachTop = { A: 1931, B: 3637 };
  var acoachTop = { A: 1997, B: 3703 };
  var licCX = [152, 202, 252];
  var coachLicCX = [402, 452, 502];
  var foulX = [1039, 1141.5, 1244, 1346, 1449, 1551];
  var foulCX = [1090, 1193, 1295, 1398, 1500];
  var coachFoulX = [1244, 1346, 1449, 1551];
  var coachFoulCX = [1295, 1398, 1500];
  var blockNameY = { A: 390, B: 2095 };
  var tfOrigin = {
    A: { '1': [811, 497], '2': [1217, 497], '3': [811, 565], '4': [1217, 565] },
    B: { '1': [811, 2203], '2': [1217, 2203], '3': [811, 2271], '4': [1217, 2271] }
  };
  var tfBoxOff = [41.75, 119.25, 196.9, 271.6];
  var toColCX = [110, 170, 229.5];
  var toRowCY = {
    A: { H1: 528, H2: 590.5, OT: 651.5 },
    B: { H1: 2234, H2: 2297, OT: 2357.5 }
  };
  var RUN_TOP = 489, RUN_PITCH = 65.5, RUN_BOT = 3109;
  function runGX(g) { return 1653 + g * 410; }

  /* ---------- ヘッダー ---------- */
  if (game.tournament) {
    textL(ctx, 350, 208, game.tournament, fitSize(ctx, game.tournament, 44, 380, true), COL_BLACK, true);
  }
  /* 日付・時間は様式の下線の中心に合わせる（2026-12-01 再実測: 日付線 937–1243、時間線 1449–1755） */
  if (game.date) {
    var dp = String(game.date).split('-');
    var dateStr = dp.length === 3 ? Number(dp[0]) + '/' + Number(dp[1]) + '/' + Number(dp[2]) : game.date;
    textC(ctx, 1090, 208, dateStr, 38, COL_BLACK, true);
  }
  if (game.time) textC(ctx, 1602, 208, game.time, 38, COL_BLACK, true);
  if (game.gameNo) textL(ctx, 275, 302, game.gameNo, 42, COL_BLACK, true);
  if (game.venue) {
    textL(ctx, 950, 302, game.venue, fitSize(ctx, game.venue, 38, 720, true), COL_BLACK, true);
  }
  if (game.crewChief) {
    textC(ctx, 2730, 208, game.crewChief, fitSize(ctx, game.crewChief, 40, 1150, true), COL_BLACK, true);
  }
  /* 1st / 2nd アンパイア：右上ブロックのラベルの右の空きに描く */
  if (game.umpire) {
    textC(ctx, 2360, 300, game.umpire, fitSize(ctx, game.umpire, 36, 380, true), COL_BLACK, true);
  }
  if (game.umpire2) {
    textC(ctx, 3055, 300, game.umpire2, fitSize(ctx, game.umpire2, 36, 320, true), COL_BLACK, true);
  }
  /* チーム名：上部の Team A / Team B の線と、各ブロックの「チームA：」の線の両方に書く */
  if (teams.A.name) {
    textL(ctx, 390, 87, teams.A.name, fitSize(ctx, teams.A.name, 48, 1080, true), COL_BLACK, true);
    textL(ctx, 400, blockNameY.A, teams.A.name, fitSize(ctx, teams.A.name, 44, 1050, true), COL_BLACK, true);
  }
  if (teams.B.name) {
    textL(ctx, 2000, 87, teams.B.name, fitSize(ctx, teams.B.name, 48, 1080, true), COL_BLACK, true);
    textL(ctx, 400, blockNameY.B, teams.B.name, fitSize(ctx, teams.B.name, 44, 1050, true), COL_BLACK, true);
  }

  /* ---------- 得点集計 ---------- */
  var totals = { A: 0, B: 0 };
  var qpts = {};
  events.forEach(function (e) {
    totals[e.team] += e.pts;
    var key = e.team + '|' + qKey(e.q);
    qpts[key] = (qpts[key] || 0) + e.pts;
  });

  /* ファウルの選手別まとめは描画1回につき1度だけ作り、
     チームブロック・締め・太線で使い回す（従来は最大3回作り直していた） */
  var pfoulsByTeam = { A: foulsByWho('A'), B: foulsByWho('B') };
  /* ---------- チームブロック（選手・コーチ） ---------- */
  TEAMS.forEach(function (tt) {
    var team = teams[tt];
    var pfouls = pfoulsByTeam[tt];
    var part = S.participation[tt] || {};
    /* 先発5人（Player in の×を赤○で囲む対象）：
       選手登録で「先発」を指定した選手が1人でもいれば、その指定（最大5人）を
       そのまま使う。指定が無ければ従来の自動推定（第1Qから出場し、
       第1Qの最初の得点イベント順に早い5人）にフォールバックする */
    var starterSet = {};
    (function () {
      var designated = [];
      team.players.forEach(function (p, idx) { if (p && p.starter) designated.push(idx); });
      if (designated.length) {
        designated.slice(0, 5).forEach(function (idx) { starterSet[idx] = true; });
        return;
      }
      var cand = [];
      Object.keys(part).forEach(function (k) {
        var mk = part[k] && part[k]['in'];
        if (mk && (mk === '1' || mk === 'i')) cand.push(Number(k));
      });
      function firstQ1Seq(idx) {
        var best = Infinity;
        events.forEach(function (e) {
          if (e.team === tt && e.idx === idx && qKey(e.q) === '1' &&
              typeof e.seq === 'number' && e.seq < best) best = e.seq;
        });
        return best;
      }
      cand.sort(function (a2, b2) {
        var d = firstQ1Seq(a2) - firstQ1Seq(b2);
        return d !== 0 ? d : a2 - b2;
      });
      cand.slice(0, 5).forEach(function (idx) { starterSet[idx] = true; });
    })();
    team.players.forEach(function (p, idx) {
      var top = rowTop0[tt] + idx * ROW_H;
      var cy = top + ROW_H / 2;
      drawLicense(ctx, p.license, licCX, cy);
      if (p.name) {
        textL(ctx, 295, cy, p.name, fitSize(ctx, p.name, 40, 520, true), COL_BLACK, true);
      }
      if (p.no) {
        textC(ctx, 885, cy, p.no, 46, COL_BLACK, true);
      }
      /* Player in：出場したQの色で×印。先発は赤○で囲む（JBA TOマニュアル）。
         先発に指定した選手は、まだ出場マークが無くても第1Qの先発として
         ×＋赤○を描く（公式シートでは先発は試合開始時点で記入されるため。
         指定を外せば消える） */
      var marks = part[idx] || part[String(idx)] || {};
      var inMark = marks['in'] || (starterSet[idx] ? '1' : null);
      if (inMark) {
        var inQ = inMark;
        var inCol = (inQ === 'i') ? COL_BLACK : qColorCanvas(inQ);
        drawLine(ctx, 954, top + 13, 1022, top + ROW_H - 13, inCol, 6);
        drawLine(ctx, 954, top + ROW_H - 13, 1022, top + 13, inCol, 6);
        if (starterSet[idx]) {
          ellipseOutline(ctx, 988, cy, 41, 25, COL_RED, 5);
        }
      }
      var flist = (pfouls[idx] || []).slice(0, 5);
      flist.forEach(function (f, j) {
        textC(ctx, foulCX[j], cy, f.type, fitSize(ctx, f.type, 34, 95, true), qColorCanvas(f.q), true);
      });
    });
    /* コーチ・Aコーチ（ファウルは右端の3セルに時系列順） */
    [[team.coach, coachTop[tt], 'coach'], [team.acoach, acoachTop[tt], 'acoach']].forEach(function (ct) {
      var person = ct[0];
      var cy2 = ct[1] + ROW_H / 2;
      drawLicense(ctx, person.license, coachLicCX, cy2);
      if (person.name) {
        textL(ctx, 545, cy2, person.name, fitSize(ctx, person.name, 40, 680, true), COL_BLACK, true);
      }
      var cflist = (pfouls[ct[2]] || []).slice(0, 3);
      cflist.forEach(function (f, j) {
        textC(ctx, coachFoulCX[j], cy2, f.type, fitSize(ctx, f.type, 34, 95, true), qColorCanvas(f.q), true);
      });
    });
  });

  /* ---------- タイムアウト（区分ごとに、取った順に枠へ経過分を記入） ---------- */
  TEAMS.forEach(function (tt) {
    TIMEOUT_POOLS.forEach(function (pool) {
      var entries = [];
      Object.keys(S.timeouts[tt] || {}).forEach(function (qq) {
        if (timeoutPool(qq) !== pool) return;
        (S.timeouts[tt][qq] || []).forEach(function (m, i2) {
          var sq = (S.toSeq && S.toSeq[tt] && S.toSeq[tt][qq]) ? S.toSeq[tt][qq][i2] : null;
          entries.push({ seq: typeof sq === 'number' ? sq : 0, minute: m, q: qq });
        });
      });
      entries.sort(function (a, b) { return a.seq - b.seq; });
      var maxBoxes = TIMEOUT_POOL_MAX[pool];
      entries.slice(0, maxBoxes).forEach(function (en, k) {
        var cx = toColCX[k], cy = toRowCY[tt][pool];
        textC(ctx, cx, cy, String(en.minute), 38, qColorCanvas(en.q), true);
      });
    });
  });

  /* ---------- チームファウル（印刷済みの数字の上に × ） ---------- */
  TEAMS.forEach(function (tt) {
    var counts = {};
    S.fouls.forEach(function (f) {
      /* コーチ・ベンチのテクニカル（C/B）とマンツーマンペナルティ（M）は
         チームファウルに数えない（TOの決まり）。数えるのは選手のファウルだけ。
         延長のファウルは第4Qの続きとしてQ4の枠に数える */
      if (f.team === tt && f.who !== 'coach' && f.who !== 'acoach') {
        var kk = isOT(f.q) ? '4' : qKey(f.q);
        counts[kk] = (counts[kk] || 0) + 1;
      }
    });
    Object.keys(counts).forEach(function (qq) {
      var org = tfOrigin[tt][qq];
      if (!org) return;
      var n = Math.min(counts[qq], 4);
      for (var k2 = 0; k2 < n; k2++) {
        var cx = org[0] + tfBoxOff[k2], cy = org[1] + 31.5;
        var col = qColorCanvas(qq);
        drawLine(ctx, cx - 23, cy - 20, cx + 23, cy + 20, col, 6);
        drawLine(ctx, cx - 23, cy + 20, cx + 23, cy - 20, col, 6);
      }
    });
  });

  /* ---------- ランニングスコア ---------- */
  var lastOfQuarter = {};
  var lastEventIdx = {};
  events.forEach(function (e, idx) {
    lastOfQuarter[e.team + '|' + qKey(e.q)] = idx;
    lastEventIdx[e.team] = idx;
  });
  var runTot = { A: 0, B: 0 };
  events.forEach(function (e, idx) {
    var tt = e.team;
    runTot[tt] += e.pts;
    var tot = runTot[tt];
    var g = Math.floor((tot - 1) / 40);
    if (g > 3) return; /* 160点超は様式に欄なし */
    var r = (tot - 1) % 40;
    var gx = runGX(g);
    var top = RUN_TOP + r * RUN_PITCH;
    var cy = top + RUN_PITCH / 2;
    var col = qColorCanvas(e.q);
    var markCX = tt === 'A' ? gx + 51 : gx + 358.75;
    var numX0 = tt === 'A' ? gx + 102.5 : gx + 205;
    var numX1 = tt === 'A' ? gx + 205 : gx + 307.5;
    var numCX = (numX0 + numX1) / 2;
    if (e.no) {
      textC(ctx, markCX, cy, e.no, 36, col, true);
    }
    if (e.pts === 3) {
      ellipseOutline(ctx, markCX, cy, 42, 24, col, 5);
    }
    if (e.pts === 1) {
      ellipseFill(ctx, numCX, cy, 24, 24, col);
    } else {
      drawLine(ctx, numX0 + 8, cy + 24, numX1 - 8, cy - 24, col, 7);
    }
    var isQEnd = lastOfQuarter[tt + '|' + qKey(e.q)] === idx;
    var isFinal = !!game.finished && lastEventIdx[tt] === idx;
    if (isQEnd || isFinal) {
      /* 最終得点の○は濃色（黒）。記入例4.9.6/4.9.7でも黒 */
      ellipseOutline(ctx, numCX, cy, 44, 25, isFinal ? COL_BLACK : col, isFinal ? 8 : 5);
      /* Q終了は太い横線1本。試合終了の二重線は締め処理で引く */
      if (isQEnd && !isFinal) {
        var pairX0 = tt === 'A' ? gx : gx + 205;
        var pairX1 = tt === 'A' ? gx + 205 : gx + 410;
        drawLine(ctx, pairX0, top + RUN_PITCH - 9, pairX1, top + RUN_PITCH - 9, col, 6);
      }
    }
  });

  /* ---------- クォーター別スコア・最終スコア ---------- */
  var qLineY = { '1': 3240, '2': 3371, '3': 3502, '4': 3633.5 };
  /* 試合が進んだ最も後のクォーター（1〜4、延長=5）を求める。
     現在のクォーター選択・得点・ファウル・タイムアウト・出場記録の
     どれかでそのQまで進んでいれば、得点が無くても「0 - 0」と描く
     （描かないと様式の「-」だけが残ってしまう）。試合終了時は
     第4Qまで進んだものとして扱う。まだ始まっていないQは描かない */
  var reachedKey = periodOrder(S.quarter) || 1;
  function noteReached(q) {
    var k = periodOrder(q);
    if (k > reachedKey) reachedKey = k;
  }
  events.forEach(function (e) { noteReached(e.q); });
  S.fouls.forEach(function (f) { noteReached(f.q); });
  TEAMS.forEach(function (tt) {
    Object.keys((S.timeouts || {})[tt] || {}).forEach(function (q) {
      if (((S.timeouts[tt][q] || []).length) > 0) noteReached(q);
    });
    Object.keys((S.participation || {})[tt] || {}).forEach(function (idx) {
      var pr = S.participation[tt][idx];
      if (pr && pr['in']) noteReached(pr['in']);
    });
  });
  if (game.finished && reachedKey < 4) reachedKey = 4;
  ['1', '2', '3', '4'].forEach(function (qq) {
    if (Number(qq) > reachedKey) return;
    var a = qpts['A|' + qq] || 0;
    var b = qpts['B|' + qq] || 0;
    textC(ctx, SCORE_CELL_CX.A, qLineY[qq] - 30, String(a), 46, qColorCanvas(qq), true);
    textC(ctx, SCORE_CELL_CX.B, qLineY[qq] - 30, String(b), 46, qColorCanvas(qq), true);
  });
  if (reachedKey >= 5) {
    /* 様式のOT欄には延長の合計を入れる（OT+OT2+OT3）。
       延長2回以上では欄を左右に割り、左に合計、右に各延長の内訳を
       縦に小さく書く。延長1回だけなら内訳は書かず、合計を中央に書く */
    var otCount = reachedKey - 4; /* 延長回数 1〜3 */
    var showBreakdown = otCount >= 2;
    TEAMS.forEach(function (tt) {
      var cx = SCORE_CELL_CX[tt];
      var otTot = 0;
      for (var oi = 0; oi < otCount; oi++) otTot += qpts[tt + '|' + (5 + oi)] || 0;
      textC(ctx, showBreakdown ? cx - 34 : cx, OT_CELL_Y,
        String(otTot), 46, COL_BLUE, true);
      if (!showBreakdown) return;
      /* 内訳はOT欄の中心に対して上下対称に並べる（2回: ±26 / 3回: -52,0,+52） */
      var y0 = OT_CELL_Y - (otCount - 1) * 26;
      for (var oj = 0; oj < otCount; oj++) {
        textC(ctx, cx + 77, y0 + oj * 52,
          String(qpts[tt + '|' + (5 + oj)] || 0), 30, COL_BLUE, true);
      }
    });
  }
  /* 延長を行わなかったときは、OTのスコア欄に斜線を引く（JBA TOマニュアル） */
  if (game.finished && reachedKey < 5) {
    TEAMS.forEach(function (tt) {
      var cx = SCORE_CELL_CX[tt];
      drawLine(ctx, cx - OT_CELL_HALF_W, OT_CELL_Y + 32,
        cx + OT_CELL_HALF_W, OT_CELL_Y - 32, COL_BLACK, 5);
    });
  }
  /* ---------- 左下：TO欄と審判サイン欄（入力された名前だけを様式の線の上に描く） ---------- */
  if (game.scorer) {
    textC(ctx, 1090, 3794, game.scorer, fitSize(ctx, game.scorer, 36, 680, true), COL_BLACK, true);
  }
  if (game.aScorer) {
    textC(ctx, 1090, 3857, game.aScorer, fitSize(ctx, game.aScorer, 36, 680, true), COL_BLACK, true);
  }
  if (game.timer) {
    textC(ctx, 1090, 3919, game.timer, fitSize(ctx, game.timer, 36, 680, true), COL_BLACK, true);
  }
  if (game.shotClock) {
    textC(ctx, 1090, 3981, game.shotClock, fitSize(ctx, game.shotClock, 36, 680, true), COL_BLACK, true);
  }
  if (game.crewChief) {
    textC(ctx, 913, 4081, game.crewChief, fitSize(ctx, game.crewChief, 38, 1000, true), COL_BLACK, true);
  }
  if (game.umpire) {
    textC(ctx, 595, 4167, game.umpire, fitSize(ctx, game.umpire, 36, 460, true), COL_BLACK, true);
  }
  if (game.umpire2) {
    textC(ctx, 1360, 4167, game.umpire2, fitSize(ctx, game.umpire2, 36, 420, true), COL_BLACK, true);
  }
  if (totals.A > 0 || totals.B > 0 || game.finished) {
    textC(ctx, SCORE_CELL_CX.A, 3858, String(totals.A), 110, COL_BLACK, true);
    textC(ctx, SCORE_CELL_CX.B, 3858, String(totals.B), 110, COL_BLACK, true);
  }
  if (game.finished) {
    var winner = totals.A > totals.B ? teams.A.name : (totals.B > totals.A ? teams.B.name : '');
    if (winner) {
      textL(ctx, 2250, 4033, winner, fitSize(ctx, winner, 48, 1000, true), COL_BLACK, true);
    }
  }
  if (game.endTime) {
    textL(ctx, 2250, 4189, game.endTime, 44, COL_BLACK, true);
  }

  /* ---------- 未登録の選手行の締め（試合前から） ----------
     公式の作法：最後の登録選手の次の行に、ライセンス〜Player in を
     横線で消し、空行が複数あればファウル欄に達してから斜線を
     最下行まで引いて、後から選手を追記できないようにする。
     登録選手の間に空行がある場合も、その行を横線で消す */
  TEAMS.forEach(function (tt) {
    var teamE = teams[tt];
    var rosterSizeE = teamE.players.length;
    var nRegE = lastRegisteredCount(teamE.players);
    if (nRegE <= 0) return;
    for (var ei = 0; ei < nRegE; ei++) {
      var ep = teamE.players[ei];
      if (trimStr(ep.name) === '' && trimStr(ep.no) === '' && trimStr(ep.license) === '') {
        var ecy = rowTop0[tt] + ei * ROW_H + ROW_H / 2;
        drawLine(ctx, 131, ecy, 1035, ecy, COL_BLACK, 5);
      }
    }
    if (nRegE < rosterSizeE) {
      var uy0 = rowTop0[tt] + nRegE * ROW_H;
      var ucy = uy0 + ROW_H / 2;
      drawLine(ctx, 131, ucy, 1035, ucy, COL_BLACK, 5);
      if (nRegE + 1 < rosterSizeE) {
        drawLine(ctx, 1039, ucy, 1547, rowTop0[tt] + rosterSizeE * ROW_H - 4, COL_BLACK, 5);
      }
    }
  });

  /* ---------- 締めの線（試合終了時のみ） ---------- */
  if (game.finished) {
    var scoredSet = {};
    events.forEach(function (e) { scoredSet[e.team + '|' + e.idx] = true; });
    TEAMS.forEach(function (tt) {
      var team = teams[tt];
      var nReg = lastRegisteredCount(team.players);
      var pfoulsC = pfoulsByTeam[tt];
      /* 2. 選手ファウル欄：記録済みファウルの次のセルから右端まで横線。
         一度も出場しなかった登録選手も Player in 欄は空欄のままで、
         横線はファウル欄だけに引く（公式記入例：試合不出場は空白） */
      for (var ii = 0; ii < nReg; ii++) {
        var cntF = Math.min((pfoulsC[ii] || []).length, 5);
        var cyF = rowTop0[tt] + ii * ROW_H + ROW_H / 2;
        var partI = (S.participation[tt] || {})[ii] || (S.participation[tt] || {})[String(ii)] || {};
        var played = !!partI['in'] || !!team.players[ii].starter || cntF > 0 ||
          !!scoredSet[tt + '|' + ii];
        if (!played) {
          drawLine(ctx, foulX[0] + 4, cyF, 1547, cyF, COL_BLACK, 5);
        } else if (cntF < 5) {
          drawLine(ctx, foulX[cntF] + 4, cyF, 1547, cyF, COL_BLACK, 5);
        }
      }
      /* 4. コーチ・Aコーチ行のファウルセル：次のセルから右端まで横線 */
      [[coachTop[tt], 'coach'], [acoachTop[tt], 'acoach']].forEach(function (ctC) {
        var cntC = Math.min((pfoulsC[ctC[1]] || []).length, 3);
        if (cntC < 3) {
          drawLine(ctx, coachFoulX[cntC] + 4, ctC[0] + ROW_H / 2, 1547, ctC[0] + ROW_H / 2, COL_BLACK, 5);
        }
      });
      /* 5. タイムアウト：使わなかった枠に横線2本 */
      TIMEOUT_POOLS.forEach(function (pool) {
        var used = timeoutPoolCount(tt, pool === 'H1' ? '1' : (pool === 'H2' ? '3' : 'OT'));
        var maxBoxes = TIMEOUT_POOL_MAX[pool];
        for (var kb = used; kb < maxBoxes; kb++) {
          var cxT = toColCX[kb], cyT = toRowCY[tt][pool];
          drawLine(ctx, cxT - 20, cyT - 9, cxT + 20, cyT - 9, COL_BLACK, 4);
          drawLine(ctx, cxT - 20, cyT + 9, cxT + 20, cyT + 9, COL_BLACK, 4);
        }
      });
      /* 6. チームファウル：使わなかった数字の枠に横線2本（濃色） */
      var tfCounts = {};
      S.fouls.forEach(function (f) {
        if (f.team === tt && f.who !== 'coach' && f.who !== 'acoach') {
          var kk3 = isOT(f.q) ? '4' : qKey(f.q); /* 延長はQ4の続き */
          tfCounts[kk3] = (tfCounts[kk3] || 0) + 1;
        }
      });
      ['1', '2', '3', '4'].forEach(function (qq) {
        var org = tfOrigin[tt][qq];
        var usedN = Math.min(tfCounts[qq] || 0, 4);
        for (var k3 = usedN; k3 < 4; k3++) {
          var cxF = org[0] + tfBoxOff[k3];
          drawLine(ctx, cxF - 26, org[1] + 21, cxF + 26, org[1] + 21, COL_BLACK, 4);
          drawLine(ctx, cxF - 26, org[1] + 42, cxF + 26, org[1] + 42, COL_BLACK, 4);
        }
      });
    });
    /* 7. ランニングスコアの締め（JBA TOマニュアル 4.8・記入例4.9.6/4.9.7）：
       最終得点（と得点した選手番号）の下に太い横線を2本引き、
       その下の未使用の欄は太い斜線（＼）で消す。
       斜線は選手番号欄＋数字欄の2セル幅を通し、最終得点の直下の
       左端からグループ下端の右端まで引く。斜線を引くのは未使用数字が
       始まるグループだけで、それより後のグループは空欄のまま
       （記入例：87-85・92-90とも121-160の欄は空欄）。
       数字の列だけに引くと幅が狭く、ほぼ縦線に見えてしまう */
    TEAMS.forEach(function (tt) {
      var tot = totals[tt];
      var cap = Math.min(tot, 160);
      /* そのチームの2セル（選手番号欄＋数字欄）の左右端 */
      function pairX(g) {
        var gx = runGX(g);
        return tt === 'A' ? [gx, gx + 205] : [gx + 205, gx + 410];
      }
      if (cap > 0) {
        var gF = Math.floor((cap - 1) / 40);
        var rF = (cap - 1) % 40;
        var pxF = pairX(gF);
        var yLine1 = RUN_TOP + (rF + 1) * RUN_PITCH - 6;
        drawLine(ctx, pxF[0], yLine1, pxF[1], yLine1, COL_BLACK, 8);
        drawLine(ctx, pxF[0], yLine1 + 15, pxF[1], yLine1 + 15, COL_BLACK, 8);
      }
      /* 未使用数字が始まるグループだけに斜線を引く（160点到達時は無し） */
      if (cap < 160) {
        var g2 = Math.floor(cap / 40);
        var firstUnusedRow = cap % 40;
        var px2 = pairX(g2);
        var y0T = RUN_TOP + firstUnusedRow * RUN_PITCH;
        drawLine(ctx, px2[0] + 3, y0T + 3, px2[1] - 3, RUN_BOT - 3, COL_BLACK, 7);
      }
    });
  }

  /* ---------- ファウルの太線（JBA TOマニュアル） ----------
     第2Q終了時（前半最後のファウルの後）と試合終了時（最後のファウルの後）に、
     使用した枠と未使用の枠の間へ濃色（黒）で太線を引く。 */
  var pastHalf = game.finished || periodOrder(S.quarter) >= 3;
  if (pastHalf) {
    TEAMS.forEach(function (tt) {
      var team = teams[tt];
      var nRegT = lastRegisteredCount(team.players);
      var pfoulsT = pfoulsByTeam[tt];
      /* 使用した枠と未使用の枠の間に濃色の太線を引く：
         第2Q終了時は前半最後のファウルの後、試合終了時は最後のファウルの後 */
      function thickAfter(fl, top, bounds, mode) {
        if (!fl || !fl.length) return;
        var last = -1;
        fl.forEach(function (f, j) {
          var kk = qKey(f.q);
          if (mode === 'ALL' || kk === '1' || kk === '2') last = j;
        });
        if (last < 0) return;
        var bx = bounds[last + 1];
        if (bx === undefined) return;
        drawLine(ctx, bx, top + 2, bx, top + ROW_H - 2, COL_BLACK, 9);
      }
      for (var iiT = 0; iiT < nRegT; iiT++) {
        var topT = rowTop0[tt] + iiT * ROW_H;
        if (pastHalf) thickAfter(pfoulsT[iiT], topT, foulX, 'H1');
        if (game.finished) thickAfter(pfoulsT[iiT], topT, foulX, 'ALL');
      }
      if (pastHalf) {
        thickAfter(pfoulsT.coach, coachTop[tt], coachFoulX, 'H1');
        thickAfter(pfoulsT.acoach, acoachTop[tt], coachFoulX, 'H1');
      }
      if (game.finished) {
        thickAfter(pfoulsT.coach, coachTop[tt], coachFoulX, 'ALL');
        thickAfter(pfoulsT.acoach, acoachTop[tt], coachFoulX, 'ALL');
      }
    });
  }

  ctx.setTransform(1, 0, 0, 1, 0, 0);

  /* タブレット幅では記録タブの横にスコアシートを同時表示する（プレビュー用canvasへ複写）。
     プレビューが見えていないときは複写しない（全面コピーは重い）。
     プレビュー用canvasは表示幅に合わせた 1/3 解像度（index.html）へ縮小複写する。 */
  if (sheetPreviewVisible()) {
    var pv = document.getElementById('sheetPreview');
    if (pv) {
      var pctx = pv.getContext('2d');
      if (pctx) { pctx.setTransform(1, 0, 0, 1, 0, 0); pctx.drawImage(canvas, 0, 0, pv.width, pv.height); }
    }
  }
}

/* シートが見えているか（シートタブ、またはタブレット幅の記録タブ横プレビュー）。
   見えていない間の編集では全面描画（3319x4291）をせず、dirty だけ付けて
   表示されたときに1回描く。保存・共有・印刷は drawSheetCanvas を直接呼ぶ。 */
var sheetDirty = true;
function sheetPreviewVisible() {
  var rec = document.getElementById('tab-record');
  return !!(rec && rec.classList.contains('active') &&
    window.matchMedia && window.matchMedia('(min-width: 820px)').matches);
}
function sheetVisible() {
  var sheet = document.getElementById('tab-sheet');
  return !!((sheet && sheet.classList.contains('active')) || sheetPreviewVisible());
}
function renderSheet() {
  sheetDirty = false;
  drawSheetCanvas();
}
function requestSheetRender() {
  if (sheetVisible()) renderSheet();
  else sheetDirty = true;
}

/* ---------- 印刷 ----------
   印刷専用ビュー（#printRoot の img）に canvas の画像を A4 いっぱいに
   配置してから、既存の AndroidPrint ブリッジ（なければブラウザ印刷）を呼ぶ。 */
function doPrint() {
  if (waitFormImage(doPrint)) return;
  drawSheetCanvas();
  var canvas = document.getElementById('sheetCanvas');
  var img = document.getElementById('printImg');
  function go() {
    if (window.AndroidPrint && typeof window.AndroidPrint.printSheet === 'function') {
      window.AndroidPrint.printSheet();
    } else {
      window.print();
    }
  }
  if (!canvas || !img) { go(); return; }
  var url;
  try { url = canvas.toDataURL('image/png'); } catch (e) { go(); return; }
  if (img.getAttribute('src') === url) { go(); return; }
  var called = false;
  var timer = setTimeout(function () {
    if (!called) { called = true; go(); }
  }, 800);
  img.onload = function () {
    if (!called) { called = true; clearTimeout(timer); go(); }
  };
  img.src = url;
}


/* ---------- 処理中表示と二度押し防止（共通） ----------
   保存・共有、OCR読み取り、バックアップ、購入・復元、更新確認など、
   数秒かかる操作は、反応が無いと二度押しして処理が重なり失敗する
   ことがあった。押した直後に押したボタンを「⏳ 処理中…」にし、
   同種のボタン全部を無効化する。完了・失敗で元に戻す。
   beginBusyAction(key, 押したボタン, 無効化するボタン一覧) は
   終了用の関数を返し、処理中にもう一度呼ばれたら null を返す */
var busyActions = {};
var pendingSaveDone = null; /* ブリッジ保存の結果通知で呼ぶ終了関数 */
function beginBusyAction(key, btn, buttons) {
  if (busyActions[key]) return null;
  busyActions[key] = true;
  buttons = (buttons || []).filter(function (b) { return !!b; });
  var original = btn ? btn.textContent : '';
  var wasDisabled = buttons.map(function (b) { return b.disabled; });
  buttons.forEach(function (b) { b.disabled = true; });
  if (btn) {
    btn.textContent = '⏳ 処理中…';
    btn.setAttribute('aria-busy', 'true');
  }
  var finished = false;
  /* 安全網：結果通知が万一来なくても、ボタンが無効のまま固まらない。
     保存先選択や購入画面の表示中はそもそも押せないので、60秒で
     戻しても二度押しにはならない（戻った直後に結果通知が来る） */
  var timer = setTimeout(function () { finishBusyAction(); }, 60000);
  function finishBusyAction() {
    if (finished) return;
    finished = true;
    clearTimeout(timer);
    delete busyActions[key];
    if (pendingSaveDone === finishBusyAction) pendingSaveDone = null;
    buttons.forEach(function (b, i) { b.disabled = wasDisabled[i]; });
    if (btn) {
      btn.textContent = original;
      btn.removeAttribute('aria-busy');
    }
  }
  return finishBusyAction;
}
function byIds(ids) {
  return ids.map(function (id) { return document.getElementById(id); });
}
/* シート保存・共有用（ボタンは data-act で拾う） */
function sheetActionButtons() {
  return Array.prototype.slice.call(
    document.querySelectorAll('#tab-sheet button[data-act]'));
}
function beginSheetAction(btn) {
  return beginBusyAction('sheet', btn, sheetActionButtons());
}
/* Android 側（SaveBridge）からの保存結果の通知先。
   成否と失敗理由を残し、処理中表示を終わらせる
   （表示自体は Android 側の Toast が担う） */
window.onSaveResult = function (ok, reason) {
  window.__lastSaveResult = { ok: !!ok, reason: reason || '' };
  var done = pendingSaveDone;
  pendingSaveDone = null;
  if (done) done();
};

/* ---------- ファイル保存・共有の共通処理 ----------
   Android アプリ内ではブリッジ（AndroidSave / AndroidShare）へ渡す。
   シート画像・PDFは1〜2MBあるため、base64 を一度に渡さず
   192KBずつ分割して送り、Android側の一時ファイルへ書きためる
   （大きな文字列の一括受け渡しや、保存先選択中に画面が作り直されて
   保持中のデータが消える経路で「保存に失敗しました」になるのを防ぐ）。
   分割送信に対応していない旧ブリッジでは従来の一括送信に落とす。
   ブリッジが無い環境（PC ブラウザ等）では Blob + ダウンロードリンク。
   失敗したら理由つきで onError を呼ぶ（黙って別の動作にしない） */
function androidSaveAvailable() {
  return !!(window.AndroidSave && typeof window.AndroidSave.saveFile === 'function');
}
function blobToBase64(blob, cb) {
  var reader = new FileReader();
  reader.onload = function () {
    var str = String(reader.result || '');
    var i = str.indexOf(',');
    cb(i >= 0 ? str.slice(i + 1) : str);
  };
  reader.onerror = function () { cb(null); };
  reader.readAsDataURL(blob);
}
/* バイト列を base64 にする（大きな配列でも apply の引数上限に触れないよう小分け） */
function bytesToBase64(bytes) {
  var bin = '';
  for (var i = 0; i < bytes.length; i += 0x8000) {
    bin += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
  }
  return btoa(bin);
}
var BRIDGE_CHUNK_BYTES = 192 * 1024; /* 3の倍数：各分割が単独で base64 復号できる */
/* blob をブリッジへ送る。prefix は 'saveFile' / 'shareFile'。
   分割送信（<prefix>Begin/Chunk/End）があればそちらを使い、
   無ければ従来の <prefix>(base64, fileName, mimeType) を呼ぶ */
function sendBlobToBridge(blob, bridge, prefix, fileName, mimeType, onError, onHandedOff) {
  onHandedOff = onHandedOff || function () {};
  function fail(reason) { if (onError) onError(reason); }
  var chunked = bridge && typeof bridge[prefix + 'Begin'] === 'function' &&
    typeof bridge[prefix + 'Chunk'] === 'function' &&
    typeof bridge[prefix + 'End'] === 'function';
  if (!chunked) {
    blobToBase64(blob, function (b64) {
      if (!b64) { fail('ファイルの読み取りに失敗しました'); return; }
      try { bridge[prefix](b64, fileName, mimeType); onHandedOff(); }
      catch (e) { fail('アプリへの受け渡しに失敗しました（' + (e && e.message ? e.message : e) + '）'); }
    });
    return;
  }
  if (typeof blob.arrayBuffer !== 'function') {
    fail('この環境ではファイルを読み取れませんでした');
    return;
  }
  blob.arrayBuffer().then(function (buf) {
    var bytes = new Uint8Array(buf);
    try {
      if (!bridge[prefix + 'Begin'](fileName, mimeType)) {
        fail('保存の準備に失敗しました（一時ファイルを作れませんでした）');
        return;
      }
      for (var i = 0; i < bytes.length; i += BRIDGE_CHUNK_BYTES) {
        var chunk = bytes.subarray(i, Math.min(i + BRIDGE_CHUNK_BYTES, bytes.length));
        if (!bridge[prefix + 'Chunk'](bytesToBase64(chunk))) {
          throw new Error('データの受け渡しに失敗しました');
        }
      }
      if (!bridge[prefix + 'End']()) {
        fail('保存の準備に失敗しました（データがそろいませんでした）');
        return;
      }
      onHandedOff();
    } catch (e) {
      try { if (typeof bridge[prefix + 'Abort'] === 'function') bridge[prefix + 'Abort'](); } catch (e2) {}
      fail(e && e.message ? e.message : String(e));
    }
  }, function () { fail('ファイルの読み取りに失敗しました'); });
}
/* blob をファイルとして保存する（ブリッジ優先、無ければダウンロード）。
   onDone は処理の終了通知（処理中表示を戻すため）。ブリッジ保存では
   保存先選択と書き込みが終わって onSaveResult が来るまで待つ */
function saveBlobAsFile(blob, fileName, mimeType, onError, onDone) {
  var hasDone = !!onDone; /* シート保存だけが結果通知を待つ（バックアップ保存は待たない） */
  onDone = onDone || function () {};
  function fail(reason) {
    if (pendingSaveDone === onDone) pendingSaveDone = null;
    if (onError) onError(reason);
    onDone();
  }
  if (!blob || !blob.size) { fail('保存するデータが空でした'); return; }
  if (androidSaveAvailable()) {
    if (hasDone) pendingSaveDone = onDone;
    sendBlobToBridge(blob, window.AndroidSave, 'saveFile', fileName, mimeType, fail);
    return;
  }
  try {
    var url = URL.createObjectURL(blob);
    var a = document.createElement('a');
    a.href = url;
    a.download = fileName;
    document.body.appendChild(a);
    a.click();
    if (a.parentNode) a.parentNode.removeChild(a);
    setTimeout(function () { URL.revokeObjectURL(url); }, 4000);
    onDone();
  } catch (e) {
    fail('ダウンロードを開始できませんでした');
  }
}
/* ファイル名に使えない文字を取り除く */
function sanitizeFileName(name) {
  return String(name).replace(/[\\\/:*?"<>|]/g, '').replace(/[\u0000-\u001f]/g, '').trim();
}
/* 保存・共有ファイル名の日付＋時刻（同名ファイルとの衝突で保存先が
   書き込みを断る経路を避けるため、毎回違う名前にする） */
function sheetFileStamp() {
  var d = (S && S.game && S.game.date) ? String(S.game.date) : '';
  var now = new Date();
  function p2(n) { return (n < 10 ? '0' : '') + n; }
  if (!/^\d{4}-\d{2}-\d{2}$/.test(d)) {
    d = now.getFullYear() + '-' + p2(now.getMonth() + 1) + '-' + p2(now.getDate());
  }
  return d + '_' + p2(now.getHours()) + p2(now.getMinutes()) + p2(now.getSeconds());
}
/* 保存・共有ファイル名：後で見つけやすいよう
   「日付_チームA対チームB_大会名_スコアシート_時刻.拡張子」にする
   （例：2026-12-14_さくら対ひまわり_サンプルカップ_スコアシート_101530.png）。
   時刻を付けるので同名衝突で保存に失敗しない。長い名前は切り詰める */
function sheetFileName(ext) {
  function part(v, max) {
    var t = sanitizeFileName(String(v || '')).replace(/\s+/g, '');
    return t.length > max ? t.slice(0, max) : t;
  }
  var stamp = sheetFileStamp(); /* YYYY-MM-DD_HHMMSS */
  var date = stamp.slice(0, 10), time = stamp.slice(11);
  var teamA = part(S && S.teams && S.teams.A && S.teams.A.name, 16);
  var teamB = part(S && S.teams && S.teams.B && S.teams.B.name, 16);
  var tournament = part(S && S.game && S.game.tournament, 20);
  var parts = [date];
  if (teamA || teamB) parts.push((teamA || 'チームA') + '対' + (teamB || 'チームB'));
  if (tournament) parts.push(tournament);
  parts.push('スコアシート', time);
  return sanitizeFileName(parts.join('_') + '.' + ext) || ('scoresheet.' + ext);
}
function sheetImageFileName() { return sheetFileName('png'); }
/* シート canvas の PNG Blob を取り出す共通処理（保存と共有で共用）。
   取得できなければ cb(null)。 */
function sheetPngBlob(canvas, cb) {
  if (typeof canvas.toBlob !== 'function') { cb(null); return; }
  canvas.toBlob(function (blob) { cb(blob || null); }, 'image/png');
}

/* ---------- 画像として保存 ----------
   Android アプリ内では保存ブリッジ経由で、保存先を選んで保存する。
   ブリッジが無い環境では canvas.toBlob → ダウンロードリンク方式。
   失敗したら理由を表示する（印刷へ黙って切り替えない） */
function saveSheetImage(done) {
  done = done || function () {};
  if (waitFormImage(function () { saveSheetImage(done); })) return;
  drawSheetCanvas();
  var canvas = document.getElementById('sheetCanvas');
  if (!canvas) { alert('画像の保存に失敗しました。\n（シートが表示されていません）'); done(); return; }
  var fileName = sheetImageFileName();
  function fail(reason) {
    alert('画像の保存に失敗しました。' + (reason ? '\n（' + reason + '）' : ''));
  }
  sheetPngBlob(canvas, function (blob) {
    if (!blob) { fail('画像の作成に失敗しました'); done(); return; }
    saveBlobAsFile(blob, fileName, 'image/png', fail, done);
  });
}

/* ---------- PDFで保存 ----------
   シート canvas の JPEG を、外部ライブラリなしの最小構成 PDF
   （A4 1ページ、画像を全面配置）に包んで保存する。 */
function sheetPdfFileName() { return sheetFileName('pdf'); }

/* JPEG バイト列から A4 1ページの PDF（Uint8Array）を組み立てる */
function buildSheetPdf(jpegBytes, imgW, imgH) {
  var PAGE_W = 595.28, PAGE_H = 841.89;
  var enc = new TextEncoder();
  var parts = [];
  var offsets = [];
  var pos = 0;
  function pushStr(s) { var b = enc.encode(s); parts.push(b); pos += b.length; }
  function pushBytes(b) { parts.push(b); pos += b.length; }
  function beginObj(n) { offsets[n] = pos; pushStr(n + ' 0 obj\n'); }

  pushStr('%PDF-1.4\n');
  beginObj(1);
  pushStr('<< /Type /Catalog /Pages 2 0 R >>\nendobj\n');
  beginObj(2);
  pushStr('<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n');
  beginObj(3);
  pushStr('<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ' + PAGE_W + ' ' + PAGE_H + '] ' +
    '/Resources << /XObject << /Im0 5 0 R >> >> /Contents 4 0 R >>\nendobj\n');
  var content = 'q\n' + PAGE_W + ' 0 0 ' + PAGE_H + ' 0 0 cm\n/Im0 Do\nQ\n';
  beginObj(4);
  pushStr('<< /Length ' + enc.encode(content).length + ' >>\nstream\n');
  pushStr(content);
  pushStr('endstream\nendobj\n');
  beginObj(5);
  pushStr('<< /Type /XObject /Subtype /Image /Width ' + imgW + ' /Height ' + imgH +
    ' /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ' +
    jpegBytes.length + ' >>\nstream\n');
  pushBytes(jpegBytes);
  pushStr('\nendstream\nendobj\n');
  var xrefPos = pos;
  var size = 6;
  var xref = 'xref\n0 ' + size + '\n0000000000 65535 f \n';
  for (var i = 1; i < size; i++) {
    var off = String(offsets[i]);
    while (off.length < 10) off = '0' + off;
    xref += off + ' 00000 n \n';
  }
  pushStr(xref);
  pushStr('trailer\n<< /Size ' + size + ' /Root 1 0 R >>\nstartxref\n' + xrefPos + '\n%%EOF\n');
  var total = 0, j;
  for (j = 0; j < parts.length; j++) total += parts[j].length;
  var out = new Uint8Array(total);
  var p = 0;
  for (j = 0; j < parts.length; j++) { out.set(parts[j], p); p += parts[j].length; }
  return out;
}

/* シート canvas の JPEG バイト列を取り出して cb(bytes) に渡す共通処理
   （PDF保存とPDF共有で共用）。取得できなければ cb(null)。
   toBlob → arrayBuffer / FileReader の順に試し、だめなら toDataURL 経由。 */
function sheetJpegBytes(canvas, cb) {
  function fallbackDataUrl() {
    try {
      var url = canvas.toDataURL('image/jpeg', 0.92);
      var b64 = url.slice(url.indexOf(',') + 1);
      var bin = atob(b64);
      var bytes = new Uint8Array(bin.length);
      for (var i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
      cb(bytes);
    } catch (e) {
      cb(null);
    }
  }
  if (typeof canvas.toBlob === 'function') {
    canvas.toBlob(function (blob) {
      if (!blob) { fallbackDataUrl(); return; }
      if (typeof blob.arrayBuffer === 'function') {
        blob.arrayBuffer().then(function (buf) {
          cb(new Uint8Array(buf));
        }, fallbackDataUrl);
      } else {
        var r = new FileReader();
        r.onload = function () { cb(new Uint8Array(r.result)); };
        r.onerror = fallbackDataUrl;
        r.readAsArrayBuffer(blob);
      }
    }, 'image/jpeg', 0.92);
  } else {
    fallbackDataUrl();
  }
}

/* シート canvas から PDF の Blob を作って cb(blob, fileName) に渡す共通処理
   （PDF保存とPDF共有で共用）。作れなければ cb(null, fileName)。 */
function sheetPdfBlob(cb) {
  if (waitFormImage(function () { sheetPdfBlob(cb); })) return;
  drawSheetCanvas();
  var canvas = document.getElementById('sheetCanvas');
  if (!canvas) { cb(null, sheetPdfFileName()); return; }
  var fileName = sheetPdfFileName();
  sheetJpegBytes(canvas, function (bytes) {
    if (!bytes) { cb(null, fileName); return; }
    var pdf = buildSheetPdf(bytes, canvas.width, canvas.height);
    cb(new Blob([pdf], { type: 'application/pdf' }), fileName);
  });
}
function saveSheetPdf(done) {
  done = done || function () {};
  sheetPdfBlob(function (blob, fileName) {
    if (!blob) { alert('PDFの作成に失敗しました。'); done(); return; }
    saveBlobAsFile(blob, fileName, 'application/pdf', function (reason) {
      alert('PDFの保存に失敗しました。' + (reason ? '\n（' + reason + '）' : ''));
    }, done);
  });
}
/* 保存・共有ボタンの配線は、共有セクション末尾の委譲ハンドラに一本化
   （シート下部にも同じボタンを置くため、data-act で振り分ける） */

/* ---------- シートの共有 ----------
   保存ではなく、LINE などのアプリへ直接送る。Android アプリ内では
   AndroidShare ブリッジ（ACTION_SEND）を使い、ブラウザでは
   Web Share API が使えるときだけ使う。 */
function androidShareAvailable() {
  return !!(window.AndroidShare && typeof window.AndroidShare.shareFile === 'function');
}
/* onDone は処理の終了通知。共有は共有先を選ぶ画面が開いた時点で
   終わりとする（その先の送信結果はアプリでは分からないため） */
function shareBlobAsFile(blob, fileName, mimeType, onDone) {
  onDone = onDone || function () {};
  if (!blob || !blob.size) { alert('共有の準備に失敗しました。\n（共有するデータが空でした）'); onDone(); return; }
  if (androidShareAvailable()) {
    sendBlobToBridge(blob, window.AndroidShare, 'shareFile', fileName, mimeType, function (reason) {
      alert('共有の準備に失敗しました。' + (reason ? '\n（' + reason + '）' : ''));
      onDone();
    }, onDone);
    return;
  }
  if (navigator.share && typeof File === 'function') {
    var f = new File([blob], fileName, { type: mimeType });
    if (navigator.canShare && navigator.canShare({ files: [f] })) {
      navigator.share({ files: [f] }).then(onDone, onDone);
      return;
    }
  }
  alert('この環境では共有できません。保存してから送ってください。');
  onDone();
}
function shareSheetPdf(done) {
  done = done || function () {};
  sheetPdfBlob(function (blob, fileName) {
    if (!blob) { alert('PDFの作成に失敗しました。'); done(); return; }
    shareBlobAsFile(blob, fileName, 'application/pdf', done);
  });
}
function shareSheetImage(done) {
  done = done || function () {};
  if (waitFormImage(function () { shareSheetImage(done); })) return;
  drawSheetCanvas();
  var canvas = document.getElementById('sheetCanvas');
  if (!canvas) { alert('画像の作成に失敗しました。'); done(); return; }
  sheetPngBlob(canvas, function (blob) {
    if (!blob) { alert('画像の作成に失敗しました。'); done(); return; }
    shareBlobAsFile(blob, sheetImageFileName(), 'image/png', done);
  });
}
/* 保存・共有ボタン（シート上部と下部の両方）を data-act で振り分ける */
document.getElementById('tab-sheet').addEventListener('click', function (e) {
  var b = e.target.closest('button[data-act]');
  if (!b) return;
  var finish = beginSheetAction(b);
  if (!finish) return; /* 処理中の二度押しは無視する */
  var act = b.dataset.act;
  try {
    if (act === 'saveImage') saveSheetImage(finish);
    else if (act === 'shareImage') shareSheetImage(finish);
    else if (act === 'savePdf') saveSheetPdf(finish);
    else if (act === 'sharePdf') shareSheetPdf(finish);
    else finish();
  } catch (err) {
    finish();
    throw err;
  }
});

/* スコアシートプレビューの拡大・縮小（スマホでは全体表示だと文字が読めないため。
   表示だけの拡大で、保存される画像・PDFには影響しない）
   「全体を表示」は、シート全体が枠（.sheet-scroll）の中に一度に収まる大きさにする */
var sheetZoom = 1;
var sheetFit = false;
function applySheetZoom() {
  var c = document.getElementById('sheetCanvas');
  var l = document.getElementById('zoomLabel');
  if (sheetFit) {
    var sc = c ? c.parentElement : null;
    if (c && sc) {
      /* 枠の内側（パディング20pxを除く）に、縦横ともはみ出さない大きさにする。
         細長い枠では横幅が、横広い枠では高さが上限になる */
      var availW = Math.max(100, sc.clientWidth - 20);
      var availH = Math.max(100, sc.clientHeight - 20);
      var w = Math.min(availW, availH * (c.width / c.height));
      c.style.width = Math.floor(w) + 'px';
      c.style.height = 'auto';
      c.style.margin = '0 auto';
    }
    if (l) l.textContent = '全体';
    return;
  }
  if (c) {
    c.style.height = '';
    c.style.margin = '';
    c.style.width = (sheetZoom * 100) + '%';
  }
  if (l) l.textContent = Math.round(sheetZoom * 100) + '%';
}
document.getElementById('btnZoomIn').addEventListener('click', function () {
  if (sheetFit) { sheetFit = false; sheetZoom = 1; }
  sheetZoom = Math.min(3, sheetZoom + 0.5); applySheetZoom();
});
document.getElementById('btnZoomOut').addEventListener('click', function () {
  if (sheetFit) { sheetFit = false; sheetZoom = 1; }
  sheetZoom = Math.max(1, sheetZoom - 0.5); applySheetZoom();
});
document.getElementById('btnZoomFit').addEventListener('click', function () {
  sheetFit = true; applySheetZoom();
});
window.addEventListener('resize', function () {
  if (sheetFit) applySheetZoom();
  /* 回転などでタブレット幅のプレビューが見えるようになったら、未描画分を描く */
  if (sheetDirty) requestSheetRender();
});
document.getElementById('btnUndo').addEventListener('click', undo);
/* ---------- れんしゅうモード ----------
   本番データ（STORE_KEY）とは別の保存先を使い、架空のサンプル試合で
   自由に練習できる。子どもや初めてのTOが本番前に触るためのモード。 */
/* 練習モードの見本選手（架空）。各チーム15人分の名前を用意し、
   実際に登録するのは15〜17人（ランダム）にする */
var PRACTICE_POOL = {
  A: [['4', '佐藤さくら', '101'], ['5', '鈴木あおい', '102'], ['6', '高橋ゆい', '103'],
      ['7', '田中りん', '104'], ['8', '伊藤めい', '105'], ['9', '渡辺ほのか', '106'],
      ['10', '山本ことね', '107'], ['11', '中村すず', '108'], ['12', '小林はな', '109'],
      ['13', '加藤ゆず', '110'], ['14', '斉藤ゆら', '111'], ['15', '近藤あんな', '112'],
      ['16', '坂本りお', '113'], ['17', '藤田ももか', '114'], ['18', '西村ひより', '115'],
      ['19', '野口あいり', '116'], ['20', '坂井なな', '117'], ['21', '大塚ゆめ', '118']],
  B: [['4', '山田みく', '201'], ['5', '佐々木れな', '202'], ['6', '井上かえで', '203'],
      ['7', '山口つむぎ', '204'], ['8', '松本しおり', '205'], ['9', '木村のぞみ', '206'],
      ['10', '林あかり', '207'], ['11', '清水まお', '208'], ['12', '森ことり', '209'],
      ['13', '石川るな', '210'], ['14', '村田さや', '211'], ['15', '大野ちひろ', '212'],
      ['16', '岡田りんか', '213'], ['17', '長谷川ゆめ', '214'], ['18', '吉田あんず', '215'],
      ['19', '池田りお', '216'], ['20', '橋本すい', '217'], ['21', '山崎なぎ', '218']]
};
function practicePlayers(t) {
  var n = 15 + Math.floor(Math.random() * 3); /* 15〜17人 */
  var pool = PRACTICE_POOL[t];
  var players = [];
  for (var i = 0; i < 18; i++) {
    if (i < n) players.push({ no: pool[i][0], name: pool[i][1], license: pool[i][2], starter: i < 5 });
    else players.push({ no: '', name: '', license: '' });
  }
  return players;
}
/* サンプル試合（練習モードの見本）。チーム・選手・審判・会場はすべて架空。
   試合情報にも審判・TOと会場の見本を入れて、シートの見え方まで分かるようにする */
/* サンプル試合の役員見本（架空）。シートにある役員欄はすべて埋める：
   クルーチーフ／1st・2ndアンパイア（右上と署名欄）、スコアラー／
   A・スコアラー／タイマー／ショットクロックオペレイター（左下） */
var PRACTICE_OFFICIALS = {
  crewChief: '佐藤 一郎', umpire: '鈴木 二郎', umpire2: '高橋 三郎',
  scorer: '田中 花子', timer: '伊藤 次郎', aScorer: '渡辺 美咲', shotClock: '中村 健太'
};
function practiceSeed() {
  var s = {
    game: Object.assign({
      tournament: 'サンプルカップ', date: '', time: '10:00', venue: 'さくら体育館',
      gameNo: '1', endTime: '', finished: false, qLen: 10
    }, PRACTICE_OFFICIALS),
    teams: {
      A: { name: 'さくら', color: '白', coach: { name: '佐々木 健', license: '047' }, acoach: { name: '中村 翔', license: '059' }, players: practicePlayers('A') },
      B: { name: 'ひまわり', color: '青', coach: { name: '高田 修', license: '078' }, acoach: { name: '青木 翔', license: '082' }, players: practicePlayers('B') }
    },
    quarter: '1', events: [], fouls: [], participation: { A: {}, B: {} },
    timeouts: { A: {}, B: {} }, toSeq: { A: {}, B: {} }, seqNext: 1,
    sample: true, history: []
  };
  var d = new Date();
  function p2(n) { return (n < 10 ? '0' : '') + n; }
  s.game.date = d.getFullYear() + '-' + p2(d.getMonth() + 1) + '-' + p2(d.getDate());
  return s;
}
/* 記録（得点・ファウル・タイムアウト）が1件でも入っているか */
function stateHasRecords(st) {
  if (!st) return false;
  if ((st.events || []).length || (st.fouls || []).length) return true;
  return TEAMS.some(function (t) {
    return Object.keys((st.timeouts || {})[t] || {}).some(function (q) {
      return ((st.timeouts[t][q] || []).length > 0);
    });
  });
}
/* 保存済みの練習データが、記録の入っていない旧見本のままかどうか。
   旧見本は各チーム10人、または審判・TOの見本が入っていないもの。
   選手名が見本と違う（自分で直した）データは入れ替えない */
function isOldPracticeSeed(st) {
  if (!st || !st.teams || stateHasRecords(st)) return false;
  var seedLike = TEAMS.every(function (t) {
    var ps = (st.teams[t] && st.teams[t].players) || [];
    for (var i = 0; i < 5; i++) {
      if (!ps[i] || ps[i].name !== PRACTICE_POOL[t][i][1]) return false;
    }
    return true;
  });
  if (!seedLike) return false;
  var oldRoster = TEAMS.every(function (t) {
    var ps = st.teams[t].players || [];
    return !(ps[10] && ps[10].name);
  });
  var noOfficials = !(st.game && st.game.crewChief);
  return oldRoster || noOfficials || !st.sample;
}
function refreshAll() {
  bindInfo(); renderRoster(); renderRecord(); requestSheetRender(); renderFix(); refreshArchiveViews(); updatePracticeUI();
}
function updatePracticeUI() {
  var p = isPractice();
  var banner = document.getElementById('practiceBanner');
  /* 初回案内中は案内バナー（サンプル試合チップ）が知らせを兼ねるので、
     緑の練習モード帯は出さない（帯の二重表示を避ける） */
  if (banner) banner.style.display = (p && guideStep === 0) ? 'flex' : 'none';
  var sec = document.getElementById('practiceSection');
  if (sec) sec.style.display = p ? 'none' : '';
}
function stateHasPlayers(st) {
  if (!st || !st.teams) return false;
  return TEAMS.some(function (t) {
    return (st.teams[t].players || []).some(function (p) {
      return ((p.no || '') + '').trim() || ((p.name || '') + '').trim();
    });
  });
}
function enterPractice() {
  writeText(MODE_KEY, 'practice');
  var st = loadFrom(PRACTICE_KEY);
  /* 練習データが空（選手が一人もいない）ときは、見本の選手で入れ直す。
     「新しい試合」で空の状態が保存されてしまっても、入り直せば復活する */
  if (!st || (!stateHasPlayers(st) && !(st.events || []).length)) st = practiceSeed();
  /* 旧見本のまま一度も記録されていない練習データは、新しい見本に
     入れ替える。記録が入っているものは触らない */
  if (st && isOldPracticeSeed(st)) st = practiceSeed();
  /* 既存のサンプル試合で役員欄が空のまま残っている場合は見本で補う
     （自分で入れた名前は上書きしない） */
  if (st && st.sample && st.game) {
    Object.keys(PRACTICE_OFFICIALS).forEach(function (k) {
      if (!st.game[k]) st.game[k] = PRACTICE_OFFICIALS[k];
    });
    if (!st.game.time) st.game.time = '10:00';
    if (!st.game.gameNo) st.game.gameNo = '1';
  }
  S = st;
  save(); refreshAll();
  /* 練習モードの知らせは緑の帯（practiceBanner）で常時分かるので、
     黄色い音声ステータス欄には残さない（帯の二重表示を避ける） */
  voiceStatus('');
}
function exitPractice() {
  /* 案内の途中で本番に戻ったら、案内は終了したものとして扱う */
  if (guideStep > 0) finishGuide(false);
  try { localStorage.removeItem(MODE_KEY); } catch (e) {}
  selectedPlayer = null;
  S = loadFrom(STORE_KEY) || defaultState();
  refreshAll();
  voiceStatus('');
}
document.getElementById('btnPractice').addEventListener('click', enterPractice);
document.getElementById('btnExitPractice').addEventListener('click', exitPractice);

/* ---------- 初回案内（サンプル試合の5ステップ） ----------
   練習モードのサンプル試合（さくら対ひまわり）を土台に、記録の
   基本操作を1つずつ案内する。初回起動時だけ自動で始め、完了・
   「閉じる」のあとは自動表示しない。設定タブから再表示できる。
   操作対象はオレンジ枠で強調し、その操作をしたら次へ進む */
var GUIDE_TITLES = [
  '選手をタップしてみましょう',
  '点数を選んでみましょう',
  'パーソナルファウルを付けてみましょう',
  'タイムアウトを記録してみましょう',
  'シートを見てみましょう'
];
function guideBannerEl() { return document.getElementById('guideBanner'); }
/* 案内バナーの表示（チップ＋進捗 n/5＋閉じる＋進捗バー5本） */
function renderGuideBanner() {
  var bar = guideBannerEl();
  if (!bar) return;
  if (guideStep < 1 || guideStep > 5) { bar.style.display = 'none'; return; }
  bar.style.display = '';
  document.getElementById('guideProgress').textContent = guideStep + ' / 5';
  document.getElementById('guideTitle').textContent = GUIDE_TITLES[guideStep - 1];
  var bars = document.querySelectorAll('#guideBars span');
  bars.forEach(function (el, i) { el.classList.toggle('on', i < guideStep); });
}
/* いまのステップで強調する操作対象。モーダルが開いているときは
   モーダルの中のボタン（ファウルは「P」、タイムアウトは「3分」） */
function guideTarget() {
  var sel = null;
  if (guideStep === 1) {
    sel = '[data-act="select"][data-team="A"][data-idx="0"]';
  } else if (guideStep === 2) {
    sel = selectedPlayer ? '#recordDock [data-act="score"][data-pts="2"]'
      : '[data-act="select"][data-team="A"][data-idx="0"]';
  } else if (guideStep === 3) {
    sel = !document.getElementById('foulModal').classList.contains('hidden')
      ? '#foulTypeBtns button[data-type="P"]'
      : (selectedPlayer ? '#recordDock [data-act="foul"]'
        : '[data-act="select"][data-team="A"][data-idx="0"]');
  } else if (guideStep === 4) {
    sel = !document.getElementById('toModal').classList.contains('hidden')
      ? '#toMinutes button[data-min="3"]'
      : '[data-act="to"][data-team="A"]';
  } else if (guideStep === 5) {
    sel = '#tabs button[data-tab="sheet"]';
  }
  return sel ? document.querySelector(sel) : null;
}
/* 操作対象にオレンジ枠を付ける。scroll=true のときは、案内バナーの
   下に収まる位置までスクロールして見えるようにする */
function applyGuideHighlight(scroll) {
  document.querySelectorAll('.guide-highlight').forEach(function (el) {
    el.classList.remove('guide-highlight');
  });
  if (guideStep < 1) return;
  var el = guideTarget();
  if (!el) return;
  el.classList.add('guide-highlight');
  if (!scroll) return;
  var modalOpen = !document.getElementById('foulModal').classList.contains('hidden') ||
    !document.getElementById('toModal').classList.contains('hidden');
  if (modalOpen) return;
  var bar = guideBannerEl();
  var topLimit = (bar ? bar.offsetHeight : 0) + 24;
  /* 記録ドックが画面下に張り付いている分、その下に隠れない位置まで寄せる */
  var dock = document.getElementById('recordDock');
  var dockH = (dock && !dock.contains(el) && dock.offsetHeight) ? dock.offsetHeight + 16 : 8;
  var rect = el.getBoundingClientRect();
  if (rect.top < topLimit || rect.bottom > window.innerHeight - dockH) {
    window.scrollBy(0, rect.top - topLimit);
  }
}
function setGuideStep(step, scroll) {
  guideStep = step;
  writeText(GUIDE_STEP_KEY, String(step));
  renderGuideBanner();
  updatePracticeUI();
  /* ステップ5はタブが見える先頭へ戻してから強調する */
  if (step === 5) window.scrollTo(0, 0);
  applyGuideHighlight(scroll !== false);
}
/* 案内を始める。サンプル試合は毎回まっさらな見本から始める
   （記録の入った練習データは、練習用の過去の試合に残してから替える） */
function startGuide() {
  var prev = loadFrom(PRACTICE_KEY);
  if (prev && stateHasRecords(prev)) {
    var arc = readJson(PRACTICE_ARCHIVE_KEY, []);
    if (!Array.isArray(arc)) arc = [];
    arc.unshift({ savedAt: new Date().toISOString(), state: deepCopy(prev) });
    writeJson(PRACTICE_ARCHIVE_KEY, arc.slice(0, 200));
  }
  writeText(MODE_KEY, 'practice');
  S = practiceSeed();
  selectedPlayer = null;
  save();
  refreshAll();
  switchTab('record');
  setGuideStep(1, true);
  voiceStatus('');
}
/* 設定タブからの再表示。記録の入った練習データがあるときは確認する */
function replayGuide() {
  var prev = loadFrom(PRACTICE_KEY);
  if (prev && stateHasRecords(prev) &&
      !confirm('初回案内をもう一度表示しますか？\nサンプル試合は最初からになります（今の練習の記録は、練習モードの過去の試合に残ります）。')) return;
  startGuide();
}
/* 案内を終える（完了・「閉じる」・本番へ戻る、のいずれでも）。
   完了フラグを立てて、自動表示は二度としない */
function finishGuide(completed) {
  guideStep = 0;
  writeText(GUIDE_DONE_KEY, '1');
  try { localStorage.removeItem(GUIDE_STEP_KEY); } catch (e) {}
  renderGuideBanner();
  updatePracticeUI();
  applyGuideHighlight(false);
  if (completed) {
    showVoiceToast('案内は終わりです。サンプル試合で自由に練習できます');
  }
}
/* 案内中の操作を受けて、次のステップへ進める */
function guideNotify(kind) {
  if (guideStep === 1 && kind === 'select') setGuideStep(2, true);
  else if (guideStep === 2 && kind === 'score') setGuideStep(3, true);
  else if (guideStep === 3 && kind === 'foul') setGuideStep(4, true);
  else if (guideStep === 4 && kind === 'timeout') setGuideStep(5, true);
}
/* サンプル試合（練習モードのデータ）を削除する。本番のデータには触らない */
function deleteSampleGame() {
  if (!confirm('サンプル試合（練習モードのデータ）を削除しますか？\n本番の試合データはそのまま残ります。')) return;
  if (guideStep > 0) finishGuide(false);
  try {
    localStorage.removeItem(PRACTICE_KEY);
    localStorage.removeItem(PRACTICE_ARCHIVE_KEY);
  } catch (e) {}
  if (isPractice()) {
    try { localStorage.removeItem(MODE_KEY); } catch (e) {}
    selectedPlayer = null;
    S = loadFrom(STORE_KEY) || defaultState();
  }
  refreshAll();
  alert('サンプル試合を削除しました。');
}
document.getElementById('guideClose').addEventListener('click', function () {
  finishGuide(false);
});
document.getElementById('btnGuideReplay').addEventListener('click', replayGuide);
document.getElementById('btnDeleteSample').addEventListener('click', deleteSampleGame);

/* ---------- 過去の試合（アーカイブ）／試合一覧 ----------
   「新しい試合」を始めるとき、入力済みの試合を自動でここに残す。
   PDF保存を忘れても記録が消えないようにするため。最大200試合。
   試合情報タブの「過去の試合」と、設定タブから開く「試合一覧」
   （検索・月絞り込み付きの細い行の一覧）は、同じ保存データを
   共通の要約・開く・削除の処理で表示する。
   保存は最大200件。表示は試合情報タブで最新10件まで、
   設定の試合一覧（検索結果を含む）で最新20件まで。 */
var ARCHIVE_MAX = 200;
var ARCHIVE_INFO_DISPLAY_MAX = 10;
var GAME_LIST_DISPLAY_MAX = 20;
function gameHasContent(s) {
  return !!(s.events.length || s.fouls.length || s.teams.A.name || s.teams.B.name || s.game.tournament);
}
function loadArchive() {
  var a = readJson(archiveKey(), []);
  return Array.isArray(a) ? a : [];
}
function saveArchive(a) { writeJson(archiveKey(), a.slice(0, ARCHIVE_MAX)); }
function archiveCurrent() {
  if (!gameHasContent(S)) return;
  var a = loadArchive();
  a.unshift({ savedAt: new Date().toISOString(), state: deepCopy(S) });
  saveArchive(a);
}
function scoreOfState(st, t) {
  return (st.events || []).filter(function (ev) { return ev.team === t; })
    .reduce(function (sum, ev) { return sum + ev.pts; }, 0);
}
/* 保存済み試合1件の表示用要約。壊れた・古いデータでも落ちないよう
   欠けた項目は空として扱う（既存データの保持のため）。 */
function archiveSummary(item) {
  var st = (item && item.state) || {};
  var game = st.game || {};
  var teams = st.teams || {};
  var nameA = (teams.A && teams.A.name) || 'チームA';
  var nameB = (teams.B && teams.B.name) || 'チームB';
  var date = game.date || '';
  var month = /^\d{4}-\d{2}/.test(date) ? date.slice(0, 7)
    : String((item && item.savedAt) || '').slice(0, 7);
  if (!/^\d{4}-\d{2}$/.test(month)) month = '';
  return {
    date: date,
    month: month,
    sample: !!st.sample,
    tournament: game.tournament || '（大会名なし）',
    venue: game.venue || '',
    vs: nameA + ' ' + scoreOfState(st, 'A') + ' - ' + scoreOfState(st, 'B') + ' ' + nameB,
    search: [date, game.tournament || '', game.venue || '', nameA, nameB].join(' ').toLowerCase()
  };
}
function archiveButtons(i) {
  return '<div class="archive-btns"><button type="button" data-arch-open="' + i + '">開く</button>' +
    '<button type="button" data-arch-del="' + i + '">削除</button></div>';
}
function archiveEntries(a) {
  return a.map(function (item, i) { return { i: i, s: archiveSummary(item) }; });
}
function renderArchive() {
  var root = document.getElementById('archiveList');
  if (!root) return;
  var a = loadArchive();
  if (!a.length) {
    root.innerHTML = '<p class="hint">保存された試合はまだありません。「新しい試合」を始めると、入力済みの試合は自動でここに保存されます。</p>';
    return;
  }
  var shown = archiveEntries(a).slice(0, ARCHIVE_INFO_DISPLAY_MAX);
  root.innerHTML = (a.length > shown.length
    ? '<p class="hint">最新' + shown.length + '件を表示しています（全' + a.length + '件保存）。古い試合は設定タブの「試合一覧」で検索できます。</p>'
    : '') + shown.map(function (r) {
    return '<div class="archive-item"><div class="archive-main">' +
      (r.s.sample ? '<span class="sample-chip">サンプル試合</span> ' : '') +
      esc(fmtDateSlash(r.s.date) + ' ' + r.s.tournament) + '<br>' + esc(r.s.vs) + '</div>' +
      archiveButtons(r.i) + '</div>';
  }).join('');
}
/* 設定タブの試合一覧：細い行で並べ、検索語と月で絞り込む。
   行のボタンは絞り込み前の元の位置（index）を持つ。 */
function renderGameList() {
  var root = document.getElementById('gameList');
  if (!root) return;
  var a = loadArchive();
  var monthSel = document.getElementById('gameListMonth');
  var searchEl = document.getElementById('gameListSearch');
  var entries = archiveEntries(a);
  var months = [];
  entries.forEach(function (r) {
    if (r.s.month && months.indexOf(r.s.month) < 0) months.push(r.s.month);
  });
  months.sort().reverse();
  var curMonth = monthSel ? monthSel.value : '';
  if (monthSel) {
    monthSel.innerHTML = '<option value="">すべての月</option>' + months.map(function (m) {
      return '<option value="' + m + '">' + m.replace('-', '年') + '月</option>';
    }).join('');
    monthSel.value = months.indexOf(curMonth) >= 0 ? curMonth : '';
  }
  var q = searchEl ? searchEl.value.trim().toLowerCase() : '';
  var rows = entries.filter(function (r) {
    if (monthSel && monthSel.value && r.s.month !== monthSel.value) return false;
    return !q || r.s.search.indexOf(q) >= 0;
  });
  var shown = rows.slice(0, GAME_LIST_DISPLAY_MAX);
  var countEl = document.getElementById('gameListCount');
  if (countEl) {
    countEl.textContent = !a.length
      ? '保存された試合はまだありません。「新しい試合」を始めると、入力済みの試合は自動でここに保存されます。'
      : rows.length === a.length
        ? '全' + a.length + '件中 ' + shown.length + '件を表示しています（最大' + ARCHIVE_MAX + '件まで保存）。'
        : '全' + a.length + '件中、条件に合う' + rows.length + '件のうち ' + shown.length + '件を表示しています（最大' + ARCHIVE_MAX + '件まで保存）。';
  }
  if (!rows.length) {
    root.innerHTML = a.length ? '<p class="hint">条件に合う試合がありません。検索語や月を変えてみてください。</p>' : '';
    return;
  }
  root.innerHTML = shown.map(function (r) {
    var s = r.s;
    return '<div class="game-row">' +
      '<div class="game-row-main">' +
      (s.sample ? '<span class="sample-chip">サンプル試合</span>' : '') +
      '<span class="game-row-date">' + esc(fmtDateSlash(s.date) || '日付なし') + '</span>' +
      '<span class="game-row-title">' + esc(s.tournament) + '</span>' +
      '<span class="game-row-vs">' + esc(s.vs) + '</span>' +
      (s.venue ? '<span class="game-row-venue">' + esc(s.venue) + '</span>' : '') + '</div>' +
      archiveButtons(r.i) + '</div>';
  }).join('');
}
function refreshArchiveViews() { renderArchive(); renderGameList(); }
function openArchivedGame(i, after) {
  var a = loadArchive();
  if (!a[i]) return;
  if (!confirm('この試合を開きますか？\n今入力中の試合は「過去の試合」に自動で保存されます。')) return;
  var target = a[i].state;
  a.splice(i, 1); saveArchive(a);
  archiveCurrent();
  S = normalizeTimeouts(target);
  save(); refreshAll();
  if (after) after();
  alert('保存した試合を開きました。');
}
function deleteArchivedGame(i, after) {
  var a = loadArchive();
  if (!a[i]) return;
  if (!confirm('この保存済みの試合を削除しますか？')) return;
  a.splice(i, 1); saveArchive(a);
  refreshArchiveViews();
  if (after) after();
}
function archiveListClick(after) {
  return function (e) {
    var openBtn = e.target.closest('[data-arch-open]');
    var delBtn = e.target.closest('[data-arch-del]');
    if (delBtn) deleteArchivedGame(Number(delBtn.dataset.archDel));
    else if (openBtn) openArchivedGame(Number(openBtn.dataset.archOpen), after);
  };
}
document.getElementById('archiveList').addEventListener('click', archiveListClick(null));
/* 試合一覧の開閉。開くと設定のほかの項目を隠し、「設定に戻る」で戻る。
   一覧から試合を開いたときも設定の表示に戻す。 */
function setGameListOpen(open) {
  var panel = document.getElementById('gameListPanel');
  var main = document.getElementById('settingsMain');
  if (!panel || !main) return;
  panel.style.display = open ? '' : 'none';
  main.style.display = open ? 'none' : '';
  if (open) renderGameList();
  window.scrollTo(0, 0);
}
document.getElementById('btnOpenGameList').addEventListener('click', function () { setGameListOpen(true); });
document.getElementById('btnCloseGameList').addEventListener('click', function () { setGameListOpen(false); });
document.getElementById('gameList').addEventListener('click',
  archiveListClick(function () { setGameListOpen(false); }));
document.getElementById('gameListSearch').addEventListener('input', renderGameList);
document.getElementById('gameListMonth').addEventListener('change', renderGameList);

document.getElementById('btnNewGame').addEventListener('click', function () {
  if (!confirm('新しい試合を始めますか？\n入力済みの試合は「過去の試合」に自動で保存されます。')) return;
  if (guideStep > 0) finishGuide(false);
  archiveCurrent();
  /* 練習モードの「新しい試合」は、空ではなく見本の試合（選手入り）から始める */
  S = isPractice() ? practiceSeed() : defaultState();
  save(); refreshAll();
  alert('新しい試合の入力を始められます。');
});

/* ---------- データのバックアップ ----------
   進行中の試合・過去の試合・れんしゅうモードのデータを、localStorage の
   キーごと1つの JSON ファイルに書き出す。復元は AndroidBackup ブリッジ
   （ファイル選択）または file 入力から受け取り、検証してから書き戻す。 */
var BACKUP_KEYS = [STORE_KEY, PRACTICE_KEY, ARCHIVE_KEY, PRACTICE_ARCHIVE_KEY, MODE_KEY,
  GUIDE_DONE_KEY];
function backupStamp() {
  var d = new Date();
  function p(n) { return (n < 10 ? '0' : '') + n; }
  return d.getFullYear() + p(d.getMonth() + 1) + p(d.getDate()) + '-' + p(d.getHours()) + p(d.getMinutes());
}
function buildBackupPayload() {
  var data = {};
  BACKUP_KEYS.forEach(function (k) {
    try { var v = localStorage.getItem(k); if (v != null) data[k] = v; } catch (e) {}
  });
  return {
    app: 'basketball-scoresheet', kind: 'backup', version: 1,
    exportedAt: new Date().toISOString(), data: data
  };
}
function exportBackup(done) {
  done = done || function () {};
  var payload = buildBackupPayload();
  var blob = new Blob([JSON.stringify(payload)], { type: 'application/json' });
  saveBlobAsFile(blob, 'basketball-scoresheet-backup-' + backupStamp() + '.json', 'application/json', function (reason) {
    alert('バックアップの書き出しに失敗しました。' + (reason ? '\n（' + reason + '）' : ''));
  }, done);
}
function backupSummary(payload) {
  var lines = [];
  try {
    var st = payload.data[STORE_KEY] ? JSON.parse(payload.data[STORE_KEY]) : null;
    if (st && st.teams) {
      lines.push('本番の試合：' + (st.teams.A.name || 'チームA') + ' 対 ' + (st.teams.B.name || 'チームB'));
    }
    var arc = payload.data[ARCHIVE_KEY] ? JSON.parse(payload.data[ARCHIVE_KEY]) : [];
    lines.push('過去の試合：' + (Array.isArray(arc) ? arc.length : 0) + '件');
    var d = new Date(payload.exportedAt);
    if (!isNaN(d.getTime())) lines.push('書き出した日時：' + d.toLocaleString('ja-JP'));
  } catch (e) {}
  return lines.join('\n');
}
function handleBackupText(text) {
  var payload = null;
  try { payload = JSON.parse(text); } catch (e) {}
  if (!payload || payload.app !== 'basketball-scoresheet' || payload.kind !== 'backup' || !payload.data) {
    alert('このファイルは、このアプリのバックアップではないようです。');
    return;
  }
  var msg = 'このバックアップで、今のデータを上書きして戻しますか？\n\n' +
    backupSummary(payload) + '\n\n※今のデータは上書きされます。';
  if (!confirm(msg)) return;
  BACKUP_KEYS.forEach(function (k) {
    try {
      if (typeof payload.data[k] === 'string') localStorage.setItem(k, payload.data[k]);
      else localStorage.removeItem(k);
    } catch (e) {}
  });
  alert('バックアップから戻しました。');
  location.reload();
}
var backupFinish = null; /* バックアップ操作の処理中表示の終了関数 */
function finishBackupBusy() {
  var f = backupFinish; backupFinish = null; if (f) f();
}
function backupButtons() {
  return byIds(['btnBackupExport', 'btnBackupImport', 'btnAutoBackupRestore']);
}
window.onBackupFile = function (text) { finishBackupBusy(); handleBackupText(text); };
window.onBackupError = function (code) {
  finishBackupBusy();
  if (code === 1) return; /* キャンセル時は何もしない */
  alert('バックアップファイルを開けませんでした。');
};
document.getElementById('btnBackupExport').addEventListener('click', function (e) {
  var finish = beginBusyAction('backup', e.currentTarget, backupButtons());
  if (!finish) return;
  exportBackup(finish);
});
document.getElementById('btnBackupImport').addEventListener('click', function (e) {
  var finish = beginBusyAction('backup', e.currentTarget, backupButtons());
  if (!finish) return;
  backupFinish = finish;
  if (window.AndroidBackup && typeof window.AndroidBackup.pickBackup === 'function') {
    try { window.AndroidBackup.pickBackup(); }
    catch (err) { finishBackupBusy(); alert('バックアップファイルを開けませんでした。'); }
  } else {
    document.getElementById('backupFileInput').click();
    /* ファイル選択をキャンセルすると change が来ないので、
       画面に戻ってきたら処理中表示を終わらせる */
    window.addEventListener('focus', function onFocus() {
      window.removeEventListener('focus', onFocus);
      setTimeout(function () {
        if (!document.getElementById('backupFileInput').files.length) finishBackupBusy();
      }, 800);
    });
  }
});
document.getElementById('backupFileInput').addEventListener('change', function (e) {
  var f = e.target.files && e.target.files[0];
  e.target.value = '';
  if (!f) { finishBackupBusy(); return; }
  var reader = new FileReader();
  reader.onload = function () { finishBackupBusy(); handleBackupText(String(reader.result || '')); };
  reader.onerror = function () { finishBackupBusy(); alert('バックアップファイルを開けませんでした。'); };
  reader.readAsText(f);
});

/* ---------- 自動バックアップ ----------
   「試合終了」にチェックした時点で、その時点の全データをアプリ内
   （localStorage）に自動保存する。最大3件。復元はファイルからの
   復元と同じ検証・確認を通す。端末自体の故障には備えられないので、
   ファイルへの書き出しと併用する想定。 */
var AUTOBACKUP_KEY = 'basketball-scoresheet-autobackup-v1';
function loadAutoBackups() {
  var v = readJson(AUTOBACKUP_KEY, []);
  return Array.isArray(v) ? v : [];
}
function runAutoBackup() {
  var list = loadAutoBackups();
  list.unshift(buildBackupPayload());
  list = list.slice(0, 3);
  writeJson(AUTOBACKUP_KEY, list);
  renderAutoBackupInfo();
}
function renderAutoBackupInfo() {
  var el = document.getElementById('autoBackupInfo');
  var btn = document.getElementById('btnAutoBackupRestore');
  if (!el) return;
  var list = loadAutoBackups();
  if (!list.length) {
    el.textContent = '自動バックアップ：まだありません。';
    if (btn) btn.disabled = true;
    return;
  }
  var d = new Date(list[0].exportedAt);
  el.textContent = '自動バックアップ：最新は ' +
    (isNaN(d.getTime()) ? '日時不明' : d.toLocaleString('ja-JP')) +
    '（' + list.length + '件保存）';
  if (btn) btn.disabled = false;
}
document.getElementById('btnAutoBackupRestore').addEventListener('click', function () {
  var list = loadAutoBackups();
  if (!list.length) return;
  var root = document.getElementById('abModalList');
  root.innerHTML = list.map(function (p, i) {
    var d = new Date(p.exportedAt);
    var when = isNaN(d.getTime()) ? '日時不明' : d.toLocaleString('ja-JP');
    var sum = '';
    try {
      var st = p.data[STORE_KEY] ? JSON.parse(p.data[STORE_KEY]) : null;
      if (st && st.teams) sum = (st.teams.A.name || 'チームA') + ' 対 ' + (st.teams.B.name || 'チームB');
    } catch (e) {}
    return '<button type="button" class="pick-item" data-ab="' + i + '">' + esc(when) +
      (sum ? '<span class="pick-sub">' + esc(sum) + '</span>' : '') + '</button>';
  }).join('');
  document.getElementById('abModal').classList.remove('hidden');
});
document.getElementById('abModalList').addEventListener('click', function (e) {
  var b = e.target.closest('button[data-ab]');
  if (!b) return;
  var finish = beginBusyAction('backup', b,
    Array.prototype.slice.call(document.getElementById('abModalList').querySelectorAll('button[data-ab]')));
  if (!finish) return;
  var list = loadAutoBackups();
  var p = list[Number(b.dataset.ab)];
  document.getElementById('abModal').classList.add('hidden');
  if (p) handleBackupText(JSON.stringify(p));
  finish();
});
document.getElementById('abModalCancel').addEventListener('click', function () {
  document.getElementById('abModal').classList.add('hidden');
});
renderAutoBackupInfo();

/* ---------- 端末ごとのオン／オフ設定 ----------
   初期値はオン。localStorage に 'on'/'off' で保存し、
   バックアップの対象キーには含めない（背景・テーマ設定と同じ扱い） */
function onOffSetting(key) {
  var setting = {
    enabled: function () { return readText(key) !== 'off'; },
    bind: function (checkboxId, onChange) {
      var el = document.getElementById(checkboxId);
      if (!el) return;
      el.checked = setting.enabled();
      el.addEventListener('change', function () {
        writeText(key, el.checked ? 'on' : 'off');
        if (onChange) onChange(el.checked);
      });
    }
  };
  return setting;
}

/* ---------- 画面のスリープ防止 ----------
   試合中に画面が消えないようにする設定（初期値はオン）。
   Android では ScreenBridge が FLAG_KEEP_SCREEN_ON を切り替え、
   ブラウザでは Wake Lock API を使う。 */
var screenSetting = onOffSetting('basketball-scoresheet-screen-v1');
var wakeLockObj = null;
function keepScreenOnEnabled() { return screenSetting.enabled(); }
function applyKeepScreenOn() {
  var on = keepScreenOnEnabled();
  if (window.AndroidScreen && typeof window.AndroidScreen.setKeepScreenOn === 'function') {
    window.AndroidScreen.setKeepScreenOn(on);
    return;
  }
  if (!on) {
    if (wakeLockObj) { try { wakeLockObj.release(); } catch (e) {} wakeLockObj = null; }
    return;
  }
  if (navigator.wakeLock && typeof navigator.wakeLock.request === 'function') {
    navigator.wakeLock.request('screen').then(function (wl) { wakeLockObj = wl; }).catch(function () {});
  }
}
document.addEventListener('visibilitychange', function () {
  if (document.visibilityState === 'visible' && keepScreenOnEnabled()) applyKeepScreenOn();
});
screenSetting.bind('chkKeepScreenOn', function () { applyKeepScreenOn(); });
applyKeepScreenOn();


/* ---------- 広告を消す買い切り（アプリ内課金） ----------
   購入状態はネイティブ側（AndroidBilling）が Google Play に確認し、
   window.__onAdsRemoved(true/false) で知らせる。購入済みなら全タブで広告を出さない。
   商品が未登録・ブラウザ表示などでは、ボタンを押しても落ちずに案内を出す。 */
function renderRemoveAdsState() {
  var btn = document.getElementById('btnRemoveAds');
  var st = document.getElementById('removeAdsStatus');
  if (btn) {
    btn.disabled = adsRemoved;
    btn.textContent = adsRemoved ? '✓ 広告は非表示になっています' : '🚫 広告を消す（買い切り）';
  }
  if (st && adsRemoved) st.textContent = '購入済みです。広告は表示されません。';
}
var billingFinish = null; /* 購入・復元の処理中表示の終了関数 */
function finishBillingBusy() {
  var f = billingFinish; billingFinish = null; if (f) f();
}
window.__onAdsRemoved = function (removed) {
  finishBillingBusy();
  adsRemoved = !!removed;
  renderRemoveAdsState();
  var active = document.querySelector('#tabs button.active');
  updateBannerVisibility(active ? active.dataset.tab : 'info');
};
window.__onRemoveAdsPrice = function (price) {
  var st = document.getElementById('removeAdsStatus');
  /* 復元・購入の結果表示を価格表示で上書きしない */
  if (st && !adsRemoved && price &&
      (!st.textContent || st.textContent.indexOf('価格：') === 0)) {
    st.textContent = '価格：' + price + '（買い切り・一度だけ）';
  }
};
window.__onBillingMessage = function (msg) {
  var st = document.getElementById('removeAdsStatus');
  if (st && msg) st.textContent = msg;
  finishBillingBusy();
};
function billingButtons() { return byIds(['btnRemoveAds', 'btnRestorePurchase']); }
document.getElementById('btnRemoveAds').addEventListener('click', function (e) {
  var finish = beginBusyAction('billing', e.currentTarget, billingButtons());
  if (!finish) return;
  billingFinish = finish;
  if (window.AndroidBilling && window.AndroidBilling.buyRemoveAds) {
    try { window.AndroidBilling.buyRemoveAds(); return; } catch (err) { /* 下の案内へ */ }
  }
  window.__onBillingMessage('この画面では購入できません。アプリからお試しください。');
});
document.getElementById('btnRestorePurchase').addEventListener('click', function (e) {
  var finish = beginBusyAction('billing', e.currentTarget, billingButtons());
  if (!finish) return;
  billingFinish = finish;
  if (window.AndroidBilling && window.AndroidBilling.restorePurchases) {
    try { window.AndroidBilling.restorePurchases(); return; } catch (err) { /* 下の案内へ */ }
  }
  window.__onBillingMessage('この画面では復元できません。アプリからお試しください。');
});
renderRemoveAdsState();

/* ---------- 音声入力の振動 ----------
   聞き取り開始・記録成功・取り消しの合図に振動させる設定（初期値はオン）。
   端末側で振動を切っている場合など、不要ならオフにできる */
var voiceVibrateSetting = onOffSetting('basketball-scoresheet-voice-vibrate-v1');
voiceVibrateSetting.bind('chkVoiceVibrate');

/* ---------- テーマカラー（設定タブで選択） ----------
   テーマは CSS 変数（--accent など）で切り替える。body の data-theme 属性が
   入口で、柄は #appbar の背景画像だけに付く。設定は localStorage（THEME_KEY）
   に保存し、バックアップの対象キーには含めない（背景設定と同じ扱い）。 */
var THEME_KEY = 'basketball-scoresheet-theme-v1';
var THEME_NAMES = ['asanoha', 'ichimatsu', 'shippou', 'kikkou', 'stripe', 'dot', 'argyle', 'chevron'];
var themeName = '';
var themeRaw = readText(THEME_KEY);
if (themeRaw && THEME_NAMES.indexOf(themeRaw) >= 0) themeName = themeRaw;
function applyTheme() {
  if (!document.body) return;
  if (themeName) document.body.setAttribute('data-theme', themeName);
  else document.body.removeAttribute('data-theme');
  var sws = document.querySelectorAll('.theme-swatch');
  for (var i = 0; i < sws.length; i++) {
    var v = sws[i].getAttribute('data-theme');
    var on = (themeName === '' && v === 'default') || v === themeName;
    if (on) sws[i].classList.add('selected'); else sws[i].classList.remove('selected');
  }
}
(function wireThemeSettings() {
  var sw = document.getElementById('themeSwatches');
  if (!sw) return;
  sw.addEventListener('click', function (ev) {
    var btn = ev.target && ev.target.closest ? ev.target.closest('.theme-swatch') : null;
    if (!btn) return;
    var v = btn.getAttribute('data-theme');
    themeName = (v && THEME_NAMES.indexOf(v) >= 0) ? v : '';
    writeText(THEME_KEY, themeName);
    applyTheme();
  });
})();
applyTheme();

/* ---------- 背景のカスタマイズ（一番後ろの背景だけ） ----------
   変えるのは body の背景だけ。公式シートの様式・白いカード類には触れない。
   写真は白かぶせ（60〜97%）を重ねるので、文字の読みにくさは出ない設計。
   設定は localStorage（BG_KEY）に保存し、バックアップの対象キーには含めない
   （端末ごとの見た目の設定なので）。 */
var BG_KEY = 'basketball-scoresheet-bg-v1';
var bgSetting = { kind: 'default', color: '', data: '', overlay: 85 };
try {
  var bgRaw = readText(BG_KEY);
  if (bgRaw) {
    var bgParsed = JSON.parse(bgRaw);
    if (bgParsed && (bgParsed.kind === 'color' || bgParsed.kind === 'image')) {
      bgSetting = {
        kind: bgParsed.kind,
        color: bgParsed.color || '',
        data: bgParsed.data || '',
        overlay: Math.min(97, Math.max(60, Number(bgParsed.overlay) || 85))
      };
    }
  }
} catch (e) {}
function saveBgSetting() { writeJson(BG_KEY, bgSetting); }
function applyBg() {
  var b = document.body;
  if (!b) return;
  b.style.backgroundImage = '';
  b.style.backgroundColor = '';
  b.style.backgroundSize = '';
  b.style.backgroundPosition = '';
  b.style.backgroundRepeat = '';
  b.style.backgroundAttachment = '';
  if (bgSetting.kind === 'color' && bgSetting.color) {
    b.style.backgroundColor = bgSetting.color;
  } else if (bgSetting.kind === 'image' && bgSetting.data) {
    var a = bgSetting.overlay / 100;
    b.style.backgroundColor = '#f4f6f8';
    b.style.backgroundImage = 'linear-gradient(rgba(255,255,255,' + a + '), rgba(255,255,255,' + a + ')), url("' + bgSetting.data + '")';
    b.style.backgroundSize = 'cover';
    b.style.backgroundPosition = 'center center';
    b.style.backgroundRepeat = 'no-repeat';
    b.style.backgroundAttachment = 'fixed';
  }
  var swatches = document.querySelectorAll('.bg-swatch');
  for (var i = 0; i < swatches.length; i++) {
    var v = swatches[i].getAttribute('data-bg');
    var on = (bgSetting.kind === 'default' && v === 'default') ||
             (bgSetting.kind === 'color' && v === bgSetting.color);
    if (on) swatches[i].classList.add('selected'); else swatches[i].classList.remove('selected');
  }
  var ov = document.getElementById('bgOverlay');
  if (ov) ov.value = bgSetting.overlay;
  var ovv = document.getElementById('bgOverlayVal');
  if (ovv) ovv.textContent = bgSetting.overlay + '%';
  var st = document.getElementById('bgStatus');
  if (st) {
    st.textContent = '現在の背景：' + (bgSetting.kind === 'image' ? '写真（白かぶせ ' + bgSetting.overlay + '%）'
      : bgSetting.kind === 'color' ? '色（' + bgSetting.color + '）' : 'デフォルト');
  }
}
var bgFinish = null; /* 背景写真選択の処理中表示の終了関数 */
function finishBgBusy() {
  var f = bgFinish; bgFinish = null; if (f) f();
}
window.__bgPicked = function (dataUrl) {
  finishBgBusy();
  if (!dataUrl) return;
  bgSetting = { kind: 'image', color: '', data: dataUrl, overlay: bgSetting.overlay || 85 };
  saveBgSetting();
  applyBg();
};
(function wireBgSettings() {
  var sw = document.getElementById('bgSwatches');
  if (sw) {
    sw.addEventListener('click', function (ev) {
      var btn = ev.target && ev.target.closest ? ev.target.closest('.bg-swatch') : null;
      if (!btn) return;
      var v = btn.getAttribute('data-bg');
      if (v === 'default') {
        bgSetting = { kind: 'default', color: '', data: '', overlay: bgSetting.overlay || 85 };
      } else {
        bgSetting = { kind: 'color', color: v, data: '', overlay: bgSetting.overlay || 85 };
      }
      saveBgSetting();
      applyBg();
    });
  }
  var pick = document.getElementById('btnBgPick');
  var fileInput = document.getElementById('bgFileInput');
  if (pick) {
    pick.addEventListener('click', function (e) {
      var finish = beginBusyAction('bg', e.currentTarget, byIds(['btnBgPick', 'btnBgReset']));
      if (!finish) return;
      bgFinish = finish;
      if (window.AndroidBg && typeof AndroidBg.pickImage === 'function') {
        AndroidBg.pickImage();
      } else if (fileInput) {
        fileInput.click();
      }
    });
  }
  if (fileInput) {
    fileInput.addEventListener('change', function () {
      var f = fileInput.files && fileInput.files[0];
      fileInput.value = '';
      if (!f) return;
      var url = URL.createObjectURL(f);
      var img = new Image();
      img.onload = function () {
        var maxDim = 1080;
        var scale = Math.min(1, maxDim / Math.max(img.width, img.height));
        var c = document.createElement('canvas');
        c.width = Math.max(1, Math.round(img.width * scale));
        c.height = Math.max(1, Math.round(img.height * scale));
        c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
        URL.revokeObjectURL(url);
        window.__bgPicked(c.toDataURL('image/jpeg', 0.82));
      };
      img.onerror = function () { URL.revokeObjectURL(url); finishBgBusy(); };
      img.src = url;
    });
  }
  var reset = document.getElementById('btnBgReset');
  if (reset) {
    reset.addEventListener('click', function () {
      bgSetting = { kind: 'default', color: '', data: '', overlay: 85 };
      saveBgSetting();
      applyBg();
    });
  }
  var ov = document.getElementById('bgOverlay');
  if (ov) {
    ov.addEventListener('input', function () {
      bgSetting.overlay = Math.min(97, Math.max(60, Number(ov.value) || 85));
      if (bgSetting.kind === 'image') { saveBgSetting(); applyBg(); }
      else {
        var ovv = document.getElementById('bgOverlayVal');
        if (ovv) ovv.textContent = bgSetting.overlay + '%';
        saveBgSetting();
      }
    });
  }
})();
applyBg();

/* ---------- 設定タブ：アプリ情報（バージョン表示と外部リンク） ---------- */
var HELP_URL = 'https://k3286.github.io/basketball-scoresheet/help.html';
var PRIVACY_URL = 'https://k3286.github.io/basketball-scoresheet/privacy-policy.html';
var FEEDBACK_URL = 'https://docs.google.com/forms/d/e/1FAIpQLSdjpb5M2tBvlSvaW4_9JNNCQXbIRAhSEvvzs9u5tfqqeKmGqQ/viewform';
function openExternal(url) {
  if (window.AndroidUpdate && AndroidUpdate.openUrl) { AndroidUpdate.openUrl(url); return; }
  window.open(url, '_blank');
}
(function wireSettingsInfo() {
  var v = document.getElementById('settingsVersion');
  if (v) v.textContent = APP_VERSION;
  var links = [['linkHelp', HELP_URL], ['linkPrivacy', PRIVACY_URL], ['linkFeedback', FEEDBACK_URL]];
  links.forEach(function (pair) {
    var el = document.getElementById(pair[0]);
    if (el) el.addEventListener('click', function () { openExternal(pair[1]); });
  });
})();

/* ---------- 音声入力（AndroidVoice ブリッジ） ----------
   ネイティブ側（MainActivity の VoiceBridge）が SpeechRecognizer で
   取得したテキストを window.onVoiceResult / window.onVoiceError で受け取る。
   記録タブのボタンはトグル式（タップで聞き取り開始、もう一度タップで
   終了。聞き取り中はひと言ごとに再開して連続入力できる）。各入力欄の
   横のマイクは dictation（タップ1回・ひと言のみ）を行う。 */
var voiceTeam = 'A';        // 音声コマンドの対象チーム
var voiceMode = 'command';  // 'command' | 'dictation'
var voiceFieldEl = null;    // dictation の入力先フィールド
var voiceSessionOn = false; // 記録タブのボタンで聞き取り中かどうか
var voiceListening = false; // 認識セッションが動いているかどうか
var voiceRestartTimer = null; // 聞き取り中の再開タイマー
var voiceSessionBaseCount = 0; // 聞き取り開始時点の記録件数（この聞き取りで何件入ったかの起点）
var voiceLastSessionCount = 0; // 直前に終わった聞き取りで記録できた件数
var voiceSessionEndedAt = 0; // 直前の聞き取りが終わった時刻（終了直後の遅延エラーの判定用）
var voiceSessionFailed = false; // この聞き取りで解釈・記録できなかった発話や認識エラーがあったか
var voiceSessionErrorCode = null; // この聞き取りで最後に起きた認識エラーのコード（終了時の締め表示用）

var voiceToastTimer = null;
function voiceStatus(msg, toastText) {
  var el = document.getElementById('voiceStatus');
  if (el) el.textContent = msg || '';
  /* 結果も失敗も大きく一瞬表示する（体育館でも見やすく）。
     小さなステータス欄だけでは、記録できなかったときに気づけない。
     ただし聞き取りセッション中の発話ごとの失敗は、頻繁に出ると
     うるさいため voiceFailStatus 側で抑える（終了時にまとめて知らせる）。
     toastText があればそれを主役としてそのまま出す（記録内容の要約用） */
  if (msg) {
    showVoiceToast(toastText || msg.replace(/^音声:『[^』]*』→ /, ''));
  }
}
function showVoiceToast(text) {
  var t = document.getElementById('voiceToast');
  if (!t) return;
  t.textContent = text;
  t.style.display = 'block';
  if (voiceToastTimer) clearTimeout(voiceToastTimer);
  voiceToastTimer = setTimeout(function () { t.style.display = 'none'; }, 2600);
}
/* AndroidVoice ブリッジにメソッドがあるか（アプリ外の環境では false） */
function voiceBridgeHas(name) {
  return !!(window.AndroidVoice && typeof window.AndroidVoice[name] === 'function');
}

/* AndroidVoice ブリッジのメソッドを安全に呼ぶ。無い環境・例外時は false */
function callVoiceBridge(name) {
  if (!voiceBridgeHas(name)) return false;
  try {
    var args = Array.prototype.slice.call(arguments, 1);
    window.AndroidVoice[name].apply(window.AndroidVoice, args);
    return true;
  } catch (e) {
    return false;
  }
}

function voiceAvailable() {
  return voiceBridgeHas('startRecognition');
}
function teamLabel(t) {
  var team = S.teams[t];
  return team.color || team.name || ('チーム' + t);
}
function setVoiceTeam(t) {
  voiceTeam = t;
  /* 両チーム常時表示のため、音声の対象チームはパネルの枠で示す */
  applyVoiceTarget();
  var a = document.getElementById('voiceTeamA');
  var b = document.getElementById('voiceTeamB');
  if (a) a.classList.toggle('active', t === 'A');
  if (b) b.classList.toggle('active', t === 'B');
  var lbl = document.getElementById('voiceTeamLabel');
  if (lbl) lbl.textContent = 'チーム' + t + '（' + teamLabel(t) + '）';
}
/* 認識セッションを1回開始する（ブリッジ呼び出しのみ。状態表示は呼び出し側） */
function callStartRecognition() {
  voiceListening = callVoiceBridge('startRecognition');
  return voiceListening;
}

/* 認識を止める。stopRecognition が無い環境では何もしない
   （進行中の発話は捨てられ、認識済みの結果は既に処理されている） */
function callStopRecognition() {
  voiceListening = false;
  callVoiceBridge('stopRecognition');
}

/* 振動フィードバック：アプリ内ではネイティブブリッジを最優先する。
   Android WebView の navigator.vibrate は「true を返すのに実際には
   振動しない」ことがあり、それを優先するとブリッジ側のフォールバックが
   永遠に発動せず実機で振動しなかった（1.79/1.46 の実機報告で判明）。
   ブリッジが無い環境（ブラウザ等）でのみ navigator.vibrate を使う。
   設定タブで「音声入力の振動」がオフのときは一切振動しない */
function voiceVibrate(ms) {
  if (!voiceVibrateSetting.enabled()) return;
  if (callVoiceBridge('vibrate', ms)) return;
  try { if (navigator.vibrate) navigator.vibrate(ms); } catch (e) {}
}

/* 記録が入ったときの振動：短い2連パルスにする。20ms の単発では
   実機で気づけなかった（1.48 の実機報告）ため、開始時の単発（50ms）と
   区別できる形で、確実に気づける強さにした */
function voiceVibrateRecorded() {
  voiceVibrate(40);
  setTimeout(function () { voiceVibrate(40); }, 130);
}

/* 記録件数（得点＋ファウル＋タイムアウト）。音声で記録が1件入ったかの判定に使う */
function voiceRecordCount() {
  var n = (S.events || []).length + (S.fouls || []).length;
  TEAMS.forEach(function (t) {
    var byQ = (S.timeouts || {})[t] || {};
    Object.keys(byQ).forEach(function (q) { n += (byQ[q] || []).length; });
  });
  return n;
}

function voiceErrorMessage(code) {
  if (code === -1 || code === 9) return 'マイクの使用が許可されていません。端末の設定で許可してください';
  if (code === -2) return '音声認識サービスが利用できません';
  return '音声認識できませんでした';
}

/* dictation 用（入力欄横の小さいマイク）：タップ1回でひと言だけ聞き取る */
function startVoice() {
  if (!voiceAvailable()) {
    voiceStatus('音声入力はこの環境では使えません（Androidアプリで開いてください）');
    return;
  }
  voiceMode = 'dictation';
  voiceStatus('音声入力中…話してください');
  if (!callStartRecognition()) {
    voiceStatus('音声入力を開始できませんでした');
  }
}

/* ---------- 記録タブのトグル式音声入力 ----------
   ボタンをタップすると聞き取りを始め、もう一度タップすると終了する。
   聞き取り中は、ひと言認識するたびに自動で再開するので、続けて
   何件も入れられる（旧・長押し式は実機で「難しい操作」との声があり、
   2026-12-05 にトグル式へ変更した）。 */
var VOICE_RESTART_MS = 150;  // 結果・エラー処理の後に再開するまでの間隔
var voiceBtnLabel = null;    // ボタンの通常時の表示（復元用）

function setVoiceButtonListening(on) {
  var btn = document.getElementById('btnVoice');
  if (!btn) return;
  if (voiceBtnLabel === null) voiceBtnLabel = btn.textContent;
  btn.classList.toggle('listening', on);
  if (on) {
    /* 先頭の ● は CSS アニメーションで点滅させる（.rec-dot） */
    btn.innerHTML = '<span class="rec-dot">●</span> 聞き取り中…タップで終了';
  } else {
    btn.textContent = voiceBtnLabel;
  }
}

/* ボタンのタップで開始／終了を切り替える */
function toggleVoiceSession() {
  if (voiceSessionOn) endVoiceSession();
  else startVoiceSession();
}

function startVoiceSession() {
  if (voiceSessionOn) return;
  if (!voiceAvailable()) {
    voiceStatus('音声入力はこの環境では使えません（Androidアプリで開いてください）');
    return;
  }
  voiceSessionOn = true;
  voiceSessionBaseCount = voiceRecordCount();
  voiceSessionFailed = false;
  voiceSessionErrorCode = null;
  voiceMode = 'command';
  voiceFieldEl = null;
  setVoiceButtonListening(true);
  voiceVibrate(50);
  voiceStatus('音声入力中…「4番 2点」のように話してください');
  if (!callStartRecognition()) {
    endVoiceSession();
    voiceStatus('音声入力を開始できませんでした');
  }
}

/* この聞き取り（継続中）で記録できた件数。
   聞き取り中の「取り消し」で開始前の件数を下回ることがあるため 0 未満にしない */
function voiceSessionRecordCount() {
  return Math.max(0, voiceRecordCount() - voiceSessionBaseCount);
}

function endVoiceSession() {
  if (!voiceSessionOn) return;
  voiceSessionOn = false;
  if (voiceRestartTimer) { clearTimeout(voiceRestartTimer); voiceRestartTimer = null; }
  setVoiceButtonListening(false);
  callStopRecognition();
  /* この聞き取りで記録できた件数を覚えておく。終了直後に遅れて届く
     エラー（停止処理に伴うもの）で「認識できなかった」と誤って
     表示しないための判定に使う */
  voiceLastSessionCount = voiceSessionRecordCount();
  voiceSessionEndedAt = Date.now();
  /* 1件以上入った聞き取りは、締めに件数を出す（最後のエラー表示等で
     成功が無かったかのように見せないため） */
  if (voiceLastSessionCount > 0) {
    voiceStatus(voiceLastSessionCount + '件記録しました');
  } else if (voiceSessionFailed) {
    /* 記録ゼロで、解釈できない発話や認識エラーがあった聞き取りは、
       最後に1回だけまとめて知らせる（セッション中は失敗表示を
       出さない代わり。何も話さなかった聞き取りでは出さない） */
    voiceStatus(voiceSessionErrorCode != null
      ? voiceErrorMessage(voiceSessionErrorCode) + '（エラー ' + voiceSessionErrorCode + '）'
      : '音声認識できませんでした');
  }
}

/* 聞き取り中だけ、結果・エラーの後に聞き取りを再開する */
function scheduleVoiceRestart() {
  if (!voiceSessionOn || voiceRestartTimer) return;
  voiceRestartTimer = setTimeout(function () {
    voiceRestartTimer = null;
    if (!voiceSessionOn) return;
    if (!callStartRecognition()) {
      endVoiceSession();
      voiceStatus('音声入力を開始できませんでした');
    }
  }, VOICE_RESTART_MS);
}

/* 全角→半角、漢数字→数字に正規化し、空白と句読点を除く */
var KANJI_DIGITS = { '〇': 0, '零': 0, '一': 1, '二': 2, '三': 3, '四': 4, '五': 5, '六': 6, '七': 7, '八': 8, '九': 9 };
function kanjiNumberToInt(s) {
  if (!/^[〇零一二三四五六七八九十]+$/.test(s)) return null;
  var total = 0, current = 0, seen = false;
  for (var i = 0; i < s.length; i++) {
    var ch = s.charAt(i);
    if (ch === '十') { total += (current === 0 ? 1 : current) * 10; current = 0; seen = true; }
    else if (Object.prototype.hasOwnProperty.call(KANJI_DIGITS, ch)) { current = KANJI_DIGITS[ch]; seen = true; }
  }
  return seen ? total + current : null;
}
function normalizeVoiceText(text) {
  var s = String(text == null ? '' : text);
  s = s.replace(/[０-９Ａ-Ｚａ-ｚ]/g, function (c) {
    return String.fromCharCode(c.charCodeAt(0) - 0xFEE0);
  });
  s = s.replace(/[〇零一二三四五六七八九十]+/g, function (m) {
    var n = kanjiNumberToInt(m);
    return n === null ? m : String(n);
  });
  /* 音声認識が長音を「ウ／イ」で返す場合（ツウ・つう・スリイ等）を
     「ー」表記にそろえる（この正規化は音声コマンド専用） */
  s = s.replace(/(ツ|つ)[ウゥうぅ]/g, '$1ー');
  s = s.replace(/スリ[イィいぃ]/g, 'スリー');
  s = s.replace(/すり[イィいぃ]/g, 'すりー');
  s = s.replace(/[\s、。,,]+/g, '');
  return s;
}

function findPlayerIdxByNo(team, no) {
  var players = S.teams[team].players;
  for (var i = 0; i < players.length; i++) {
    if (players[i].no !== '' && Number(players[i].no) === no) return i;
  }
  return -1;
}

/* 音声コマンド用：タイムアウト経過分の上限（通常Qはクォーター長、延長は5分）。
   toMaxMin と同じ規則だが、音声まわりは単体テストで切り出して使うため、
   S だけから計算できる形でここにも置く */
function voiceToMaxMin() {
  /* 音声まわりは単体テストで切り出して使うため、isOT に頼らずここで判定する */
  var q = String(S.quarter);
  if (q === 'OT' || q === 'OT2' || q === 'OT3') return 5;
  return Number(S.game && S.game.qLen) === 8 ? 8 : 10;
}

/* 文頭のチーム色（白＝Aチーム、青＝Bチームで固定）を取り出す。
   「白の4番2点」「青 4番 ファウル」「白チーム タイムアウト」のように、
   色のあとに「の」「チーム」「のチーム」が付いてもよい（空白は正規化で除去済み）。
   色が無ければ null、あれば { team, rest }（rest は色を取り除いた残り）を返す */
var VOICE_COLOR_TEAMS = { '白': 'A', 'しろ': 'A', 'シロ': 'A', '青': 'B', 'あお': 'B', 'アオ': 'B' };
function parseVoiceColorPrefix(s) {
  var m = s.match(/^(白|しろ|シロ|青|あお|アオ)(のチーム|チーム|の)?/);
  if (!m) return null;
  return { team: VOICE_COLOR_TEAMS[m[1]], rest: s.slice(m[0].length) };
}
/* 対象チームを切り替えたときのフィードバック（色指定・A/B指定で共通） */
function reportVoiceTeamSwitch(heard, t) {
  voiceStatus(heard + '対象チームをチーム' + t + '（' + teamLabel(t) + '）に切り替えました');
}

/* 記録できたときの表示：解釈した内容の要約（「白4番 2点」の形＝
   色名＋背番号＋内容）をトーストの主役にして大きく出す。聞き取り中に
   画面をちらっと見ただけで、何が記録されたか一目で分かるようにする。
   ステータス欄には聞き取った文＋要約＋「を記録しました」を残す */
function voiceRecordedStatus(heard, summary) {
  voiceStatus(heard + summary + ' を記録しました', summary);
}

/* 取り消しコマンドの言葉（正規化後の文全体がこのどれかと一致したときだけ
   取り消す。「取り消し」を含むだけの別の発話では取り消さない） */
var VOICE_UNDO_WORDS = ['取り消し', 'とりけし', 'トリケシ', '取り消して', 'とりけして',
  'キャンセル', 'きゃんせる'];

/* 取り消しコマンド用：直前の記録を1件だけ元に戻す。
   既存の undo()（「元に戻す」ボタンと同じ）を使う。取り消せたら振動して true */
function voiceUndoLastRecord() {
  if (typeof undo !== 'function' || !(S.history || []).length) return false;
  undo();
  voiceVibrate(40);
  return true;
}

/* 発話が記録に結びつかなかったときの失敗表示。
   聞き取りセッション中は出さない：解釈できない発話や言い間違いのたびに
   大きく表示されると、体育館では頻繁でうるさいという実機の声があった
   （2026-12-06）。セッション中は無言で飛ばして聞き取りを続け、失敗が
   あったことだけ覚えておき、終了時に記録が0件だった場合に限り
   endVoiceSession が最後に1回だけまとめて知らせる。
   セッション外（終了直後に遅れて届いた結果など）では従来どおり表示する。
   取り消しコマンドへの応答やチーム切替の表示は「失敗」ではないので、
   この関数を通さず voiceStatus でそのまま出す */
function voiceFailStatus(msg) {
  if (voiceSessionOn) { voiceSessionFailed = true; return; }
  voiceStatus(msg);
}

/* 音声で得点を記録する共通処理（言い方の分岐ごとに重複していた
   3ポイント可否・選手検索・記録・表示を集約）。
   use3pt が false のときだけ3点を止める（一般用は常時3点あり） */
function recordVoiceScore(heard, no, pts, summary) {
  if (pts === 3 && S.game.use3pt === false) {
    voiceFailStatus(heard + '3ポイントは採用されていません（試合情報タブで有効にしてください）');
    return;
  }
  var idx = findPlayerIdxByNo(voiceTeam, no);
  if (idx < 0) { voiceFailStatus(heard + no + '番の選手が登録されていません'); return; }
  if (addScore(voiceTeam, idx, pts)) voiceRecordedStatus(heard, summary);
  else voiceFailStatus(heard + '記録しませんでした');
}
/* 発話からファウルの種別を決める（フリースロー本数つき） */
function voiceFoulType(s, fft) {
  if (s.indexOf('アンスポ') !== -1) return 'U' + (fft >= 1 && fft <= 2 ? fft : '');
  if (s.indexOf('テクニカル') !== -1) return 'T1';
  if (s.indexOf('ディスクォリファイイング') !== -1) return 'D';
  return 'P' + (fft >= 1 && fft <= 3 ? fft : '');
}
/* 音声でファウルを記録する共通処理 */
function recordVoiceFoul(heard, no, ftype) {
  var idx = findPlayerIdxByNo(voiceTeam, no);
  if (idx < 0) { voiceFailStatus(heard + no + '番の選手が登録されていません'); return; }
  if (addFoul(voiceTeam, idx, ftype)) {
    voiceRecordedStatus(heard, teamLabel(voiceTeam) + no + '番 ファウル（' + ftype + '）');
  } else voiceFailStatus(heard + '記録しませんでした');
}

function handleVoiceCommand(rawText) {
  var heard = '音声:『' + rawText + '』→ ';
  var s = normalizeVoiceText(rawText);
  var m;
  /* 取り消しコマンド：「取り消し」「キャンセル」とだけ言ったら、
     直前の記録を1件取り消す（間違えたときに言い直せるように） */
  if (VOICE_UNDO_WORDS.indexOf(s) !== -1) {
    if (voiceUndoLastRecord()) {
      voiceStatus(heard + '直前の記録を取り消しました', '取り消しました');
    } else {
      voiceStatus(heard + '取り消せる記録がありません');
    }
    return;
  }
  /* チーム色の指定：文頭に色があれば対象チームを切り替えてから、残りを通常どおり解釈する。
     切り替えは voiceTeam に残るので、続く色なしコマンドも同じチームに記録される。
     色だけで終わる発話は、チーム切替として扱う */
  var cp = parseVoiceColorPrefix(s);
  var hadColor = !!cp;
  if (cp) {
    setVoiceTeam(cp.team);
    if (!cp.rest) { reportVoiceTeamSwitch(heard, cp.team); return; }
    s = cp.rest;
    heard += (cp.team === 'A' ? '白' : '青') + '（チーム' + cp.team + '）: ';
  }
  /* チーム切替：「Aチーム」「エーチーム」「チームB」など */
  m = s.match(/([ABエービー])チーム/) || s.match(/チーム([ABエービー])/);
  if (m) {
    var nt = (m[1] === 'A' || m[1] === 'エー') ? 'A' : 'B';
    setVoiceTeam(nt);
    reportVoiceTeamSwitch(heard, nt);
    return;
  }
  /* タイムアウト：「タイムアウト 6分」で経過分まで記録する。
     分が無い場合は経過分ピッカーを開く（前半2回・後半3回・延長3枠まで） */
  if (s.indexOf('タイムアウト') !== -1) {
    if (timeoutTaken(voiceTeam, S.quarter)) {
      voiceFailStatus(heard + 'チーム' + voiceTeam + 'は、この区分のタイムアウトを使い切っています');
      return;
    }
    var tomin = s.match(/(\d+)分/);
    if (tomin) {
      var maxVoiceMin = voiceToMaxMin();
      if (Number(tomin[1]) > maxVoiceMin) {
        voiceFailStatus(heard + '経過' + tomin[1] + '分は上限（' + maxVoiceMin + '分）を超えるため、タイムアウトを記録しませんでした');
        return;
      }
      if (addTimeout(voiceTeam, Number(tomin[1]))) {
        voiceRecordedStatus(heard, teamLabel(voiceTeam) + ' タイムアウト（' +
          (String(S.quarter).indexOf('OT') === 0 ? S.quarter : 'Q' + S.quarter) +
          ' 経過' + tomin[1] + '分）');
      } else {
        voiceFailStatus(heard + '記録しませんでした');
      }
    } else {
      openToModal(voiceTeam);
      voiceStatus(heard + 'チーム' + voiceTeam + 'のタイムアウトです。経過分を選んでください');
    }
    return;
  }
  /* ファウル：種別とフリースロー本数も声で指定できる
     「7番 ファウル」→P、「7番 ファウル 2本」→P2、
     「7番 アンスポ 2本」→U2、「7番 テクニカル」→T1、
     「7番 ディスクォリファイイング」→D */
  m = s.match(/(\d+)番/);
  if (m && /(ファウル|ファール|アンスポ|テクニカル|ディスクォリファイイング)/.test(s)) {
    var ftn = s.match(/(\d+)本/);
    recordVoiceFoul(heard, Number(m[1]), voiceFoulType(s, ftn ? Number(ftn[1]) : 0));
    return;
  }
  /* フリースロー（1点） */
  m = s.match(/(\d+)番.*フリースロー/);
  if (m) {
    recordVoiceScore(heard, Number(m[1]), 1,
      teamLabel(voiceTeam) + m[1] + '番 フリースロー 1点');
    return;
  }
  /* 得点（カタカナ・ひらがなの言い方）：「4番 スリー」→3点、「4番 ツー」→2点。
     音声認識がひらがなで返す場合（すりー／つー）も同じに扱う */
  m = s.match(/(\d+)番.*(スリー|すりー|ツー|つー)/);
  if (m) {
    var kpts = (m[2] === 'スリー' || m[2] === 'すりー') ? 3 : 2;
    recordVoiceScore(heard, Number(m[1]), kpts,
      teamLabel(voiceTeam) + m[1] + '番 ' + kpts + '点');
    return;
  }
  /* 得点：「4番 2点」「4番 2ポイント」 */
  m = s.match(/(\d+)番[^\d]*(\d+)(点|ポイント|ポインツ)/);
  if (m) {
    var pts = Number(m[2]);
    if (pts < 1 || pts > 3) { voiceFailStatus(heard + '解釈できませんでした'); return; }
    recordVoiceScore(heard, Number(m[1]), pts,
      teamLabel(voiceTeam) + m[1] + '番 ' + pts + '点');
    return;
  }
  /* 得点（数字だけの言い方）：「4番2」→2点、「4番1」→1点。
     音声認識が「ツー」を数字の「2」に変換して返すことがあり、その場合は
     「点」が付かない。番号＋数字だけの発話に限って得点として受け付ける
     （「ファウル」等の語がある発話は上の分岐が先に処理する） */
  m = s.match(/^(\d+)番(\d+)(ポイント|ポインツ)?$/);
  if (m) {
    var bpts = Number(m[2]);
    if (bpts < 1 || bpts > 3) { voiceFailStatus(heard + '解釈できませんでした'); return; }
    recordVoiceScore(heard, Number(m[1]), bpts,
      teamLabel(voiceTeam) + m[1] + '番 ' + bpts + '点');
    return;
  }
  /* 色つきで「番」を省略した言い方：「白4、2点」「白4 2点」「白42点」
     （区切りは正規化で除去済みなので、残りは数字列＋「点」になる）。
     点数は1〜3点のみ有効なので、「点」の直前の1桁が点数、その前が
     背番号と解釈する（「白123点」→12番3点）。点数が4以上になる形
     （「白4点」「白44点」）や背番号が取れない形は記録しない。
     色なしの発話では誤認を避けるため受け付けない */
  if (hadColor) {
    m = s.match(/^(\d+)(点|ポイント|ポインツ)$/);
    if (m) {
      var digits = m[1];
      var cpts = Number(digits.charAt(digits.length - 1));
      if (digits.length < 2 || cpts < 1 || cpts > 3) {
        voiceFailStatus(heard + '解釈できませんでした');
        return;
      }
      var cno = Number(digits.slice(0, -1));
      recordVoiceScore(heard, cno, cpts,
        teamLabel(voiceTeam) + cno + '番 ' + cpts + '点');
      return;
    }
    /* 色つき・番省略のファウル／フリースロー／スリー・ツー：
       「白4ファウル」「白4ファウル2本」「白4スリー」など */
    m = s.match(/^(\d+)(ファウル|ファール|アンスポ|テクニカル|ディスクォリファイイング)(?:(\d+)本)?$/);
    if (m) {
      recordVoiceFoul(heard, Number(m[1]),
        voiceFoulType(s, m[3] ? Number(m[3]) : 0));
      return;
    }
    m = s.match(/^(\d+)フリースロー$/);
    if (m) {
      recordVoiceScore(heard, Number(m[1]), 1,
        teamLabel(voiceTeam) + m[1] + '番 フリースロー 1点');
      return;
    }
    m = s.match(/^(\d+)(スリー|すりー|ツー|つー)$/);
    if (m) {
      var cpts2 = (m[2] === 'スリー' || m[2] === 'すりー') ? 3 : 2;
      recordVoiceScore(heard, Number(m[1]), cpts2,
        teamLabel(voiceTeam) + m[1] + '番 ' + cpts2 + '点');
      return;
    }
  }
  voiceFailStatus(heard + '解釈できませんでした');
}

window.onVoiceResult = function (text) {
  voiceListening = false;
  if (voiceMode === 'dictation') {
    var el = voiceFieldEl;
    voiceMode = 'command';
    voiceFieldEl = null;
    if (el && document.contains(el)) {
      el.value = text;
      // 既存の保存ハンドラ（oninput / 委譲リスナー）を発火させる
      el.dispatchEvent(new Event('input', { bubbles: true }));
      voiceStatus('音声:『' + text + '』を入力しました');
    } else {
      voiceStatus('入力先の欄が見つかりませんでした');
    }
    return;
  }
  var before = voiceRecordCount();
  handleVoiceCommand(text);
  /* 記録が1件入ったときだけ振動させる（2連パルス）
     （解釈できなかった・記録されなかった場合は振動しない） */
  if (voiceRecordCount() > before) voiceVibrateRecorded();
  /* 聞き取り中なら、続けて話せるよう聞き取りを再開する */
  scheduleVoiceRestart();
};
window.onVoiceError = function (code) {
  voiceListening = false;
  var wasDictation = (voiceMode === 'dictation');
  voiceMode = 'command';
  voiceFieldEl = null;
  var fatal = (code === -1 || code === 9 || code === -2);
  if (!wasDictation && voiceSessionOn) {
    if (fatal) {
      /* 権限拒否・認識サービス不可は続けられないので聞き取りを終える */
      endVoiceSession();
      voiceStatus(voiceErrorMessage(code) + '（エラー ' + code + '）');
    } else {
      /* 聞き取れなかっただけなら、聞き取りは続ける。セッション中は
         失敗表示を出さない（記録の有無にかかわらず）。失敗の事実と
         コードだけ覚えておき、終了時に記録が0件だった場合に限り
         endVoiceSession が最後に1回だけまとめて知らせる */
      voiceSessionFailed = true;
      voiceSessionErrorCode = code;
      scheduleVoiceRestart();
    }
    return;
  }
  if (!wasDictation && voiceSessionEndedAt &&
      (Date.now() - voiceSessionEndedAt) < 3000) {
    /* 聞き取りを終えた直後に遅れて届くエラーは、認識を止めたことに
       伴うもの（この時点で認識は動いていない）。終了操作が原因の
       エラーを「認識できなかった」と表示すると、それまでの成功が
       無かったかのように見えるため、表示しない */
    return;
  }
  voiceStatus(voiceErrorMessage(code) + '（エラー ' + code + '）');
};

/* 記録タブの音声ボタンはトグル式：タップで聞き取り開始、もう一度
   タップで終了する */
(function () {
  var btn = document.getElementById('btnVoice');
  if (!btn) return;
  btn.addEventListener('click', function () { toggleVoiceSession(); });
})();
document.getElementById('voiceTeamA').addEventListener('click', function () { setVoiceTeam('A'); });
document.getElementById('voiceTeamB').addEventListener('click', function () { setVoiceTeam('B'); });
/* 各入力欄の横のマイクボタン（dictation）：同じ label / td / row 内の最初の input を入力先にする */
document.addEventListener('click', function (e) {
  var b = e.target.closest('.mic-btn');
  if (!b) return;
  e.preventDefault();
  var scope = b.closest('label, td, .row') || b.parentElement;
  var input = scope ? scope.querySelector('input') : null;
  if (!input) { voiceStatus('入力先の欄が見つかりませんでした'); return; }
  voiceFieldEl = input;
  startVoice();
});

/* ---------- メンバー表のOCR取り込み（AndroidOcr ブリッジ） ----------
   大会で渡されるメンバー表（紙）を撮影／写真選択し、ネイティブ側
   （MainActivity の OcrBridge）が用意したプレビューで「読み取る範囲」を
   枠で選んでから、ML Kit（日本語・モデル同梱版）で読み取った
   行テキスト＋座標を window.onOcrResult(json) で受け取る。
   範囲選択では、公式スコアシートの写真から片方のチームの選手表だけを
   囲んで取り込むこともできる（パースはメンバー表形式とスコアシート
   選手表形式の両対応）。
   行を y 座標で表の行にまとめ直し、背番号・氏名・ライセンス下3桁を抽出。
   登録前に必ず確認画面（モーダル）で編集でき、抽出できなかった生テキストは
   捨てずに「読み取れなかった行」として参考表示する。
   認識は端末内で完結し、写真や名前が外部に送信されることはない。 */
var ocrTeam = 'A';     // 取り込み先チーム（ボタンを押した側）
var ocrRawTexts = [];  // データ行にできなかった生テキスト

function ocrAvailable() {
  return !!(window.AndroidOcr &&
    typeof window.AndroidOcr.capture === 'function' &&
    typeof window.AndroidOcr.pick === 'function' &&
    typeof window.AndroidOcr.recognizeFull === 'function' &&
    typeof window.AndroidOcr.recognizeRegion === 'function' &&
    typeof window.AndroidOcr.cancelImage === 'function');
}

/* 全角の数字・英字を半角へ、丸数字（①〜㊿）を通常の数字へ
   （氏名の漢字・かなはそのまま）。丸数字の背番号表記にも対応する */
function ocrNormalize(s) {
  return String(s == null ? '' : s)
    .replace(/[０-９Ａ-Ｚａ-ｚ]/g, function (c) {
      return String.fromCharCode(c.charCodeAt(0) - 0xFEE0);
    })
    .replace(/[⓪①-⑳㉑-㉟㊱-㊿]/g, function (c) {
      var code = c.charCodeAt(0);
      if (code === 0x24EA) return '0';                    // ⓪
      if (code <= 0x2473) return String(code - 0x2460 + 1); // ①〜⑳
      if (code <= 0x325F) return String(code - 0x3251 + 21); // ㉑〜㉟
      return String(code - 0x32B1 + 36);                  // ㊱〜㊿
    });
}

/* 表の1行（セル文字列の配列）をトークン列にする共通処理。
   空白で区切ったうえで、各トークンを「数字の連続」と「数字以外」の
   境界でも分割する。ML Kit は列の間隔が狭い表だと数字と氏名を
   くっつけて読むことがあり（例：「123さくらはな4」が1トークン）、
   空白区切り前提だと背番号が取れず行ごと捨ててしまうため。
   ハイフン等でつながった数字列（ライセンス番号の区切り表記）は
   分割前に1つの数字列へ戻す。 */
function ocrTokens(cells) {
  var tokens = [];
  ocrNormalize(cells.join(' ')).split(/[\s　]+/).forEach(function (tok) {
    if (tok === '') return;
    var joined = tok;
    while (/(\d)[\-‐―－・.](\d)/.test(joined)) {
      joined = joined.replace(/(\d)[\-‐―－・.](\d)/g, '$1$2');
    }
    joined.match(/\d+|\D+/g).forEach(function (part) { tokens.push(part); });
  });
  return tokens;
}

/* ML Kit の行要素を、y 座標の重なりで「表の1行」にまとめ直す。
   戻り値は、行ごとに x 順に並んだセル文字列の配列。 */
function ocrGroupRows(lines) {
  var items = (lines || []).map(function (l) {
    return {
      text: String(l.text == null ? '' : l.text),
      left: Number(l.left) || 0, top: Number(l.top) || 0,
      right: Number(l.right) || 0, bottom: Number(l.bottom) || 0
    };
  }).filter(function (l) { return l.text.trim() !== ''; });
  items.sort(function (a, b) {
    var ca = (a.top + a.bottom) / 2, cb = (b.top + b.bottom) / 2;
    return ca - cb || a.left - b.left;
  });
  var groups = [];
  items.forEach(function (it) {
    var g = groups.length ? groups[groups.length - 1] : null;
    if (g) {
      var overlap = Math.min(g.bottom, it.bottom) - Math.max(g.top, it.top);
      var minH = Math.min(g.bottom - g.top, it.bottom - it.top);
      if (minH > 0 && overlap > minH * 0.3) {
        g.cells.push(it);
        g.top = Math.min(g.top, it.top);
        g.bottom = Math.max(g.bottom, it.bottom);
        return;
      }
    }
    groups.push({ top: it.top, bottom: it.bottom, cells: [it] });
  });
  return groups.map(function (g) {
    g.cells.sort(function (a, b) { return a.left - b.left; });
    return g.cells.map(function (c) { return c.text; });
  });
}

/* 氏名の前後に紛れ込んだ表の枠線由来の記号を取り除く。
   縦棒（| │ ｜ など）は枠線そのものが文字として読まれたもの。
   l / I は、隣が日本語文字のときだけ枠線の読み違いとみなす
   （英字の名前の頭文字を消さないため）。除去は先頭・末尾だけ。 */
function ocrCleanName(name) {
  var s = String(name || '');
  s = s.replace(/^[|│｜¦┃┆┇┊┋╎╏║▏▕]+/, '');
  s = s.replace(/[|│｜¦┃┆┇┊┋╎╏║▏▕]+$/, '');
  s = s.replace(/^[lI](?=[ぁ-んァ-ヶ一-龠々ー])/, '');
  s = s.replace(/([ぁ-んァ-ヶ一-龠々ー])[lI]$/, '$1');
  return s;
}

/* 見出し・注記らしい行か（データ行にせず参考表示へ回す） */
function ocrIsHeaderName(name) {
  return /メンバー表|選手氏名|背番号|ライセンス|氏名|出場時限|ファウル|タイム|コーチ|大会|提出|Player/i.test(name);
}

/* 表の1行（セル文字列の配列）から 背番号・氏名・ライセンス下3桁 を抽出する。
   列の並びは「表のNO.／ライセンス下3桁／選手名／背番号」が基本で、
   表のNO.が無い表（ライセンス／選手名／背番号）もある。背番号・氏名・
   ライセンスの順の表も読めるよう、氏名に対する数字の位置で判定する：
   氏名より後ろに1〜2桁があればそれが背番号（氏名より前の1〜2桁は
   表のNO.として無視）、無ければ氏名より前の1〜2桁を背番号とする。
   全部そろっていなくても、読み取れた項目だけの部分行として拾う
   （足りない項目は確認画面で手直しできる）。何も取れない行だけ null。 */
function ocrParseRow(cells) {
  var tokens = ocrTokens(cells);
  // ライセンスのマスが1桁ずつ読まれただけの行（数字だけが3つ以上）は
  // 背番号ではなくライセンス下3桁として拾う
  if (tokens.length >= 3 && tokens.every(function (t) { return /^\d$/.test(t); })) {
    return { no: '', name: '', license: tokens.join('').slice(-3) };
  }
  var license = '', nameParts = [], nameFirst = -1, nameLast = -1;
  var smallNums = [];  // 1〜2桁の数字（表のNO.か背番号かは位置で決める）
  tokens.forEach(function (tok, i) {
    if (/^\d{1,2}$/.test(tok)) {
      smallNums.push({ tok: tok, i: i });
    } else if (license === '' && /^\d{3,}$/.test(tok)) {
      // 3桁以上の数字列があればライセンス番号とみなし下3桁
      license = tok.slice(-3);
    } else if (!/^\d+$/.test(tok) && /[A-Za-zぁ-んァ-ヶ一-龠々ー]/.test(tok)) {
      // 記号だけの断片（「No.4」の「.」など）は氏名に入れない
      nameParts.push(tok);
      if (nameFirst < 0) nameFirst = i;
      nameLast = i;
    }
  });
  var name = ocrCleanName(nameParts.join(''));
  if (ocrIsHeaderName(name)) return null;
  var no = '';
  if (smallNums.length) {
    var after = smallNums.filter(function (s) { return nameLast >= 0 && s.i > nameLast; });
    // 氏名より後ろの1〜2桁が背番号。氏名が無い行は最初の1〜2桁
    no = (after.length ? after[0] : smallNums[0]).tok;
  }
  if (no === '' && name === '' && license === '') return null;
  return { no: no, name: name, license: license };
}

/* 公式スコアシートの選手表の1行を解釈する。
   列の並びは「表のNO.／ライセンス番号（下3桁）／選手氏名／背番号」で、
   表のNO.が無い表もある。ライセンスの数字はマスごとに別々のセルとして
   読み取られることが多い。氏名が読めていれば、ライセンスや背番号が
   欠けていても部分行として拾う（確認画面で手直しできる）。
   氏名が無い行は null を返し、メンバー表形式の解釈に委ねる。 */
function ocrParseSheetRow(cells) {
  var tokens = ocrTokens(cells);
  var nameIdx = [];
  tokens.forEach(function (tok, i) {
    if (!/^\d+$/.test(tok) && /[ぁ-んァ-ヶ一-龠々ー]/.test(tok)) nameIdx.push(i);
  });
  if (!nameIdx.length) return null;
  var first = nameIdx[0], last = nameIdx[nameIdx.length - 1];
  var leftDigits = '', rightNo = '';
  tokens.forEach(function (tok, i) {
    if (i < first) {
      leftDigits += tok.replace(/[^\d]/g, '');
    } else if (i > last && rightNo === '' && /^\d{1,2}$/.test(tok)) {
      // 氏名より後ろの最初の1〜2桁が背番号（その先の出場時限・ファウル欄は見ない）
      rightNo = tok;
    }
  });
  var nameParts = [];
  for (var i = first; i <= last; i++) {
    if (!/^\d+$/.test(tokens[i]) && /[ぁ-んァ-ヶ一-龠々ー]/.test(tokens[i])) {
      nameParts.push(tokens[i]);
    }
  }
  var name = ocrCleanName(nameParts.join(''));
  if (!name || ocrIsHeaderName(name)) return null;
  // シート形式らしい手がかり（氏名より左にライセンス3桁分、または
  // 氏名より右に背番号）が無い行は、メンバー表形式の解釈に委ねる。
  // そうしないと「背番号・氏名・ライセンス」順の行を氏名だけの
  // 部分行として横取りしてしまう
  if (leftDigits.length < 3 && rightNo === '') return null;
  // 氏名より左の数字は表のNO.＋ライセンス下3桁（NO.が無ければ
  // ライセンスだけ）。末尾3桁がライセンスで、3桁未満はNO.だけとみなし
  // ライセンスにはしない
  var license = leftDigits.length >= 3 ? leftDigits.slice(-3) : '';
  return { no: rightNo, name: name, license: license };
}

var ocrFinish = null; /* OCR取り込みの処理中表示の終了関数 */
function finishOcrBusy() {
  var f = ocrFinish; ocrFinish = null; if (f) f();
}
function ocrButtons() {
  return byIds(['ocrCapture', 'ocrPick', 'ocrCropRun', 'ocrCropFull'])
    .concat(Array.prototype.slice.call(document.querySelectorAll('.ocr-open')));
}
function beginOcrBusy(btn) {
  var finish = beginBusyAction('ocr', btn, ocrButtons());
  if (finish) ocrFinish = finish;
  return finish;
}
function openOcrSource(team) {
  if (busyActions.ocr) return;
  ocrTeam = team;
  if (!ocrAvailable()) {
    voiceStatus('メンバー表の取り込みはこの環境では使えません（Androidアプリで開いてください）');
    return;
  }
  document.getElementById('ocrSourceTitle').textContent =
    'メンバー表を取り込む（チーム' + team + '）';
  document.getElementById('ocrSourceModal').classList.remove('hidden');
}
document.getElementById('ocrCapture').addEventListener('click', function (e) {
  if (!beginOcrBusy(e.currentTarget)) return;
  document.getElementById('ocrSourceModal').classList.add('hidden');
  try {
    window.AndroidOcr.capture();
  } catch (e) {
    finishOcrBusy();
    voiceStatus('カメラを起動できませんでした');
  }
});
document.getElementById('ocrPick').addEventListener('click', function (e) {
  if (!beginOcrBusy(e.currentTarget)) return;
  document.getElementById('ocrSourceModal').classList.add('hidden');
  try {
    window.AndroidOcr.pick();
  } catch (e) {
    finishOcrBusy();
    voiceStatus('写真の選択を開けませんでした');
  }
});
document.getElementById('ocrSourceCancel').addEventListener('click', function () {
  document.getElementById('ocrSourceModal').classList.add('hidden');
});

/* ---------- 読み取る範囲の選択 ----------
   ネイティブ側が用意したプレビュー画像を window.onOcrImageReady で受け取り、
   写真の上で読み取る範囲を枠で選んでから OCR に進む。枠はドラッグで移動、
   四隅と辺のつまみでリサイズできる。写真はピンチで拡大でき、
   拡大中は枠の外側のドラッグで表示位置を動かせる。座標は画像に対する
   割合（0〜1）で保持し、拡大状態や画面サイズに影響されない。 */
var ocrCropRect = { l: 0.04, t: 0.05, r: 0.96, b: 0.95 };  // 選択中の範囲（割合）
var ocrCropView = { scale: 1, tx: 0, ty: 0 };  // プレビューの拡大率と表示位置(px)
var ocrCropDrag = null;  // 1本指操作の状態（枠移動／リサイズ／パン）
var ocrCropPointers = {};  // 操作中のポインタ {pointerId: {x, y}}
var ocrCropPinch = null;  // 2本指ピンチ開始時の状態
var ocrCropLastTap = null;  // ダブルタップ判定用

function ocrCropClamp(v, lo, hi) { return Math.min(hi, Math.max(lo, v)); }
function ocrCropStageBox() {
  return document.getElementById('ocrCropStage').getBoundingClientRect();
}
function ocrCropPointerCount() { return Object.keys(ocrCropPointers).length; }

/* 拡大・パンの範囲を、写真が表示枠を覆う範囲に収める */
function clampOcrCropView() {
  var stage = document.getElementById('ocrCropStage');
  var w = stage.clientWidth, h = stage.clientHeight;
  ocrCropView.scale = ocrCropClamp(ocrCropView.scale, 1, 5);
  if (!w || !h || ocrCropView.scale <= 1) {
    ocrCropView.scale = Math.max(1, ocrCropView.scale);
    if (ocrCropView.scale <= 1) { ocrCropView.tx = 0; ocrCropView.ty = 0; }
    return;
  }
  ocrCropView.tx = ocrCropClamp(ocrCropView.tx, w * (1 - ocrCropView.scale), 0);
  ocrCropView.ty = ocrCropClamp(ocrCropView.ty, h * (1 - ocrCropView.scale), 0);
}
function layoutOcrCropView() {
  clampOcrCropView();
  var zoom = document.getElementById('ocrCropZoom');
  zoom.style.transform = 'translate(' + ocrCropView.tx + 'px,' + ocrCropView.ty +
    'px) scale(' + ocrCropView.scale + ')';
  zoom.style.setProperty('--ocr-zoom', ocrCropView.scale);
}
function resetOcrCropView() {
  ocrCropView = { scale: 1, tx: 0, ty: 0 };
  layoutOcrCropView();
}
/* 指定した画像上の点（等倍時の表示座標px）が画面上の同じ位置に残るよう
   倍率を変える。ピンチ・ダブルタップ・＋／−ボタンで共通に使う。
   拡大したときは、選択範囲のつまみが表示領域の外に出て触れなく
   ならないよう、選択範囲を表示領域内に収める（縮小方向では
   選択範囲を自動で大きくしない） */
function setOcrCropZoom(scale, imageX, imageY, screenX, screenY) {
  var prevScale = ocrCropView.scale;
  scale = ocrCropClamp(scale, 1, 5);
  ocrCropView = {
    scale: scale,
    tx: screenX - imageX * scale,
    ty: screenY - imageY * scale
  };
  layoutOcrCropView();
  if (scale > prevScale) fitOcrCropRectInView();
}
/* 拡大で選択範囲のつまみが表示領域（余白つき）の外に出る場合は、
   選択範囲をその中心を基準に縮小して表示領域内に収める。
   中心自体が表示領域外にあった場合など、まだはみ出す分は
   平行移動で収める。座標は画像に対する割合のまま保持する */
function fitOcrCropRectInView() {
  var stage = document.getElementById('ocrCropStage');
  var w = stage.clientWidth, h = stage.clientHeight;
  if (!w || !h) return;
  var scale = ocrCropView.scale;
  var margin = 24;  // つまみの半径＋余白（画面上のpx）
  var visL = (margin - ocrCropView.tx) / (w * scale);
  var visR = (w - margin - ocrCropView.tx) / (w * scale);
  var visT = (margin - ocrCropView.ty) / (h * scale);
  var visB = (h - margin - ocrCropView.ty) / (h * scale);
  var r = ocrCropRect;
  var cx = (r.l + r.r) / 2, cy = (r.t + r.b) / 2;
  var halfW = Math.min((r.r - r.l) / 2, (visR - visL) / 2);
  var halfH = Math.min((r.b - r.t) / 2, (visB - visT) / 2);
  // 手動リサイズの最小幅（割合0.08）を下回らない。
  // ただし表示領域自体がそれより狭い場合は表示領域を優先する
  halfW = Math.max(halfW, Math.min(0.04, (visR - visL) / 2));
  halfH = Math.max(halfH, Math.min(0.04, (visB - visT) / 2));
  var l = cx - halfW, rr = cx + halfW, t = cy - halfH, b = cy + halfH;
  if (l < visL) { rr += visL - l; l = visL; }
  if (rr > visR) { l -= rr - visR; rr = visR; }
  if (t < visT) { b += visT - t; t = visT; }
  if (b > visB) { t -= b - visB; b = visB; }
  ocrCropRect = {
    l: ocrCropClamp(l, 0, 1), t: ocrCropClamp(t, 0, 1),
    r: ocrCropClamp(rr, 0, 1), b: ocrCropClamp(b, 0, 1)
  };
  layoutOcrCropRect();
}
/* ＋／−ボタン：選択範囲の中心を基準に、1タップで約1.25倍ずつ
   拡大・縮小する（ピンチが苦手でも細かく調節できるように） */
function zoomOcrCropBy(factor) {
  var stage = document.getElementById('ocrCropStage');
  var w = stage.clientWidth, h = stage.clientHeight;
  if (!w || !h) return;
  var fx = (ocrCropRect.l + ocrCropRect.r) / 2;
  var fy = (ocrCropRect.t + ocrCropRect.b) / 2;
  var screenX = ocrCropClamp(ocrCropView.tx + fx * w * ocrCropView.scale, 0, w);
  var screenY = ocrCropClamp(ocrCropView.ty + fy * h * ocrCropView.scale, 0, h);
  setOcrCropZoom(ocrCropView.scale * factor, fx * w, fy * h, screenX, screenY);
}

/* ネイティブ側からプレビュー画像が届いたら範囲選択画面を開く */
window.onOcrImageReady = function (json) {
  finishOcrBusy();
  var data = null;
  try { data = JSON.parse(json); } catch (e) { data = null; }
  if (!data || !data.preview) {
    voiceStatus('画像を開けませんでした（エラー 2）');
    return;
  }
  ocrCropRect = { l: 0.04, t: 0.05, r: 0.96, b: 0.95 };
  ocrCropDrag = null;
  ocrCropPointers = {};
  ocrCropPinch = null;
  ocrCropLastTap = null;
  var img = document.getElementById('ocrCropImg');
  var stage = document.getElementById('ocrCropStage');
  if (data.width > 0 && data.height > 0) {
    stage.style.aspectRatio = data.width + ' / ' + data.height;
  }
  img.onload = function () { layoutOcrCropRect(); };
  img.src = data.preview;
  document.getElementById('ocrCropModal').classList.remove('hidden');
  resetOcrCropView();
  if (img.complete && img.naturalWidth > 0) layoutOcrCropRect();
};

/* 割合で保持した範囲を、現在の表示サイズに合わせて枠に反映する。
   枠は拡大用レイヤーの中にあるため、写真・暗転と一緒に拡大／移動する。 */
function layoutOcrCropRect() {
  var stage = document.getElementById('ocrCropStage');
  var img = document.getElementById('ocrCropImg');
  if (img.naturalWidth > 0 && img.naturalHeight > 0) {
    stage.style.aspectRatio = img.naturalWidth + ' / ' + img.naturalHeight;
  }
  var w = stage.clientWidth, h = stage.clientHeight;
  if (!w || !h) return;
  var rect = document.getElementById('ocrCropRect');
  rect.style.left = (ocrCropRect.l * w) + 'px';
  rect.style.top = (ocrCropRect.t * h) + 'px';
  rect.style.width = ((ocrCropRect.r - ocrCropRect.l) * w) + 'px';
  rect.style.height = ((ocrCropRect.b - ocrCropRect.t) * h) + 'px';
  layoutOcrCropView();
}

function closeOcrCrop() {
  document.getElementById('ocrCropModal').classList.add('hidden');
  // プレビュー画像を外してメモリを解放する
  document.getElementById('ocrCropImg').removeAttribute('src');
  ocrCropDrag = null;
  ocrCropPointers = {};
  ocrCropPinch = null;
  ocrCropLastTap = null;
  ocrCropView = { scale: 1, tx: 0, ty: 0 };
}

/* ポインタ位置を、拡大状態を差し引いた画像に対する割合（0〜1）に変換する */
function ocrCropPoint(e) {
  var box = ocrCropStageBox();
  var scale = ocrCropView.scale || 1;
  return {
    fx: ocrCropClamp(((e.clientX - box.left) - ocrCropView.tx) / (box.width * scale), 0, 1),
    fy: ocrCropClamp(((e.clientY - box.top) - ocrCropView.ty) / (box.height * scale), 0, 1)
  };
}
function ocrCropPinchState() {
  var ids = Object.keys(ocrCropPointers);
  if (ids.length < 2) return null;
  var a = ocrCropPointers[ids[0]], b = ocrCropPointers[ids[1]];
  var box = ocrCropStageBox();
  return {
    distance: Math.hypot(b.x - a.x, b.y - a.y),
    cx: (a.x + b.x) / 2 - box.left,
    cy: (a.y + b.y) / 2 - box.top
  };
}

var ocrCropStage = document.getElementById('ocrCropStage');
ocrCropStage.addEventListener('pointerdown', function (e) {
  var id = e.pointerId === undefined ? 'mouse' : e.pointerId;
  ocrCropPointers[id] = { x: e.clientX, y: e.clientY };
  if (ocrCropStage.setPointerCapture) {
    try { ocrCropStage.setPointerCapture(id); } catch (err) { /* 失敗しても続行 */ }
  }
  if (ocrCropPointerCount() === 2) {
    // 枠操作の途中で2本目が触れたら、枠は開始位置に戻してピンチへ切り替える
    if (ocrCropDrag && ocrCropDrag.orig) {
      ocrCropRect = { l: ocrCropDrag.orig.l, t: ocrCropDrag.orig.t,
        r: ocrCropDrag.orig.r, b: ocrCropDrag.orig.b };
      layoutOcrCropRect();
    }
    var pinch = ocrCropPinchState();
    ocrCropPinch = {
      distance: Math.max(1, pinch.distance), cx: pinch.cx, cy: pinch.cy,
      view: { scale: ocrCropView.scale, tx: ocrCropView.tx, ty: ocrCropView.ty }
    };
    ocrCropDrag = null;
    ocrCropLastTap = null;
    e.preventDefault();
    return;
  }
  if (ocrCropPointerCount() > 2) { e.preventDefault(); return; }
  var handle = e.target.dataset ? e.target.dataset.handle : null;
  var p = ocrCropPoint(e);
  ocrCropDrag = {
    pointerId: id,
    mode: handle || (e.target.id === 'ocrCropRect' ? 'move' : 'pan'),
    startFx: p.fx, startFy: p.fy,
    startX: e.clientX, startY: e.clientY,
    startTime: Date.now(), moved: false,
    orig: { l: ocrCropRect.l, t: ocrCropRect.t, r: ocrCropRect.r, b: ocrCropRect.b },
    view: { scale: ocrCropView.scale, tx: ocrCropView.tx, ty: ocrCropView.ty }
  };
  e.preventDefault();
});
ocrCropStage.addEventListener('pointermove', function (e) {
  var id = e.pointerId === undefined ? 'mouse' : e.pointerId;
  if (ocrCropPointers[id]) ocrCropPointers[id] = { x: e.clientX, y: e.clientY };
  if (ocrCropPinch) {
    var pinch = ocrCropPinchState();
    if (!pinch) return;
    var start = ocrCropPinch, base = start.view;
    // 指の間隔の変化をそのまま倍率にすると効きすぎるため、指数で弱める
    // （間隔2倍で約1.46倍）。拡大した状態でも相対的に細かく効く
    var scale = base.scale * Math.pow(pinch.distance / start.distance, 0.55);
    // ピンチ開始時に中心の下にあった画像上の点を、現在の中心の下に保つ
    var imageX = (start.cx - base.tx) / base.scale;
    var imageY = (start.cy - base.ty) / base.scale;
    setOcrCropZoom(scale, imageX, imageY, pinch.cx, pinch.cy);
    e.preventDefault();
    return;
  }
  if (!ocrCropDrag || ocrCropDrag.pointerId !== id) return;
  if (Math.hypot(e.clientX - ocrCropDrag.startX, e.clientY - ocrCropDrag.startY) > 8) {
    ocrCropDrag.moved = true;
  }
  if (ocrCropDrag.mode === 'pan') {
    if (ocrCropView.scale > 1) {
      ocrCropView.tx = ocrCropDrag.view.tx + e.clientX - ocrCropDrag.startX;
      ocrCropView.ty = ocrCropDrag.view.ty + e.clientY - ocrCropDrag.startY;
      layoutOcrCropView();
    }
    e.preventDefault();
    return;
  }
  var p = ocrCropPoint(e);
  var dx = p.fx - ocrCropDrag.startFx, dy = p.fy - ocrCropDrag.startFy;
  var o = ocrCropDrag.orig, m = ocrCropDrag.mode, MIN = 0.08;
  var r = { l: o.l, t: o.t, r: o.r, b: o.b };
  if (m === 'move') {
    var w = o.r - o.l, h = o.b - o.t;
    r.l = Math.min(1 - w, Math.max(0, o.l + dx));
    r.t = Math.min(1 - h, Math.max(0, o.t + dy));
    r.r = r.l + w;
    r.b = r.t + h;
  } else {
    if (m.indexOf('w') >= 0) r.l = Math.min(o.r - MIN, Math.max(0, o.l + dx));
    if (m.indexOf('e') >= 0) r.r = Math.max(o.l + MIN, Math.min(1, o.r + dx));
    if (m.indexOf('n') >= 0) r.t = Math.min(o.b - MIN, Math.max(0, o.t + dy));
    if (m.indexOf('s') >= 0) r.b = Math.max(o.t + MIN, Math.min(1, o.b + dy));
  }
  ocrCropRect = r;
  layoutOcrCropRect();
  e.preventDefault();
});
function ocrCropEndPointer(e, cancelled) {
  var id = e.pointerId === undefined ? 'mouse' : e.pointerId;
  var wasPinch = !!ocrCropPinch;
  delete ocrCropPointers[id];
  if (wasPinch) {
    ocrCropPinch = null;
    ocrCropLastTap = null;
    // 片指が残ったら、その位置からパンへ滑らかに引き継ぐ
    var ids = Object.keys(ocrCropPointers);
    if (ids.length === 1) {
      var rest = ocrCropPointers[ids[0]];
      ocrCropDrag = {
        pointerId: ids[0], mode: 'pan',
        startX: rest.x, startY: rest.y, startTime: Date.now(), moved: true,
        view: { scale: ocrCropView.scale, tx: ocrCropView.tx, ty: ocrCropView.ty }
      };
    } else {
      ocrCropDrag = null;
    }
    return;
  }
  if (!ocrCropDrag || ocrCropDrag.pointerId !== id) return;
  var drag = ocrCropDrag;
  ocrCropDrag = null;
  // 枠の外側をダブルタップ：拡大中はリセット、等倍ではその場所を拡大
  if (!cancelled && drag.mode === 'pan' && !drag.moved &&
      Date.now() - drag.startTime < 350) {
    var now = Date.now();
    if (ocrCropLastTap && now - ocrCropLastTap.time < 400 &&
        Math.hypot(e.clientX - ocrCropLastTap.x, e.clientY - ocrCropLastTap.y) < 48) {
      ocrCropLastTap = null;
      if (ocrCropView.scale > 1.01) {
        resetOcrCropView();
      } else {
        var box = ocrCropStageBox();
        var x = e.clientX - box.left, y = e.clientY - box.top;
        setOcrCropZoom(2.5, x, y, x, y);
      }
    } else {
      ocrCropLastTap = { time: now, x: e.clientX, y: e.clientY };
    }
  }
}
ocrCropStage.addEventListener('pointerup', function (e) { ocrCropEndPointer(e, false); });
ocrCropStage.addEventListener('pointercancel', function (e) { ocrCropEndPointer(e, true); });
window.addEventListener('resize', function () {
  if (!document.getElementById('ocrCropModal').classList.contains('hidden')) {
    layoutOcrCropRect();
  }
});
/* ＋／−ボタン（枠操作のポインタ処理に巻き込まれないよう伝播を止める） */
document.querySelector('.ocr-crop-zoom-btns').addEventListener('pointerdown', function (e) {
  e.stopPropagation();
});
document.getElementById('ocrCropZoomIn').addEventListener('click', function () {
  zoomOcrCropBy(1.25);
});
document.getElementById('ocrCropZoomOut').addEventListener('click', function () {
  zoomOcrCropBy(1 / 1.25);
});
/* スコアシートの写真向け：上半分／下半分（片方のチームの選手表）の下ごしらえ */
document.getElementById('ocrCropTop').addEventListener('click', function () {
  ocrCropRect = { l: 0.03, t: 0.02, r: 0.97, b: 0.50 };
  layoutOcrCropRect();
});
document.getElementById('ocrCropBottom').addEventListener('click', function () {
  ocrCropRect = { l: 0.03, t: 0.50, r: 0.97, b: 0.98 };
  layoutOcrCropRect();
});
document.getElementById('ocrCropRun').addEventListener('click', function (e) {
  if (!beginOcrBusy(e.currentTarget)) return;
  var r = ocrCropRect;
  closeOcrCrop();
  voiceStatus('メンバー表を読み取っています…');
  try {
    window.AndroidOcr.recognizeRegion(r.l, r.t, r.r, r.b);
  } catch (e) {
    finishOcrBusy();
    voiceStatus('読み取りを開始できませんでした');
  }
});
document.getElementById('ocrCropFull').addEventListener('click', function (e) {
  if (!beginOcrBusy(e.currentTarget)) return;
  closeOcrCrop();
  voiceStatus('メンバー表を読み取っています…');
  try {
    window.AndroidOcr.recognizeFull();
  } catch (e) {
    finishOcrBusy();
    voiceStatus('読み取りを開始できませんでした');
  }
});
document.getElementById('ocrCropCancel').addEventListener('click', function () {
  closeOcrCrop();
  try { window.AndroidOcr.cancelImage(); } catch (e) { /* 失敗しても戻る */ }
  // 写真を選ぶ前の画面（撮影／選択）に戻る
  document.getElementById('ocrSourceModal').classList.remove('hidden');
});

function ocrRowHtml(r) {
  return '<div class="ocr-row">' +
    '<input class="o-no" value="' + esc(r.no) + '" inputmode="numeric" placeholder="No.">' +
    '<input class="o-name" value="' + esc(r.name) + '" placeholder="選手氏名">' +
    '<input class="o-lic" value="' + esc(r.license) + '" inputmode="numeric" maxlength="3" placeholder="3桁">' +
    '<button type="button" class="o-del" title="この行を削除">×</button></div>';
}
function setOcrTeam(t) {
  ocrTeam = t;
  document.getElementById('ocrTeamA').classList.toggle('active', t === 'A');
  document.getElementById('ocrTeamB').classList.toggle('active', t === 'B');
  var nm = S.teams[t].name;
  document.getElementById('ocrTeamName').textContent = nm ? '（' + nm + '）' : '';
}
document.getElementById('ocrTeamA').addEventListener('click', function () { setOcrTeam('A'); });
document.getElementById('ocrTeamB').addEventListener('click', function () { setOcrTeam('B'); });

function openOcrModal(rows) {
  document.getElementById('ocrEdit').classList.remove('hidden');
  document.getElementById('ocrDone').classList.add('hidden');
  document.getElementById('ocrRows').innerHTML = rows.map(ocrRowHtml).join('');
  var rawWrap = document.getElementById('ocrRawWrap');
  if (ocrRawTexts.length) {
    rawWrap.classList.remove('hidden');
    document.getElementById('ocrRaw').textContent = ocrRawTexts.join('\n');
  } else {
    rawWrap.classList.add('hidden');
    document.getElementById('ocrRaw').textContent = '';
  }
  setOcrTeam(ocrTeam);
  document.getElementById('ocrModal').classList.remove('hidden');
}
document.getElementById('ocrRows').addEventListener('click', function (e) {
  var b = e.target.closest('.o-del');
  if (!b) return;
  var row = b.closest('.ocr-row');
  if (row) row.remove();
});
document.getElementById('ocrAddRow').addEventListener('click', function () {
  document.getElementById('ocrRows').insertAdjacentHTML(
    'beforeend', ocrRowHtml({ no: '', name: '', license: '' }));
});
document.getElementById('ocrCancel').addEventListener('click', function () {
  document.getElementById('ocrModal').classList.add('hidden');
});
document.getElementById('ocrApply').addEventListener('click', function () {
  var rows = [];
  document.querySelectorAll('#ocrRows .ocr-row').forEach(function (rowEl) {
    var no = rowEl.querySelector('.o-no').value.trim();
    var name = rowEl.querySelector('.o-name').value.trim();
    var lic = rowEl.querySelector('.o-lic').value.trim();
    if (no === '' && name === '' && lic === '') return;
    rows.push({ no: no, name: name, license: lic.slice(-3) });
  });
  if (rows.length === 0) { alert('登録する行がありません。'); return; }
  if (rows.length > 18) {
    alert('登録できるのは18人までです（' + rows.length + '行あります）。行を減らしてください。');
    return;
  }
  var team = S.teams[ocrTeam];
  var hasExisting = team.players.some(function (p) { return p.no !== '' || p.name !== ''; });
  if (hasExisting && !confirm(
    'チーム' + ocrTeam + 'には既に選手が登録されています。読み取った ' +
    rows.length + ' 人で置き換えますか？'
  )) return;
  for (var i = 0; i < 18; i++) {
    team.players[i] = rows[i]
      ? { no: rows[i].no, name: rows[i].name, license: rows[i].license }
      : emptyPlayer();
  }
  save(); renderRoster(); renderRecord(); requestSheetRender();
  voiceStatus('チーム' + ocrTeam + 'に ' + rows.length + ' 人を登録しました');
  showOcrDone(ocrTeam, rows.length);
});

/* OCR登録の完了表示 */
function showOcrDone(team, count) {
  document.getElementById('ocrEdit').classList.add('hidden');
  document.getElementById('ocrDone').classList.remove('hidden');
  document.getElementById('ocrDoneMsg').textContent =
    'チーム' + team + 'に ' + count + ' 人を登録しました。';
}
function closeOcrDone() {
  document.getElementById('ocrModal').classList.add('hidden');
  document.getElementById('ocrEdit').classList.remove('hidden');
  document.getElementById('ocrDone').classList.add('hidden');
}
document.getElementById('ocrDoneClose').addEventListener('click', closeOcrDone);


window.onOcrResult = function (json) {
  finishOcrBusy();
  var data = null;
  try { data = JSON.parse(json); } catch (e) { data = null; }
  var lines = (data && data.lines) || [];
  if (!lines.length) {
    voiceStatus('メンバー表の文字を読み取れませんでした');
    return;
  }
  var rows = [], raw = [];
  ocrGroupRows(lines).forEach(function (cells) {
    // スコアシートの選手表形式を先に試し、合わなければメンバー表形式で解釈する
    var parsed = ocrParseSheetRow(cells) || ocrParseRow(cells);
    if (parsed) rows.push(parsed);
    else raw.push(cells.join(' '));
  });
  ocrRawTexts = raw;
  openOcrModal(rows);
};
window.onOcrError = function (code, detail) {
  finishOcrBusy();
  if (code === 1) {
    voiceStatus('メンバー表の取り込みをキャンセルしました');
    return;
  }
  var msg;
  if (code === 2) msg = '画像を開けませんでした';
  else if (code === 4) msg = 'カメラ／写真のアプリが見つかりませんでした';
  else msg = 'メンバー表の文字を読み取れませんでした。明るい場所で、表がまっすぐ写るように撮り直してください';
  voiceStatus(msg + '（エラー ' + code + (detail ? '：' + detail : '') + '）');
};

/* ---------- 起動時のバインダー表紙 ----------
   起動直後は表紙を見せ、約1秒で左へ開くアニメーションで外す。
   タップすればすぐ開く。演出だけなので、初期化はこの下で通常どおり進む。 */
(function binderIntro() {
  var cover = document.getElementById('binderCover');
  if (!cover) return;
  /* バージョン表記は index.html の #binderVersion に静的に書いてある。
     以前はここで差し込んでいたが、app.js は form_b64 群の後で実行されるため
     バージョンだけが遅れて現れ、表紙のタイトルがずれてチラついた（実機報告）。
     APP_VERSION との一致はテスト（test_binder_version_static）で担保する。 */
  /* 表紙の絵柄は index.html の <head> 内スクリプトが描画前に抽選し、
     window.__coverVariant に入れてある（クラスも付与済み）。ここでは使うだけ。
     万一入っていない場合のみ、従来どおりここで抽選する（抽選は常に1回だけ）。 */
  var variant = window.__coverVariant;
  if (variant !== 'a' && variant !== 'b' && variant !== 'c' && variant !== 'd' && variant !== 'rare' && variant !== 'crane') {
    var COVER_QUEUE_KEY = 'basketball-scoresheet-cover-queue-v1';
    var RARE_TIGER_RATE = 0.03; /* 金の虎（index.html の抽選と同値に保つ） */
    var RARE_CRANE_RATE = 0.05; /* 銀の鶴 */
    var NORMAL_VARIANTS = ['a', 'b', 'c', 'd'];
    var roll = Math.random();
    if (roll < RARE_TIGER_RATE) {
      variant = 'rare';
    } else if (roll < RARE_TIGER_RATE + RARE_CRANE_RATE) {
      variant = 'crane';
    } else {
      var queue = [];
      var qRaw = readJson(COVER_QUEUE_KEY, []);
      if (Array.isArray(qRaw)) queue = qRaw.filter(function (v) { return NORMAL_VARIANTS.indexOf(v) >= 0; });
      if (!queue.length) {
        queue = NORMAL_VARIANTS.slice();
        for (var qi = queue.length - 1; qi > 0; qi--) {
          var qj = Math.floor(Math.random() * (qi + 1));
          var qt = queue[qi]; queue[qi] = queue[qj]; queue[qj] = qt;
        }
      }
      variant = queue.shift();
      writeJson(COVER_QUEUE_KEY, queue);
    }
    window.__coverVariant = variant;
  }
  cover.classList.add('cover-' + variant);
  var done = false;
  function open() {
    if (done) return;
    done = true;
    cover.classList.add('opening');
    setTimeout(function () {
      if (cover.parentNode) cover.parentNode.removeChild(cover);
    }, 760);
  }
  cover.addEventListener('click', open);
  setTimeout(open, 950);
})();

/* ---------- 初期化 ---------- */
ensureSeq();
refreshAll();
setVoiceTeam('A');
/* 初回案内：保存データが無い初回起動だけ自動で始める。
   案内の途中で閉じた場合は、残っているステップから続きを出す。
   既にデータがある人（アップデート等）には自動表示しない */
(function initGuide() {
  if (GUIDE_FIRST_LAUNCH) { startGuide(); return; }
  var step = parseInt(readText(GUIDE_STEP_KEY) || '0', 10);
  if (step >= 1 && step <= 5 && isPractice() && S.sample) {
    if (step === 2 || step === 3) selectedPlayer = { team: 'A', idx: 0 };
    refreshAll();
    switchTab('record');
    setGuideStep(step, true);
    return;
  }
  if (HAS_SAVED_DATA && !readText(GUIDE_DONE_KEY)) writeText(GUIDE_DONE_KEY, '1');
})();

/* ============================================================
   更新のお知らせ：公開中のバージョン情報ファイルを取得し、
   自分より新しい版があればバナーを出す（オフライン時は静かに何もしない）
   ============================================================ */
var UPDATE_INFO_URL = 'https://k3286.github.io/basketball-scoresheet/version.json';
var UPDATE_DISMISS_KEY = 'basketball-scoresheet-update-dismissed';

/* manual=true のときは設定タブの「更新を確認する」からで、
   結果（最新／新しい版／確認できない）をその場に表示する。
   起動時の自動確認は従来どおり、新しい版があるときだけ知らせる */
function checkForUpdate(manual) {
  var btn = document.getElementById('btnCheckUpdate');
  var finish = beginBusyAction('update', manual ? btn : null, [btn]);
  if (!finish) return;
  function status(msg) {
    var st = document.getElementById('updateCheckStatus');
    if (st && manual) st.textContent = msg;
  }
  if (!window.fetch) { status('更新を確認できませんでした。'); finish(); return; }
  fetch(UPDATE_INFO_URL + '?t=' + Date.now(), { cache: 'no-store' })
    .then(function (r) { return r.json(); })
    .then(function (info) {
      finish();
      if (!info || typeof info.versionCode !== 'number') {
        status('更新を確認できませんでした。');
        return;
      }
      if (info.versionCode <= APP_VERSION_CODE) {
        status('最新版です（バージョン ' + APP_VERSION + '）。');
        return;
      }
      status('新しい版 ' + (info.versionName || '') + ' があります。');
      var dismissed = 0;
      dismissed = parseInt(readText(UPDATE_DISMISS_KEY) || '0', 10) || 0;
      if (!manual && dismissed >= info.versionCode) return;
      showUpdateBanner(info);
    })
    .catch(function () {
      finish();
      status('更新を確認できませんでした。通信環境をご確認ください。');
    });
}

function showUpdateBanner(info) {
  if (document.getElementById('updateBanner')) return;
  var bar = document.createElement('div');
  bar.id = 'updateBanner';
  bar.className = 'update-banner noprint';
  var msg = document.createElement('span');
  msg.className = 'update-banner-msg';
  msg.textContent = '新しい版 ' + (info.versionName || '') + ' があります';
  var btn = document.createElement('button');
  btn.type = 'button';
  btn.className = 'update-banner-btn';
  btn.textContent = 'Playで更新';
  btn.addEventListener('click', function () {
    if (window.AndroidUpdate && AndroidUpdate.openStorePage) AndroidUpdate.openStorePage();
  });
  var close = document.createElement('button');
  close.type = 'button';
  close.className = 'update-banner-close';
  close.setAttribute('aria-label', '閉じる');
  close.textContent = '×';
  close.addEventListener('click', function () {
    writeText(UPDATE_DISMISS_KEY, String(info.versionCode));
    bar.remove();
  });
  bar.appendChild(msg);
  bar.appendChild(btn);
  bar.appendChild(close);
  var header = document.getElementById('appbar');
  if (header && header.parentNode) header.parentNode.insertBefore(bar, header.nextSibling);
  else if (document.body) document.body.insertBefore(bar, document.body.firstChild);
}

window.addEventListener('load', function () {
  setTimeout(function () { checkForUpdate(false); }, 1500);
});
(function wireUpdateCheck() {
  var btn = document.getElementById('btnCheckUpdate');
  if (btn) btn.addEventListener('click', function () { checkForUpdate(true); });
})();
