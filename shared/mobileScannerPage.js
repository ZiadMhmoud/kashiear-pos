/* global module */
'use strict';

function escapeHtml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

const CSS = String.raw`
:root {
  --bg: #0f172a;
  --card: #1e293b;
  --card-soft: #263348;
  --ink: #f8fafc;
  --muted: #94a3b8;
  --line: rgba(148, 163, 184, 0.22);
  --accent: #f97316;
  --accent-2: #fb923c;
  --ok: #22c55e;
  --ok-bg: rgba(34, 197, 94, 0.16);
  --err: #ef4444;
  --err-bg: rgba(239, 68, 68, 0.16);
  --warn: #f59e0b;
}
* { box-sizing: border-box; -webkit-tap-highlight-color: transparent; }
html, body { margin: 0; padding: 0; background: var(--bg); color: var(--ink); font-family: "Cairo", "Segoe UI", Tahoma, sans-serif; }
body { min-height: 100dvh; display: flex; flex-direction: column; }
.wrap { width: 100%; max-width: 520px; margin: 0 auto; padding: 12px 14px 28px; display: flex; flex-direction: column; gap: 12px; }
.topbar { display: flex; align-items: center; justify-content: space-between; gap: 10px; background: var(--card); border: 1px solid var(--line); border-radius: 16px; padding: 12px 14px; }
.brand { display: flex; flex-direction: column; min-width: 0; }
.brand b { font-size: 15px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.brand small { color: var(--muted); font-size: 12px; }
.pill { display: inline-flex; align-items: center; gap: 6px; padding: 5px 11px; border-radius: 999px; font-size: 12px; font-weight: 700; background: var(--card-soft); color: var(--muted); flex-shrink: 0; }
.pill.ok { background: var(--ok-bg); color: var(--ok); }
.pill.err { background: var(--err-bg); color: var(--err); }
.pill-dot { width: 8px; height: 8px; border-radius: 50%; background: currentColor; }
.pill.ok .pill-dot { animation: pulse 1.6s infinite; }
@keyframes pulse { 0%, 100% { opacity: 1; } 50% { opacity: 0.35; } }

.cam-card { position: relative; background: #000; border: 1px solid var(--line); border-radius: 20px; overflow: hidden; aspect-ratio: 4 / 3; display: flex; align-items: center; justify-content: center; }
.cam-video { width: 100%; height: 100%; object-fit: cover; display: block; }
.cam-guide { position: absolute; inset: 0; pointer-events: none; display: flex; align-items: center; justify-content: center; }
.cam-box { width: 78%; height: 42%; border: 2px solid rgba(249, 115, 22, 0.85); border-radius: 14px; box-shadow: 0 0 0 9999px rgba(0, 0, 0, 0.34); position: relative; overflow: hidden; }
.cam-line { position: absolute; left: 8px; right: 8px; height: 2px; background: linear-gradient(90deg, transparent, var(--accent), transparent); animation: sweep 2s ease-in-out infinite; }
@keyframes sweep { 0%, 100% { top: 14%; } 50% { top: 82%; } }
.cam-overlay { position: absolute; inset: 0; background: rgba(15, 23, 42, 0.88); display: flex; flex-direction: column; align-items: center; justify-content: center; text-align: center; padding: 20px; gap: 12px; }
.cam-overlay.hidden { display: none; }
.cam-overlay p { margin: 0; color: var(--muted); font-size: 13.5px; line-height: 1.6; max-width: 300px; }

.controls { display: grid; grid-template-columns: repeat(3, 1fr); gap: 8px; }
.btn { display: inline-flex; align-items: center; justify-content: center; gap: 6px; padding: 11px 12px; border-radius: 14px; border: 1px solid var(--line); background: var(--card); color: var(--ink); font: inherit; font-size: 13px; font-weight: 700; cursor: pointer; text-decoration: none; }
.btn:active { transform: scale(0.97); }
.btn:disabled { opacity: 0.45; cursor: not-allowed; }
.btn.primary { border: 0; background: linear-gradient(135deg, var(--accent-2), var(--accent)); color: #fff; }
.btn.active { border-color: var(--accent); background: rgba(249, 115, 22, 0.16); color: #fdba74; }

.card { background: var(--card); border: 1px solid var(--line); border-radius: 16px; padding: 14px; display: flex; flex-direction: column; gap: 10px; }
.scan-last { display: flex; align-items: center; justify-content: space-between; gap: 10px; }
.scan-code { font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: 16px; font-weight: 800; letter-spacing: 0.5px; direction: ltr; text-align: left; }
.scan-meta { font-size: 12.5px; color: var(--muted); }
.scan-feedback { padding: 8px 12px; border-radius: 12px; font-size: 13px; font-weight: 700; background: var(--card-soft); color: var(--ink); }
.scan-feedback.ok { background: var(--ok-bg); color: #86efac; }
.scan-feedback.err { background: var(--err-bg); color: #fca5a5; }
.scan-feedback.hidden { display: none; }

.manual-row { display: flex; gap: 8px; }
.manual-input { flex: 1; min-width: 0; padding: 11px 12px; border-radius: 12px; border: 1px solid var(--line); background: var(--bg); color: var(--ink); font: inherit; font-size: 14px; direction: ltr; text-align: left; }
.manual-input::placeholder { direction: rtl; text-align: right; color: var(--muted); }
.row-between { display: flex; align-items: center; justify-content: space-between; gap: 10px; font-size: 13px; color: var(--muted); }
.photo-label { display: inline-flex; align-items: center; justify-content: center; gap: 6px; padding: 10px 12px; border-radius: 12px; border: 1px dashed var(--line); color: var(--muted); font-size: 13px; font-weight: 700; cursor: pointer; }
.photo-label input { display: none; }
.flash-ring { position: absolute; inset: 0; border: 4px solid var(--ok); border-radius: 20px; pointer-events: none; opacity: 0; transition: opacity 0.18s; }
.flash-ring.on { opacity: 1; }
`;

