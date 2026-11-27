/**
 * Milo — Realtime Notifications & Sound Engine
 * Handles Web Audio synthesized chimes, Browser/PWA push alerts, unread badges,
 * and global Supabase Realtime subscriptions for requests & incoming messages.
 * @author Shiva Tiwari
 */

let audioCtx = null;
let notifChan = null;
let notifUserId = null;
let titleFlashTimer = null;
const BASE_TITLE = document.title || 'Milo — Meet people who like what you like';
const unreadChatIds = new Set();
const seenMsgIds = new Set();
const seenReqIds = new Set();

// ==========================================
// SOUND PREFERENCES & WEB AUDIO CHIMES
// ==========================================
function isSoundOn() {
  try {
    return localStorage.getItem('milo_sound') !== '0';
  } catch (e) {
    return true;
  }
}

function setSoundOn(enabled) {
  try {
    localStorage.setItem('milo_sound', enabled ? '1' : '0');
  } catch (e) {}
  updateNotifUI();
}

function unlockAudio() {
  try {
    const Ctx = window.AudioContext || window.webkitAudioContext;
    if (!Ctx) return null;
    if (!audioCtx) audioCtx = new Ctx();
    if (audioCtx.state === 'suspended') {
      audioCtx.resume().catch(() => {});
    }
    return audioCtx;
  } catch (e) {
    return null;
  }
}

// Unlock Web Audio cleanly on first user interaction
['pointerdown', 'keydown'].forEach(evt => {
  window.addEventListener(evt, unlockAudio, { once: true, passive: true });
});

function playNotes(notes, type = 'sine', peakGain = 0.12) {
  if (!isSoundOn()) return;
  try {
    const ctx = unlockAudio();
    if (!ctx || ctx.state !== 'running') return;
    const now = ctx.currentTime;
    notes.forEach(([freq, offset, dur]) => {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = type;
      osc.frequency.setValueAtTime(freq, now + offset);
      gain.gain.setValueAtTime(0.0001, now + offset);
      gain.gain.exponentialRampToValueAtTime(peakGain, now + offset + 0.015);
      gain.gain.exponentialRampToValueAtTime(0.0001, now + offset + dur);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(now + offset);
      osc.stop(now + offset + dur + 0.02);
    });
  } catch (e) {}
}

function playMsgSound(soft = false) {
  if (soft) {
    // Crisp gentle pop when chat window is already open & visible
    playNotes([[659.25, 0, 0.11]], 'sine', 0.06);
  } else {
    // Warm rising chime for unread / background messages
    playNotes([
      [523.25, 0, 0.12],
      [659.25, 0.07, 0.14],
      [783.99, 0.14, 0.22]
    ], 'sine', 0.12);
  }
}

function playReqSound() {
  // Distinct cheerful chime for new friend/dating request or acceptance
  playNotes([
    [587.33, 0, 0.13],
    [783.99, 0.09, 0.14],
    [987.77, 0.18, 0.26]
  ], 'triangle', 0.11);
}

function toggleSound() {
  const next = !isSoundOn();
  setSoundOn(next);
  if (next) {
    unlockAudio();
    playMsgSound(false);
    toast('Notification sounds turned on 🔊');
  } else {
    toast('Notification sounds muted 🔇');
  }
}

// ==========================================
// BROWSER / PWA PUSH NOTIFICATIONS
// ==========================================
async function requestNotifPermission() {
  unlockAudio();
  if (!('Notification' in window)) {
    toast('Browser alerts are not supported here. On iPhone, tap Share → Add to Home Screen.');
    return;
  }
  if (Notification.permission === 'granted') {
    toast('Browser alerts are already enabled 🔔');
    updateNotifUI();
    return;
  }
  if (Notification.permission === 'denied') {
    toast('Alerts are blocked in browser settings. Tap the lock icon near the URL bar to allow Notifications.');
    updateNotifUI();
    return;
  }
  try {
    const res = await Notification.requestPermission();
    updateNotifUI();
    if (res === 'granted') {
      playReqSound();
      toast('Instant notifications enabled! 🔔');
      showBrowserNotification(
        'Milo Alerts Enabled 🔔',
        'You will now get instant notifications for new requests and chat messages.',
        'milo-welcome'
      );
    } else {
      toast('Notifications skipped. You can enable them anytime from Chats.');
    }
  } catch (e) {
    toast('Could not enable notifications: ' + e.message);
  }
}

