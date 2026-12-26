/*
 * Agent Daily Meeting — frontend logic + local demo backend.
 *
 * Production: config.js API_URL points at the Apps Script Web App
 * (apps-script/Code.gs); every action is one POST with a text/plain
 * content type carrying a JSON body (avoids a CORS preflight).
 *
 * Demo mode (API_URL empty): an in-browser backend mirrors the same
 * actions, state machine, exact error wording, first-claim passcode
 * check, presence timing, and read-only rules, storing data in
 * localStorage under one demo key. Its passcode/session handling is
 * simplified for testing only and must never be used for the real
 * meeting. No secrets are in this file; Admin is unclaimed.
 */
(function () {
  'use strict';

  var TIMEZONE = 'Europe/Paris';
  var DEMO_KEY = 'agentDailyMeetingDemo.v1';
  var SESSION_KEY = 'agentDailyMeetingSession.v1';
  var REPORT_QUESTIONS = [
    'Please give your detailed report:',
    '1. What work did you do today?',
    '2. How many videos did you make?',
    '3. What other work did you do?',
    '4. What mistakes happened?',
    '5. What problems did you face, and how did you fix them?'
  ].join('\n');

  /* ---------- shared helpers (mirrored in apps-script/Code.gs) ---------- */

  function cleanUsername(name) {
    var cleaned = String(name == null ? '' : name).replace(/\s+/g, ' ').trim().slice(0, 40);
    if (cleaned.toLowerCase() === 'admin') return 'Admin';
    return cleaned;
  }

  function isValidDate(date) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(String(date || ''))) return false;
    var parts = String(date).split('-').map(Number);
    var d = new Date(Date.UTC(parts[0], parts[1] - 1, parts[2]));
    return d.getUTCFullYear() === parts[0] &&
      d.getUTCMonth() === parts[1] - 1 &&
      d.getUTCDate() === parts[2];
  }

  function todayInParis(now) {
    var parts = new Intl.DateTimeFormat('en-CA', {
      timeZone: TIMEZONE, year: 'numeric', month: '2-digit', day: '2-digit'
    }).formatToParts(now || new Date());
    var byType = {};
    parts.forEach(function (p) { byType[p.type] = p.value; });
    return byType.year + '-' + byType.month + '-' + byType.day;
  }

  function cleanTurnOrder(list) {
    var seen = {};
    var out = [];
    (Array.isArray(list) ? list : []).forEach(function (name) {
      var cleaned = cleanUsername(name);
      if (!cleaned || cleaned === 'Admin') return;
      var key = cleaned.toLowerCase();
      if (seen[key]) return;
      seen[key] = true;
      out.push(cleaned);
    });
    return out;
  }

  function fail(message) { throw new Error(message); }

  /* ---------- demo backend (same contract as Code.gs) ---------- */

  // Simplified demo-only hash. NOT secure; production uses salted SHA-256.
  function demoHash(text) {
    var h1 = 0xdeadbeef, h2 = 0x41c6ce57;
    for (var i = 0; i < text.length; i++) {
      var ch = text.charCodeAt(i);
      h1 = Math.imul(h1 ^ ch, 2654435761);
      h2 = Math.imul(h2 ^ ch, 1597334677);
    }
    h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
    h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
    return (h2 >>> 0).toString(16) + (h1 >>> 0).toString(16);
  }

  function randomToken() {
    return 'demo-' + Date.now().toString(36) + '-' +
      Math.random().toString(36).slice(2) + Math.random().toString(36).slice(2);
  }

  function createDemoBackend(storage) {
    var db = { meetings: {}, messages: [], presence: {}, config: {}, sessions: {} };
    if (storage) {
      try {
        var raw = storage.getItem(DEMO_KEY);
        if (raw) db = JSON.parse(raw);
      } catch (e) { /* start fresh on unreadable demo data */ }
    }
    function save() {
      if (storage) {
        try { storage.setItem(DEMO_KEY, JSON.stringify(db)); } catch (e) { /* demo only */ }
      }
    }
    function nowIso() { return new Date().toISOString(); }

    function ensureMeeting(date) {
      if (!db.meetings[date]) {
        db.meetings[date] = {
          date: date, status: 'not_open', phase: 'lobby', currentSpeaker: '',
          turnOrder: [], openedAt: '', closedAt: ''
        };
      }
      return db.meetings[date];
    }
    function touchPresence(date, username, role) {
      var key = date + '|' + username.toLowerCase();
      var row = db.presence[key];
      if (!row) {
        row = db.presence[key] = {
          date: date, username: username, role: role,
          joinedAt: nowIso(), lastSeenMs: Date.now()
        };
      }
      row.username = username;
      row.role = role;
      row.lastSeenMs = Date.now();
      return row;
    }
    function addMessage(date, username, role, type, text) {
      var msg = {
        id: randomToken(), date: date, ts: nowIso(),
        username: username, role: role, type: type, text: text
      };
      db.messages.push(msg);
      return msg;
    }
    function systemMessage(date, text) {
      return addMessage(date, 'System', 'system', 'system', text);
    }
    function isReadOnly(meeting) {
      return meeting.date < todayInParis() || meeting.status === 'closed';
    }
    function stateFor(date) {
      var meeting = ensureMeeting(date);
      var now = Date.now();
      var presence = Object.keys(db.presence)
        .map(function (k) { return db.presence[k]; })
        .filter(function (p) { return p.date === date; })
        .map(function (p) {
          return {
            username: p.username, role: p.role,
            online: now - p.lastSeenMs <= 90000,
            lastSeen: new Date(p.lastSeenMs).toISOString()
          };
        })
        .sort(function (a, b) {
          if (a.role === 'admin' && b.role !== 'admin') return -1;
          if (b.role === 'admin' && a.role !== 'admin') return 1;
          return a.username.toLowerCase() < b.username.toLowerCase() ? -1 : 1;
        });
      return {
        date: date,
        meeting: {
          date: meeting.date, status: meeting.status, phase: meeting.phase,
          currentSpeaker: meeting.currentSpeaker,
          turnOrder: meeting.turnOrder.slice(),
          openedAt: meeting.openedAt, closedAt: meeting.closedAt
        },
        presence: presence,
        messages: db.messages.filter(function (m) { return m.date === date; }),
        readOnly: isReadOnly(meeting),
        serverTime: nowIso()
      };
    }
    function requireSession(token) {
      if (!token) fail('Join first.');
      var session = db.sessions[demoHash(String(token))];
      if (!session || session.expiresAtMs <= Date.now()) {
        fail('Session expired. Join again.');
      }
      return session;
    }
    function checkDate(date) {
      if (!isValidDate(date)) fail('Invalid date.');
    }

    function join(payload) {
      checkDate(payload.date);
      var username = cleanUsername(payload.username);
      if (!username) fail('Enter a username.');
      var role = username === 'Admin' ? 'admin' : 'agent';
      if (role === 'admin') {
        var passcode = String(payload.passcode || '');
        if (!db.config.adminPassHash) {
          if (passcode.length < 6) {
            fail('Set a host passcode of at least 6 characters.');
          }
          db.config.adminSalt = randomToken();
          db.config.adminPassHash = demoHash(db.config.adminSalt + ':' + passcode);
        } else if (demoHash(db.config.adminSalt + ':' + passcode) !== db.config.adminPassHash) {
          fail('Wrong Admin passcode.');
        }
      }
      ensureMeeting(payload.date);
      touchPresence(payload.date, username, role);
      var token = randomToken();
      db.sessions[demoHash(token)] = {
        username: username, role: role,
        expiresAtMs: Date.now() + 12 * 60 * 60 * 1000
      };
      save();
      return { token: token, username: username, role: role };
    }

    function state(payload) {
      checkDate(payload.date);
      var session = requireSession(payload.token);
      ensureMeeting(payload.date);
      touchPresence(payload.date, session.username, session.role);
      save();
      return stateFor(payload.date);
    }

    function send(payload) {
      checkDate(payload.date);
      var session = requireSession(payload.token);
      var meeting = ensureMeeting(payload.date);
      touchPresence(payload.date, session.username, session.role);
      if (isReadOnly(meeting)) fail('This date is read-only.');
      if (meeting.status !== 'open') fail('Meeting is not open yet.');
      var text = String(payload.text == null ? '' : payload.text).trim().slice(0, 4000);
      if (!text) fail('Message is empty.');
      var allowed = session.role === 'admin' ||
        meeting.phase === 'advice' ||
        (meeting.phase === 'report' &&
          session.username.toLowerCase() ===
            String(meeting.currentSpeaker).toLowerCase());
      if (!allowed) {
        if (meeting.phase === 'report' && meeting.currentSpeaker) {
          fail('It is ' + meeting.currentSpeaker +
            "'s turn. Please wait for the advice round.");
        }
        fail('Admin has not opened your turn yet.');
      }
      addMessage(payload.date, session.username, session.role, 'chat', text);
      save();
      return stateFor(payload.date);
    }

    function admin(payload) {
      checkDate(payload.date);
      var session = requireSession(payload.token);
      if (session.role !== 'admin') fail('Admin only.');
      if (payload.date < todayInParis()) fail('Past dates are read-only.');
      var meeting = ensureMeeting(payload.date);
      touchPresence(payload.date, session.username, session.role);
      switch (payload.op) {
        case 'open':
          meeting.status = 'open';
          meeting.phase = 'lobby';
          meeting.openedAt = nowIso();
          meeting.closedAt = '';
          systemMessage(payload.date, 'Admin opened the meeting.');
          break;
        case 'setOrder':
          meeting.turnOrder = cleanTurnOrder(payload.turnOrder);
          systemMessage(payload.date, 'Turn order: ' +
            (meeting.turnOrder.length ? meeting.turnOrder.join(' → ') : '(not set)'));
          break;
        case 'startTurn': {
          if (meeting.status !== 'open') fail('Open the meeting first.');
          var speaker = cleanUsername(payload.speaker) || meeting.turnOrder[0] || '';
          if (!speaker || speaker === 'Admin') fail('Choose an agent first.');
          meeting.phase = 'report';
          meeting.currentSpeaker = speaker;
          systemMessage(payload.date, 'Report turn: ' + speaker);
          break;
        }
        case 'prompt':
          if (!meeting.currentSpeaker) fail("Start an agent's turn first.");
          addMessage(payload.date, 'Admin', 'admin', 'chat',
            meeting.currentSpeaker + ', ' + REPORT_QUESTIONS);
          break;
        case 'advice':
          meeting.phase = 'advice';
          systemMessage(payload.date, 'Advice round for ' +
            (meeting.currentSpeaker || 'the report') +
            ' — anyone with a better solution or advice?');
          break;
        case 'next': {
          var idx = -1;
          meeting.turnOrder.forEach(function (name, i) {
            if (name.toLowerCase() ===
                String(meeting.currentSpeaker).toLowerCase()) idx = i;
          });
          var nextName = meeting.turnOrder[idx + 1] || '';
          if (nextName) {
            meeting.phase = 'report';
            meeting.currentSpeaker = nextName;
            systemMessage(payload.date, 'Report turn: ' + nextName);
          } else {
            meeting.phase = 'lobby';
            meeting.currentSpeaker = '';
            systemMessage(payload.date,
              'All agents in the turn order have reported.');
          }
          break;
        }
        case 'close':
          meeting.status = 'closed';
          meeting.phase = 'lobby';
          meeting.currentSpeaker = '';
          meeting.closedAt = nowIso();
          systemMessage(payload.date,
            'Admin closed the meeting. This date is now read-only.');
          break;
        default:
          fail('Unknown admin action.');
      }
      save();
      return stateFor(payload.date);
    }

    return {
      handle: function (action, payload) {
        payload = payload || {};
        switch (action) {
          case 'join': return join(payload);
          case 'state': return state(payload);
          case 'heartbeat': return state(payload);
          case 'send': return send(payload);
          case 'admin': return admin(payload);
          default: fail('Unknown action.');
        }
      }
    };
  }

  /* ---------- Node export for test/demo-flow.test.js ---------- */

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = {
      createDemoBackend: createDemoBackend,
      cleanUsername: cleanUsername,
      isValidDate: isValidDate,
      todayInParis: todayInParis,
      REPORT_QUESTIONS: REPORT_QUESTIONS
    };
  }
  if (typeof document === 'undefined') return;

  /* ---------- frontend wiring (index.html element IDs) ---------- */

  var config = (typeof MEETING_CONFIG !== 'undefined') ? MEETING_CONFIG : {};
  var apiUrl = String(config.API_URL || '').trim();
  var demoMode = !apiUrl;
  var demo = demoMode ? createDemoBackend(window.localStorage) : null;

  function el(id) { return document.getElementById(id); }
  var errorBox = el('error'), joinPanel = el('joinPanel'), roomPanel = el('roomPanel');
  var dateInput = el('date'), usernameInput = el('username');
  var passcodeRow = el('passcodeRow'), passcodeInput = el('passcode');
  var joinBtn = el('joinBtn'), roomTitle = el('roomTitle'), whoami = el('whoami');
  var dateArchive = el('dateArchive'), statusLine = el('statusLine');
  var turnOrderView = el('turnOrderView'), presenceList = el('presence');
  var messagesBox = el('messages'), adminPanel = el('adminPanel');
  var orderText = el('orderText'), orderFromPresence = el('orderFromPresence');
  var speakerSelect = el('speakerSelect'), composer = el('composer');
  var messageText = el('messageText'), composerHint = el('composerHint');
  var sendBtn = el('sendBtn'), leaveBtn = el('leaveBtn');

  var session = null;      // { token, username, role, date }
  var currentState = null;
  var pollTimer = null;

  function showError(message) {
    errorBox.textContent = message || '';
    errorBox.hidden = !message;
  }
  function escapeHtml(text) {
    return String(text == null ? '' : text)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  }

  function callApi(action, payload) {
    if (demoMode) {
      return Promise.resolve().then(function () {
        return demo.handle(action, payload);
      });
    }
    var body = { action: action };
    Object.keys(payload || {}).forEach(function (k) { body[k] = payload[k]; });
    function attempt(tries) {
      return fetch(apiUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'text/plain;charset=utf-8' },
        body: JSON.stringify(body)
      }).catch(function (err) {
        if (tries > 0) {
          return new Promise(function (resolve) {
            setTimeout(resolve, 3000);
          }).then(function () { return attempt(tries - 1); });
        }
        throw err;
      });
    }
    return attempt(action === 'join' ? 3 : 1).then(function (res) { return res.json(); }).then(function (json) {
      if (!json || json.ok !== true) {
        throw new Error((json && json.error) || 'Unknown action.');
      }
      return json.result;
    });
  }

  function canSend(state) {
    if (!state || !session) return false;
    var meeting = state.meeting;
    if (state.readOnly || meeting.status !== 'open') return false;
    if (session.role === 'admin') return true;
    if (meeting.phase === 'advice') return true;
    return meeting.phase === 'report' &&
      session.username.toLowerCase() ===
        String(meeting.currentSpeaker).toLowerCase();
  }

  function composerHintText(state) {
    var meeting = state.meeting;
    if (state.readOnly) return 'This date is read-only.';
    if (meeting.status !== 'open') return 'Waiting for Admin to open the meeting.';
    if (meeting.phase === 'advice') return 'Advice round is open — anyone may message.';
    if (session.role === 'admin') return 'You are Admin — you may message.';
    if (meeting.phase === 'report' && meeting.currentSpeaker) {
      return canSend(state)
        ? 'It is your turn — please give your detailed report.'
        : 'Please wait for ' + meeting.currentSpeaker +
          "'s turn, and use the advice round.";
    }
    return 'Please wait for Admin to open your turn.';
  }

  function render(state) {
    currentState = state;
    var meeting = state.meeting;
    roomTitle.textContent = 'Meeting ' + state.date;
    dateArchive.value = state.date;
    dateInput.value = state.date;
    if (session) session.date = state.date;
    statusLine.textContent =
      (demoMode ? 'Demo mode (this browser only) · ' : '') +
      'Status: ' + meeting.status.replace(/_/g, ' ') +
      ' · Phase: ' + meeting.phase +
      (meeting.currentSpeaker ? ' · Turn: ' + meeting.currentSpeaker : '') +
      (state.readOnly ? ' · Read-only' : '');
    turnOrderView.textContent = meeting.turnOrder.length
      ? meeting.turnOrder.join(' → ') : '(not set)';

    presenceList.innerHTML = state.presence.map(function (p) {
      return '<li><span class="dot' + (p.online ? ' on' : '') + '"></span>' +
        escapeHtml(p.username) +
        (p.role === 'admin' ? ' (host)' : '') +
        (p.online ? '' : ' — offline') + '</li>';
    }).join('');

    var nearBottom = messagesBox.scrollHeight - messagesBox.scrollTop -
      messagesBox.clientHeight < 80;
    messagesBox.innerHTML = state.messages.map(function (m) {
      if (m.type === 'system') {
        return '<div class="sys">' + escapeHtml(m.text) + '</div>';
      }
      var time = new Date(m.ts).toLocaleTimeString([], {
        hour: '2-digit', minute: '2-digit'
      });
      return '<div class="msg' + (m.role === 'admin' ? ' admin' : '') + '">' +
        '<div class="meta">' + escapeHtml(m.username) + ' · ' +
        escapeHtml(time) + '</div>' +
        '<span class="text">' + escapeHtml(m.text) + '</span></div>';
    }).join('');
    if (nearBottom) messagesBox.scrollTop = messagesBox.scrollHeight;

    // Speaker choices: union of turn order and present agents.
    var names = [];
    meeting.turnOrder.concat(state.presence
      .filter(function (p) { return p.role !== 'admin'; })
      .map(function (p) { return p.username; }))
      .forEach(function (name) {
        if (!names.some(function (n) {
          return n.toLowerCase() === name.toLowerCase();
        })) names.push(name);
      });
    var previous = speakerSelect.value;
    speakerSelect.innerHTML = names.map(function (name) {
      return '<option value="' + escapeHtml(name) + '">' +
        escapeHtml(name) + '</option>';
    }).join('');
    speakerSelect.value = meeting.currentSpeaker || previous || names[0] || '';

    var allowed = canSend(state);
    messageText.disabled = !allowed;
    sendBtn.disabled = !allowed;
    composerHint.textContent = composerHintText(state);

    var leaveBlocked = session && session.role !== 'admin' &&
      meeting.status === 'open';
    leaveBtn.disabled = !!leaveBlocked;
    leaveBtn.title = leaveBlocked ? 'Please stay until Admin closes' : '';
  }

  function refresh(action) {
    if (!session) return Promise.resolve();
    return callApi(action || 'heartbeat', {
      token: session.token, date: session.date
    }).then(function (state) {
      showError('');
      render(state);
    }).catch(function (err) {
      showError(err.message);
      if (/Session expired|Join first/.test(err.message)) stopPolling();
    });
  }
  function startPolling() {
    stopPolling();
    pollTimer = window.setInterval(function () { refresh('heartbeat'); }, 30000);
  }
  document.addEventListener('visibilitychange', function () {
    if (!document.hidden && session) refresh('heartbeat');
  });
  window.addEventListener('focus', function () {
    if (session) refresh('heartbeat');
  });
  function stopPolling() {
    if (pollTimer) window.clearInterval(pollTimer);
    pollTimer = null;
  }

  function enterRoom() {
    joinPanel.hidden = true;
    roomPanel.hidden = false;
    composer.hidden = false;
    adminPanel.hidden = !(session && session.role === 'admin');
    whoami.textContent = 'You are ' + session.username +
      (session.role === 'admin' ? ' (host)' : '');
    try {
      window.sessionStorage.setItem(SESSION_KEY, JSON.stringify(session));
    } catch (e) { /* session storage unavailable */ }
    refresh('state').then(startPolling);
  }

  usernameInput.addEventListener('input', function () {
    passcodeRow.hidden = cleanUsername(usernameInput.value) !== 'Admin';
  });

  joinBtn.addEventListener('click', function () {
    var username = cleanUsername(usernameInput.value);
    callApi('join', {
      date: dateInput.value,
      username: username,
      passcode: username === 'Admin' ? passcodeInput.value : undefined
    }).then(function (result) {
      session = {
        token: result.token, username: result.username,
        role: result.role, date: dateInput.value
      };
      showError('');
      enterRoom();
    }).catch(function (err) { showError(err.message); });
  });

  dateArchive.addEventListener('change', function () {
    if (!session || !dateArchive.value) return;
    session.date = dateArchive.value;
    try {
      window.sessionStorage.setItem(SESSION_KEY, JSON.stringify(session));
    } catch (e) { /* ignore */ }
    refresh('state');
  });

  document.querySelectorAll('[data-admin]').forEach(function (button) {
    button.addEventListener('click', function () {
      var op = button.getAttribute('data-admin');
      if (op === 'close' && !window.confirm(
        'Close this meeting? This date becomes read-only.')) return;
      var payload = { token: session.token, date: session.date, op: op };
      if (op === 'setOrder') {
        payload.turnOrder = orderText.value.split(/[\n,]+/);
      }
      if (op === 'startTurn') payload.speaker = speakerSelect.value;
      callApi('admin', payload).then(function (state) {
        showError('');
        render(state);
      }).catch(function (err) { showError(err.message); });
    });
  });

  orderFromPresence.addEventListener('click', function () {
    if (!currentState) return;
    orderText.value = currentState.presence
      .filter(function (p) { return p.role !== 'admin'; })
      .map(function (p) { return p.username; })
      .join('\n');
  });

  function sendMessage() {
    var text = messageText.value;
    callApi('send', {
      token: session.token, date: session.date, text: text
    }).then(function (state) {
      messageText.value = '';
      showError('');
      render(state);
    }).catch(function (err) { showError(err.message); });
  }
  sendBtn.addEventListener('click', sendMessage);
  messageText.addEventListener('keydown', function (event) {
    if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) {
      event.preventDefault();
      sendMessage();
    }
  });

  leaveBtn.addEventListener('click', function () {
    if (session && session.role !== 'admin' && currentState &&
        currentState.meeting.status === 'open') {
      window.alert('Please stay until Admin closes the meeting.');
      return;
    }
    try { window.sessionStorage.removeItem(SESSION_KEY); } catch (e) { /* ignore */ }
    window.location.reload();
  });

  window.addEventListener('beforeunload', function (event) {
    if (session && session.role !== 'admin' && currentState &&
        currentState.meeting.status === 'open') {
      event.preventDefault();
      event.returnValue = '';
    }
  });

  // Initial date = today in Europe/Paris; reopen room on saved session.
  dateInput.value = todayInParis();
  dateArchive.value = dateInput.value;
  try {
    var saved = window.sessionStorage.getItem(SESSION_KEY);
    if (saved) {
      session = JSON.parse(saved);
      if (session && session.token && session.date) enterRoom();
      else session = null;
    }
  } catch (e) { session = null; }
})();