function renderMobileScannerHtml({ storeName = 'foxcloud POS', basePath = '' } = {}) {
  const safeStore = escapeHtml(storeName || 'foxcloud POS');
  const safeBase = escapeHtml(String(basePath || '').replace(/\/+$/, ''));

  return `<!doctype html>
<html lang="ar" dir="rtl">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1, maximum-scale=1, user-scalable=no" />
  <title>ماسح الكاميرا — ${safeStore}</title>
  <style>${CSS}</style>
</head>
<body>
  <main class="wrap">
    <header class="topbar">
      <div class="brand">
        <b>${safeStore}</b>
        <small>سكانر كاميرا الموبايل المباشر</small>
      </div>
      <span id="connPill" class="pill">
        <span class="pill-dot"></span>
        <span id="connText">جاري الاتصال...</span>
      </span>
    </header>

    <section class="cam-card">
      <video id="video" class="cam-video" playsinline muted autoplay></video>
      <div class="cam-guide">
        <div class="cam-box"><div class="cam-line"></div></div>
      </div>
      <div id="flashRing" class="flash-ring"></div>
      <div id="camOverlay" class="cam-overlay">
        <b id="overlayTitle">جاهز لتشغيل الكاميرا</b>
        <p id="overlayDesc">اضغط على "تشغيل الكاميرا" بالأسفل ووجّه الكاميرا نحو باركود المنتج.</p>
        <button id="startBtn" type="button" class="btn primary">تشغيل الكاميرا</button>
      </div>
    </section>

    <section class="controls">
      <button id="torchBtn" type="button" class="btn" disabled>الفلاش</button>
      <button id="switchBtn" type="button" class="btn" disabled>تبديل الكاميرا</button>
      <button id="cooldownBtn" type="button" class="btn active">تلقائي (1.8ث)</button>
    </section>

    <section class="card">
      <div class="scan-last">
        <div>
          <div class="scan-meta">آخر باركود ممسوح</div>
          <div id="lastCode" class="scan-code">—</div>
        </div>
        <button id="resendBtn" type="button" class="btn" disabled>+1 إعادة إرسال</button>
      </div>
      <div id="feedbackBox" class="scan-feedback hidden"></div>
      <div class="row-between">
        <span>إجمالي المسحات: <strong id="scanCount">0</strong></span>
        <span id="engineLabel">المحرك: تلقائي</span>
      </div>
    </section>

    <section class="card">
      <form id="manualForm" class="manual-row">
        <input id="manualInput" class="manual-input" type="text" inputmode="text" autocomplete="off" placeholder="أو اكتب الباركود يدوياً..." maxlength="128" />
        <button type="submit" class="btn primary">إرسال</button>
      </form>
      <label class="photo-label">
        <span>أو التقط صورة للباركود بالكاميرا (بديل)</span>
        <input id="photoInput" type="file" accept="image/*" capture="environment" />
      </label>
    </section>
  </main>

  <script src="${safeBase}/zxing.min.js"></script>
  <script src="${safeBase}/scanner.js"></script>
</body>
</html>`;
}