function dismissNotifBanner() {
  try {
    localStorage.setItem('milo_notif_dismissed', '1');
  } catch (e) {}
  if ($('notifBanner')) $('notifBanner').hidden = true;
}

async function showBrowserNotification(title, body, tag = 'milo-alert', openTarget = 'chats') {
  if (!('Notification' in window) || Notification.permission !== 'granted') return;
  const opts = {
    body,
    icon: '/icon-192.png',
    badge: '/icon-192.png',
    tag,
    renotify: true,
    data: { target: openTarget }
  };

  try {
    // Prefer ServiceWorkerRegistration.showNotification (required on Android Chrome & PWAs)
    if ('serviceWorker' in navigator) {
      const reg = await navigator.serviceWorker.getRegistration();
      if (reg && typeof reg.showNotification === 'function') {
        await reg.showNotification(title, opts);
        return;
      }
    }
    const n = new Notification(title, opts);
    n.onclick = () => {
      window.focus();
      if (typeof openInbox === 'function') openInbox();
      n.close();
    };
  } catch (e) {}
}

// ==========================================
// TAB TITLE FLASH & BADGE SYNCHRONIZATION
// ==========================================
function clearTitleFlash() {
  if (titleFlashTimer) {
    clearInterval(titleFlashTimer);
    titleFlashTimer = null;
  }
  document.title = BASE_TITLE;
}

function flashTitle(alertTitle) {
  if (!document.hidden) return;
  clearTitleFlash();
  let flip = false;
  document.title = alertTitle;
  titleFlashTimer = setInterval(() => {
    if (!document.hidden) {
      clearTitleFlash();
      return;
    }
    flip = !flip;
    document.title = flip ? BASE_TITLE : alertTitle;
  }, 1200);
}

window.addEventListener('focus', clearTitleFlash);
document.addEventListener('visibilitychange', () => {
  if (!document.hidden) clearTitleFlash();
});

function updateInboxBadge() {
  const incCount = (conns || []).filter(c => c.status === 'pending' && c.incoming).length;
  const totalUnread = incCount + unreadChatIds.size;
  const badge = totalUnread > 0 ? ` (${totalUnread})` : '';
  if ($('inboxBtn')) {
    $('inboxBtn').textContent = 'Chats' + badge;
    $('inboxBtn').classList.toggle('has-unread', totalUnread > 0);
  }
  if ($('mInboxBtn')) {
    $('mInboxBtn').textContent = '💬 Chats' + badge;
  }
}

function updateNotifUI() {
  const soundOn = isSoundOn();
  if ($('soundBtn')) {
    $('soundBtn').textContent = soundOn ? '🔊 Sound On' : '🔇 Muted';
  }
  if ($('mSoundBtn')) {
    $('mSoundBtn').textContent = soundOn ? '🔊 Sound: On' : '🔇 Sound: Off';
  }

  const perm = 'Notification' in window ? Notification.permission : 'unsupported';
  const alertLabel =
    perm === 'granted'
      ? '🔔 Alerts On'
      : perm === 'denied'
      ? '🔕 Alerts Blocked'
      : '🔔 Enable Alerts';

  if ($('alertBtn')) $('alertBtn').textContent = alertLabel;
  if ($('mAlertBtn')) $('mAlertBtn').textContent = alertLabel;

  if ($('notifBanner')) {
    let dismissed = false;
    try {
      dismissed = localStorage.getItem('milo_notif_dismissed') === '1';
    } catch (e) {}
    const shouldShow = !!me && perm === 'default' && !dismissed;
    $('notifBanner').hidden = !shouldShow;
  }
}