const CLIENT_SCRIPT = String.raw`
(function () {
  'use strict';

  var basePath = window.location.pathname.replace(/\/+$/, '');
  var videoEl = document.getElementById('video');
  var camOverlay = document.getElementById('camOverlay');
  var overlayTitle = document.getElementById('overlayTitle');
  var overlayDesc = document.getElementById('overlayDesc');
  var startBtn = document.getElementById('startBtn');
  var torchBtn = document.getElementById('torchBtn');
  var switchBtn = document.getElementById('switchBtn');
  var cooldownBtn = document.getElementById('cooldownBtn');
  var resendBtn = document.getElementById('resendBtn');
  var lastCodeEl = document.getElementById('lastCode');
  var scanCountEl = document.getElementById('scanCount');
  var feedbackBox = document.getElementById('feedbackBox');
  var connPill = document.getElementById('connPill');
  var connText = document.getElementById('connText');
  var engineLabel = document.getElementById('engineLabel');
  var flashRing = document.getElementById('flashRing');
  var manualForm = document.getElementById('manualForm');
  var manualInput = document.getElementById('manualInput');
  var photoInput = document.getElementById('photoInput');

  var ws = null;
  var wsReconnectTimer = null;
  var wsPingTimer = null;
  var activeStream = null;
  var scanningActive = false;
  var rafId = null;
  var zxReader = null;
  var barcodeDetector = null;
  var videoDevices = [];
  var selectedDeviceIndex = 0;
  var torchOn = false;
  var scanCount = 0;
  var lastSubmittedCode = '';
  var lastSubmittedAt = 0;
  var cooldownMs = 1800;
  var audioCtx = null;

  var COOLDOWN_MODES = [
    { ms: 1800, label: 'تلقائي (1.8ث)' },
    { ms: 800, label: 'سريع (0.8ث)' },
    { ms: 3500, label: 'بطيء (3.5ث)' }
  ];
  var cooldownIdx = 0;

  function setConnectionState(state, label) {
    connPill.className = 'pill' + (state === 'ok' ? ' ok' : state === 'err' ? ' err' : '');
    connText.textContent = label;
  }

  function showFeedback(text, kind) {
    if (!text) {
      feedbackBox.className = 'scan-feedback hidden';
      feedbackBox.textContent = '';
      return;
    }
    feedbackBox.className = 'scan-feedback' + (kind === 'ok' ? ' ok' : kind === 'err' ? ' err' : '');
    feedbackBox.textContent = text;
  }

  function unlockAudio() {
    try {
      var Ctx = window.AudioContext || window.webkitAudioContext;
      if (!Ctx) return;
      if (!audioCtx) audioCtx = new Ctx();
      if (audioCtx.state === 'suspended') audioCtx.resume();
    } catch (_) {}
  }

  function beep(ok) {
    try {
      if (!audioCtx) unlockAudio();
      if (!audioCtx) return;
      var osc = audioCtx.createOscillator();
      var gain = audioCtx.createGain();
      osc.type = ok ? 'sine' : 'sawtooth';
      osc.frequency.value = ok ? 1280 : 320;
      gain.gain.setValueAtTime(0.14, audioCtx.currentTime);
      gain.gain.exponentialRampToValueAtTime(0.001, audioCtx.currentTime + (ok ? 0.11 : 0.22));
      osc.connect(gain);
      gain.connect(audioCtx.destination);
      osc.start();
      osc.stop(audioCtx.currentTime + (ok ? 0.12 : 0.24));
    } catch (_) {}
    try {
      if (navigator.vibrate) navigator.vibrate(ok ? 65 : [80, 40, 80]);
    } catch (_) {}
  }

  function triggerFlash() {
    flashRing.classList.add('on');
    window.setTimeout(function () { flashRing.classList.remove('on'); }, 220);
  }

  function normalizeCode(raw) {
    return String(raw || '')
      .replace(/[\u0000-\u001F\u007F]/g, '')
      .trim()
      .slice(0, 128);
  }

  function connectWebSocket() {
    if (ws && (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING)) return;
    var proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
    var url = proto + '//' + window.location.host + basePath + '/ws';
    setConnectionState('', 'جاري الاتصال...');
    try {
      ws = new WebSocket(url);
    } catch (_) {
      setConnectionState('err', 'تعذر الاتصال');
      scheduleReconnect();
      return;
    }

    ws.onopen = function () {
      setConnectionState('ok', 'متصل بالكاشير');
      if (wsPingTimer) window.clearInterval(wsPingTimer);
      wsPingTimer = window.setInterval(function () {
        if (ws && ws.readyState === WebSocket.OPEN) {
          try { ws.send(JSON.stringify({ type: 'PING', timestamp: Date.now() })); } catch (_) {}
        }
      }, 25000);
    };

    ws.onmessage = function (ev) {
      try {
        var msg = JSON.parse(ev.data);
        if (msg && msg.type === 'SCAN_ACK' && msg.data) {
          var status = msg.data.status;
          var text = msg.data.message || ('تم الاستلام: ' + (msg.data.barcode || ''));
          showFeedback(text, status === 'error' ? 'err' : 'ok');
          if (status === 'error') beep(false);
        } else if (msg && msg.type === 'SESSION_REVOKED') {
          setConnectionState('err', 'تم إنهاء الجلسة');
          stopCamera();
          showFeedback('تم تغيير رمز الربط من شاشة الكاشير. امسح الرمز الجديد.', 'err');
        }
      } catch (_) {}
    };

    ws.onclose = function (ev) {
      if (wsPingTimer) {
        window.clearInterval(wsPingTimer);
        wsPingTimer = null;
      }
      if (ev && ev.code === 4001) {
        setConnectionState('err', 'رمز منتهي');
        return;
      }
      setConnectionState('err', 'انقطع الاتصال');
      scheduleReconnect();
    };

    ws.onerror = function () {
      setConnectionState('err', 'خطأ بالاتصال');
    };
  }

  // Fallback for browsers that refuse wss:// on a self-signed cert (iOS Safari): plain HTTPS heartbeat.
  function httpPing() {
    if (ws && ws.readyState === WebSocket.OPEN) return;
    fetch(basePath + '/ping', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' })
      .then(function (r) {
        if (r.ok) setConnectionState('ok', 'متصل بالكاشير');
        else if (r.status === 404) setConnectionState('err', 'رمز منتهي');
      })
      .catch(function () { setConnectionState('err', 'تعذر الوصول للكاشير'); });
  }

  function scheduleReconnect() {
    if (wsReconnectTimer) return;
    wsReconnectTimer = window.setTimeout(function () {
      wsReconnectTimer = null;
      connectWebSocket();
    }, 2000);
  }

  function sendBarcode(rawCode, format, forceResend) {
    var code = normalizeCode(rawCode);
    if (!code) return;
    var now = Date.now();
    if (!forceResend && code === lastSubmittedCode && (now - lastSubmittedAt) < cooldownMs) {
      return;
    }

    lastSubmittedCode = code;
    lastSubmittedAt = now;
    scanCount += 1;
    lastCodeEl.textContent = code;
    scanCountEl.textContent = String(scanCount);
    resendBtn.disabled = false;
    triggerFlash();
    beep(true);
    showFeedback('تم الإرسال: ' + code, 'ok');

    var payload = {
      barcode: code,
      format: format || 'unknown',
      scannedAt: now,
      scanId: String(now) + '-' + String(scanCount)
    };

    if (ws && ws.readyState === WebSocket.OPEN) {
      try {
        ws.send(JSON.stringify({ type: 'SCAN', data: payload }));
        return;
      } catch (_) {}
    }

    fetch(basePath + '/scan', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload)
    })
      .then(function (r) { return r.json(); })
      .then(function (res) {
        if (res && res.error) showFeedback(res.error, 'err');
      })
      .catch(function () {
        showFeedback('تعذر إرسال الباركود إلى الكاشير', 'err');
      });
  }

  function getZxingReader() {
    if (zxReader) return zxReader;
    if (!window.ZXing || !window.ZXing.BrowserMultiFormatReader) return null;
    var hints = null;
    if (window.ZXing.DecodeHintType) {
      hints = new Map();
      hints.set(window.ZXing.DecodeHintType.TRY_HARDER, true);
    }
    zxReader = new window.ZXing.BrowserMultiFormatReader(hints, 220);
    return zxReader;
  }

  function stopCamera() {
    scanningActive = false;
    if (rafId) {
      window.clearTimeout(rafId);
      rafId = null;
    }
    if (zxReader) {
      try { zxReader.reset(); } catch (_) {}
    }
    if (activeStream) {
      activeStream.getTracks().forEach(function (t) { try { t.stop(); } catch (_) {} });
      activeStream = null;
    }
    videoEl.srcObject = null;
    torchOn = false;
    torchBtn.classList.remove('active');
    torchBtn.disabled = true;
  }

  async function refreshCameraList() {
    try {
      if (!navigator.mediaDevices || !navigator.mediaDevices.enumerateDevices) return;
      var devs = await navigator.mediaDevices.enumerateDevices();
      videoDevices = devs.filter(function (d) { return d.kind === 'videoinput'; });
      switchBtn.disabled = videoDevices.length < 2;
    } catch (_) {}
  }

  function detectTorchSupport(stream) {
    try {
      var track = stream.getVideoTracks()[0];
      if (!track || typeof track.getCapabilities !== 'function') {
        torchBtn.disabled = true;
        return;
      }
      var caps = track.getCapabilities();
      torchBtn.disabled = !caps || !caps.torch;
    } catch (_) {
      torchBtn.disabled = true;
    }
  }

  async function startNativeLoop() {
    engineLabel.textContent = 'المحرك: فائق السرعة (Native)';
    var busy = false;
    async function tick() {
      if (!scanningActive) return;
      if (!busy && videoEl.readyState >= 2) {
        busy = true;
        try {
          var codes = await barcodeDetector.detect(videoEl);
          if (codes && codes.length > 0 && codes[0].rawValue) {
            sendBarcode(codes[0].rawValue, codes[0].format || 'native', false);
          }
        } catch (_) {}
        busy = false;
      }
      if (scanningActive) {
        rafId = window.setTimeout(tick, 90);
      }
    }
    tick();
  }

  function startZxingLoop(stream) {
    var reader = getZxingReader();
    if (!reader) {
      showFeedback('مكتبة قراءة الباركود غير محملة', 'err');
      return;
    }
    engineLabel.textContent = 'المحرك: متعدد الصيغ (ZXing)';
    try {
      reader.decodeFromStream(stream, videoEl, function (result) {
        if (!scanningActive) return;
        if (result && typeof result.getText === 'function') {
          var fmt = typeof result.getBarcodeFormat === 'function' ? String(result.getBarcodeFormat()) : 'zxing';
          sendBarcode(result.getText(), fmt, false);
        }
      });
    } catch (err) {
      showFeedback('تعذر تشغيل قارئ الباركود: ' + (err && err.message ? err.message : ''), 'err');
    }
  }

  async function startCamera(deviceId) {
    unlockAudio();
    stopCamera();
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      camOverlay.classList.remove('hidden');
      overlayTitle.textContent = 'الكاميرا غير متاحة عبر المتصفح';
      overlayDesc.textContent = 'تأكد من فتح الرابط عبر HTTPS وقبول الشهادة الأمنية، أو استخدم التقاط الصورة بالأسفل.';
      return;
    }

    var videoConstraints = deviceId
      ? { deviceId: { exact: deviceId }, width: { ideal: 1280 }, height: { ideal: 720 } }
      : { facingMode: { ideal: 'environment' }, width: { ideal: 1280 }, height: { ideal: 720 } };

    try {
      var stream = await navigator.mediaDevices.getUserMedia({ video: videoConstraints, audio: false });
      activeStream = stream;
      videoEl.srcObject = stream;
      await videoEl.play().catch(function () {});
      camOverlay.classList.add('hidden');
      scanningActive = true;
      detectTorchSupport(stream);
      await refreshCameraList();

      if (!barcodeDetector && 'BarcodeDetector' in window) {
        try {
          barcodeDetector = new window.BarcodeDetector({
            formats: ['ean_13', 'ean_8', 'upc_a', 'upc_e', 'code_128', 'code_39', 'code_93', 'itf', 'codabar', 'qr_code', 'data_matrix']
          });
        } catch (_) {
          barcodeDetector = null;
        }
      }

      if (barcodeDetector) {
        await startNativeLoop();
      } else {
        startZxingLoop(stream);
      }
    } catch (err) {
      camOverlay.classList.remove('hidden');
      overlayTitle.textContent = 'تعذر فتح الكاميرا';
      overlayDesc.textContent = (err && err.name === 'NotAllowedError')
        ? 'يرجى السماح بصلاحية الكاميرا في المتصفح ثم الضغط على إعادة المحاولة.'
        : 'تأكد من عدم استخدام الكاميرا في تطبيق آخر أو استخدم التقاط الصورة بالأسفل.';
      startBtn.textContent = 'إعادة المحاولة';
    }
  }

  startBtn.addEventListener('click', function () {
    startCamera();
  });

  torchBtn.addEventListener('click', async function () {
    if (!activeStream) return;
    var track = activeStream.getVideoTracks()[0];
    if (!track) return;
    try {
      torchOn = !torchOn;
      await track.applyConstraints({ advanced: [{ torch: torchOn }] });
      torchBtn.classList.toggle('active', torchOn);
    } catch (_) {
      torchOn = false;
      torchBtn.classList.remove('active');
    }
  });

  switchBtn.addEventListener('click', function () {
    if (videoDevices.length < 2) return;
    selectedDeviceIndex = (selectedDeviceIndex + 1) % videoDevices.length;
    startCamera(videoDevices[selectedDeviceIndex].deviceId);
  });

  cooldownBtn.addEventListener('click', function () {
    cooldownIdx = (cooldownIdx + 1) % COOLDOWN_MODES.length;
    cooldownMs = COOLDOWN_MODES[cooldownIdx].ms;
    cooldownBtn.textContent = COOLDOWN_MODES[cooldownIdx].label;
  });

  resendBtn.addEventListener('click', function () {
    unlockAudio();
    if (lastSubmittedCode) sendBarcode(lastSubmittedCode, 'manual_resend', true);
  });

  manualForm.addEventListener('submit', function (ev) {
    ev.preventDefault();
    unlockAudio();
    var val = normalizeCode(manualInput.value);
    if (!val) return;
    sendBarcode(val, 'manual', true);
    manualInput.value = '';
  });

  photoInput.addEventListener('change', async function () {
    unlockAudio();
    var file = photoInput.files && photoInput.files[0];
    if (!file) return;
    var objUrl = URL.createObjectURL(file);
    try {
      var img = new Image();
      img.src = objUrl;
      await new Promise(function (resolve, reject) {
        img.onload = resolve;
        img.onerror = reject;
      });
      if ('BarcodeDetector' in window) {
        try {
          var det = barcodeDetector || new window.BarcodeDetector();
          var found = await det.detect(img);
          if (found && found.length > 0 && found[0].rawValue) {
            sendBarcode(found[0].rawValue, found[0].format || 'photo', true);
            return;
          }
        } catch (_) {}
      }
      var reader = getZxingReader();
      if (reader) {
        var res = await reader.decodeFromImage(undefined, objUrl);
        if (res && typeof res.getText === 'function') {
          sendBarcode(res.getText(), 'photo_zxing', true);
          return;
        }
      }
      showFeedback('لم يتم العثور على باركود واضح في الصورة', 'err');
      beep(false);
    } catch (_) {
      showFeedback('تعذر قراءة الباركود من الصورة، جرّب صورة أقرب وأوضح', 'err');
      beep(false);
    } finally {
      URL.revokeObjectURL(objUrl);
      photoInput.value = '';
    }
  });

  window.addEventListener('pagehide', stopCamera);
  connectWebSocket();
  httpPing();
  window.setInterval(httpPing, 5000);
})();
`;

function renderMobileScannerScript() {
  return CLIENT_SCRIPT;
}

module.exports = {
  renderMobileScannerHtml,
  renderMobileScannerScript,
};