// ==========================================
// SUPABASE REALTIME NOTIFICATION LISTENER
// ==========================================
async function handleRealtimeRequestInsert(payload) {
  const req = payload?.new;
  if (!req || seenReqIds.has('ins-' + req.id)) return;
  seenReqIds.add('ins-' + req.id);

  if (typeof loadConns === 'function') await loadConns();
  if ($('inBg')?.classList.contains('show') && $('chatView')?.hidden && typeof renderInbox === 'function') {
    renderInbox();
  }

  const sender = (conns || []).find(c => c.id === req.id);
  const who = sender ? sender.name : 'Someone';
  const modeLabel = req.mode || 'Milo';

  playReqSound();
  toast(`💌 ${who} sent you a ${modeLabel} request!`);
  showBrowserNotification(
    `New ${modeLabel} Request 💌`,
    `${who} wants to connect with you on Milo!`,
    'milo-req-' + req.id,
    'chats'
  );
  flashTitle(`💌 ${who} wants to connect · Milo`);
}

async function handleRealtimeRequestUpdate(payload) {
  const req = payload?.new;
  if (!req || req.status !== 'accepted' || seenReqIds.has('acc-' + req.id)) return;
  seenReqIds.add('acc-' + req.id);

  if (typeof loadConns === 'function') await loadConns();
  if ($('inBg')?.classList.contains('show') && $('chatView')?.hidden && typeof renderInbox === 'function') {
    renderInbox();
  }
  if ($('people') && !$('people').hidden && typeof load === 'function') {
    load();
  }

  const peer = (conns || []).find(c => c.id === req.id);
  const who = peer ? peer.name : 'Your connection';

  playReqSound();
  toast(`🎉 ${who} accepted your request! Open Chats to talk.`);
  showBrowserNotification(
    'Request Accepted! 🎉',
    `${who} accepted your request on Milo. Say hi!`,
    'milo-acc-' + req.id,
    'chats'
  );
  flashTitle(`🎉 ${who} accepted · Milo`);
}

async function handleRealtimeMessageInsert(payload) {
  const msg = payload?.new;
  if (!msg || msg.sender_id === myId || seenMsgIds.has(msg.id)) return;
  seenMsgIds.add(msg.id);

  const inOpenChat =
    $('inBg')?.classList.contains('show') &&
    typeof chatReq !== 'undefined' &&
    chatReq &&
    chatReq.id === msg.request_id;

  if (inOpenChat) {
    if (typeof addMsg === 'function') addMsg(msg);
    if (!document.hidden) {
      playMsgSound(true);
      return;
    }
  } else {
    unreadChatIds.add(msg.request_id);
  }

  let conn = (conns || []).find(c => c.id === msg.request_id);
  if (!conn && typeof loadConns === 'function') {
    await loadConns();
    conn = (conns || []).find(c => c.id === msg.request_id);
  } else {
    updateInboxBadge();
  }

  if (!inOpenChat && $('inBg')?.classList.contains('show') && $('chatView')?.hidden && typeof renderInbox === 'function') {
    renderInbox();
  }

  const who = conn ? conn.name : 'New message';
  const body = (msg.body || '').trim();
  const snippet = body.length > 70 ? body.slice(0, 67) + '...' : body;

  playMsgSound(false);
  if (!inOpenChat) {
    toast(`💬 ${who}: ${snippet}`);
  }
  showBrowserNotification(
    `💬 ${who}`,
    snippet || 'Sent you a message on Milo',
    'milo-msg-' + msg.request_id,
    'chats'
  );
  flashTitle(`💬 ${who} messaged · Milo`);
}

function initNotifications(userId) {
  sb = getSb();
  if (!sb || !userId) return;
  updateNotifUI();

  if (notifUserId === userId && notifChan) return;
  stopNotifications();
  notifUserId = userId;

  notifChan = sb
    .channel('milo-notify-' + userId)
    .on(
      'postgres_changes',
      { event: 'INSERT', schema: 'public', table: 'friend_requests', filter: 'to_id=eq.' + userId },
      handleRealtimeRequestInsert
    )
    .on(
      'postgres_changes',
      { event: 'UPDATE', schema: 'public', table: 'friend_requests', filter: 'from_id=eq.' + userId },
      handleRealtimeRequestUpdate
    )
    .on(
      'postgres_changes',
      { event: 'INSERT', schema: 'public', table: 'messages' },
      handleRealtimeMessageInsert
    )
    .subscribe();
}

function stopNotifications() {
  if (notifChan && sb) {
    try {
      sb.removeChannel(notifChan);
    } catch (e) {}
  }
  notifChan = null;
  notifUserId = null;
  unreadChatIds.clear();
  clearTitleFlash();
  updateInboxBadge();
  updateNotifUI();
}
