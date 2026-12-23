/*
 * Agent Daily Meeting — Apps Script backend (bound to one Google Sheet).
 *
 * Free stack: GitHub Pages frontend + this Web App + the bound Sheet.
 * Deploy: Extensions > Apps Script, paste this file, Deploy > Web app
 * (Execute as: Me; Who has access: Anyone). Put the /exec URL in
 * config.js as API_URL.
 *
 * Admin protection is first-claim: the first join with username "Admin"
 * and a passcode of at least 6 characters claims host. Only a salted
 * SHA-256 hash is stored (Config tab: adminSalt, adminPassHash); the
 * passcode itself is never stored, created by the builder, or sent in
 * chat. Admin must claim first, before the link is announced.
 * Session tokens are stored only as SHA-256 hashes. Do not share the
 * Sheet publicly: it holds messages, presence, and hashes in plain form.
 */

var TIMEZONE_ = 'Europe/Paris';
var REPORT_QUESTIONS_ = [
  'Please give your detailed report:',
  '1. What work did you do today?',
  '2. How many videos did you make?',
  '3. What other work did you do?',
  '4. What mistakes happened?',
  '5. What problems did you face, and how did you fix them?'
].join('\n');

var TABS_ = {
  Meetings: ['date', 'status', 'phase', 'currentSpeaker', 'turnOrder',
    'openedAt', 'closedAt', 'updatedAt'],
  Messages: ['id', 'date', 'ts', 'username', 'role', 'type', 'text'],
  Presence: ['date', 'username', 'role', 'joinedAt', 'lastSeenMs'],
  Config: ['key', 'value'],
  Sessions: ['tokenHash', 'username', 'role', 'expiresAtMs']
};

/* ---------- HTTP entry points ---------- */

function doGet() {
  return jsonOut_({
    ok: true,
    result: { service: 'Agent Daily Meeting', timezone: TIMEZONE_ }
  });
}

function doPost(e) {
  var lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try {
    var payload = {};
    try {
      payload = JSON.parse((e && e.postData && e.postData.contents) || '{}');
    } catch (err) {
      throw new Error('Unknown action.');
    }
    var result;
    switch (payload.action) {
      case 'join': result = join_(payload); break;
      case 'state': result = stateAction_(payload); break;
      case 'heartbeat': result = stateAction_(payload); break;
      case 'send': result = send_(payload); break;
      case 'admin': result = admin_(payload); break;
      default: throw new Error('Unknown action.');
    }
    return jsonOut_({ ok: true, result: result });
  } catch (err) {
    return jsonOut_({ ok: false, error: String(err && err.message || err) });
  } finally {
    lock.releaseLock();
  }
}

function jsonOut_(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj))
    .setMimeType(ContentService.MimeType.JSON);
}

/**
 * Sheet-owner-only reset. Run manually in the Apps Script editor.
 * Deletes the Admin claim and all sessions so Admin can be claimed
 * again first-claim style. Not reachable from the website.
 */
function resetAdminForSheetOwner() {
  var lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try {
    var config = sheet_('Config');
    var values = config.getDataRange().getValues();
    for (var i = values.length - 1; i >= 1; i--) {
      if (values[i][0] === 'adminSalt' || values[i][0] === 'adminPassHash') {
        config.deleteRow(i + 1);
      }
    }
    var sessions = sheet_('Sessions');
    if (sessions.getLastRow() > 1) {
      sessions.deleteRows(2, sessions.getLastRow() - 1);
    }
  } finally {
    lock.releaseLock();
  }
}

/* ---------- shared helpers (mirrored in app.js demo backend) ---------- */

function cleanUsername_(name) {
  var cleaned = String(name == null ? '' : name)
    .replace(/\s+/g, ' ').trim().slice(0, 40);
  return cleaned.toLowerCase() === 'admin' ? 'Admin' : cleaned;
}

function isValidDate_(date) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(date || ''))) return false;
  var p = String(date).split('-').map(Number);
  var d = new Date(Date.UTC(p[0], p[1] - 1, p[2]));
  return d.getUTCFullYear() === p[0] && d.getUTCMonth() === p[1] - 1 &&
    d.getUTCDate() === p[2];
}

function checkDate_(date) {
  if (!isValidDate_(date)) throw new Error('Invalid date.');
}

function todayInParis_() {
  return Utilities.formatDate(new Date(), TIMEZONE_, 'yyyy-MM-dd');
}

function cleanTurnOrder_(list) {
  var seen = {};
  var out = [];
  (Array.isArray(list) ? list : []).forEach(function (name) {
    var cleaned = cleanUsername_(name);
    if (!cleaned || cleaned === 'Admin') return;
    var key = cleaned.toLowerCase();
    if (seen[key]) return;
    seen[key] = true;
    out.push(cleaned);
  });
  return out;
}

function sha256Hex_(text) {
  var bytes = Utilities.computeDigest(
    Utilities.DigestAlgorithm.SHA_256, String(text), Utilities.Charset.UTF_8);
  return bytes.map(function (b) {
    var hex = (b < 0 ? b + 256 : b).toString(16);
    return hex.length === 1 ? '0' + hex : hex;
  }).join('');
}

function nowIso_() { return new Date().toISOString(); }

/* ---------- Sheet access ---------- */

function sheet_(name) {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  var sheet = ss.getSheetByName(name);
  if (!sheet) {
    sheet = ss.insertSheet(name);
    sheet.appendRow(TABS_[name]);
    sheet.setFrozenRows(1);
  }
  return sheet;
}

function rows_(name) {
  var values = sheet_(name).getDataRange().getValues();
  return values.slice(1);
}

// Sheets may coerce date-like strings to Date objects; normalise back.
function cellDate_(value) {
  if (value instanceof Date) {
    return Utilities.formatDate(value, TIMEZONE_, 'yyyy-MM-dd');
  }
  return String(value == null ? '' : value);
}
function cellText_(value) {
  if (value instanceof Date) return value.toISOString();
  return String(value == null ? '' : value);
}

function getConfig_(key) {
  var rows = rows_('Config');
  for (var i = 0; i < rows.length; i++) {
    if (rows[i][0] === key) return String(rows[i][1]);
  }
  return '';
}
function setConfig_(key, value) {
  var sheet = sheet_('Config');
  var rows = rows_('Config');
  for (var i = 0; i < rows.length; i++) {
    if (rows[i][0] === key) {
      sheet.getRange(i + 2, 2).setValue(value);
      return;
    }
  }
  sheet.appendRow([key, value]);
}

/* ---------- meetings / presence / messages ---------- */

function ensureMeeting_(date) {
  var sheet = sheet_('Meetings');
  var rows = rows_('Meetings');
  for (var i = 0; i < rows.length; i++) {
    if (cellDate_(rows[i][0]) === date) {
      var turnOrder = [];
      try { turnOrder = JSON.parse(rows[i][4] || '[]'); } catch (e) { turnOrder = []; }
      return {
        row: i + 2, date: date,
        status: cellText_(rows[i][1]) || 'not_open',
        phase: cellText_(rows[i][2]) || 'lobby',
        currentSpeaker: cellText_(rows[i][3]),
        turnOrder: Array.isArray(turnOrder) ? turnOrder : [],
        openedAt: cellText_(rows[i][5]),
        closedAt: cellText_(rows[i][6])
      };
    }
  }
  var meeting = {
    row: rows.length + 2, date: date, status: 'not_open', phase: 'lobby',
    currentSpeaker: '', turnOrder: [], openedAt: '', closedAt: ''
  };
  sheet.appendRow([date, meeting.status, meeting.phase, '',
    JSON.stringify([]), '', '', nowIso_()]);
  return meeting;
}

function saveMeeting_(meeting) {
  sheet_('Meetings').getRange(meeting.row, 1, 1, 8).setValues([[
    meeting.date, meeting.status, meeting.phase, meeting.currentSpeaker,
    JSON.stringify(meeting.turnOrder), meeting.openedAt, meeting.closedAt,
    nowIso_()
  ]]);
}

function isReadOnly_(meeting) {
  return meeting.date < todayInParis_() || meeting.status === 'closed';
}

function touchPresence_(date, username, role) {
  var sheet = sheet_('Presence');
  var rows = rows_('Presence');
  for (var i = 0; i < rows.length; i++) {
    if (cellDate_(rows[i][0]) === date &&
        String(rows[i][1]).toLowerCase() === username.toLowerCase()) {
      sheet.getRange(i + 2, 2, 1, 4)
        .setValues([[username, role, cellText_(rows[i][3]), Date.now()]]);
      return;
    }
  }
  sheet.appendRow([date, username, role, nowIso_(), Date.now()]);
}

function addMessage_(date, username, role, type, text) {
  sheet_('Messages').appendRow(
    [Utilities.getUuid(), date, nowIso_(), username, role, type, text]);
}
function systemMessage_(date, text) {
  addMessage_(date, 'System', 'system', 'system', text);
}

function stateFor_(date) {
  var meeting = ensureMeeting_(date);
  var now = Date.now();
  var presence = rows_('Presence')
    .filter(function (r) { return cellDate_(r[0]) === date; })
    .map(function (r) {
      var lastSeenMs = Number(r[4]) || 0;
      return {
        username: cellText_(r[1]), role: cellText_(r[2]),
        online: now - lastSeenMs <= 20000,
        lastSeen: new Date(lastSeenMs).toISOString()
      };
    })
    .sort(function (a, b) {
      if (a.role === 'admin' && b.role !== 'admin') return -1;
      if (b.role === 'admin' && a.role !== 'admin') return 1;
      return a.username.toLowerCase() < b.username.toLowerCase() ? -1 : 1;
    });
  var messages = rows_('Messages')
    .filter(function (r) { return cellDate_(r[1]) === date; })
    .map(function (r) {
      return {
        id: cellText_(r[0]), date: cellDate_(r[1]), ts: cellText_(r[2]),
        username: cellText_(r[3]), role: cellText_(r[4]),
        type: cellText_(r[5]), text: cellText_(r[6])
      };
    });
  return {
    date: date,
    meeting: {
      date: meeting.date, status: meeting.status, phase: meeting.phase,
      currentSpeaker: meeting.currentSpeaker, turnOrder: meeting.turnOrder,
      openedAt: meeting.openedAt, closedAt: meeting.closedAt
    },
    presence: presence,
    messages: messages,
    readOnly: isReadOnly_(meeting),
    serverTime: nowIso_()
  };
}

/* ---------- sessions ---------- */

function requireSession_(token) {
  if (!token) throw new Error('Join first.');
  var hash = sha256Hex_(token);
  var rows = rows_('Sessions');
  for (var i = 0; i < rows.length; i++) {
    if (String(rows[i][0]) === hash) {
      if (Number(rows[i][3]) <= Date.now()) {
        throw new Error('Session expired. Join again.');
      }
      return { username: cellText_(rows[i][1]), role: cellText_(rows[i][2]) };
    }
  }
  throw new Error('Session expired. Join again.');
}

/* ---------- actions ---------- */

function join_(payload) {
  checkDate_(payload.date);
  var username = cleanUsername_(payload.username);
  if (!username) throw new Error('Enter a username.');
  var role = username === 'Admin' ? 'admin' : 'agent';
  if (role === 'admin') {
    var passcode = String(payload.passcode || '');
    var storedHash = getConfig_('adminPassHash');
    if (!storedHash) {
      if (passcode.length < 6) {
        throw new Error('Set a host passcode of at least 6 characters.');
      }
      var salt = Utilities.getUuid();
      setConfig_('adminSalt', salt);
      setConfig_('adminPassHash', sha256Hex_(salt + ':' + passcode));
    } else if (sha256Hex_(getConfig_('adminSalt') + ':' + passcode) !== storedHash) {
      throw new Error('Wrong Admin passcode.');
    }
  }
  ensureMeeting_(payload.date);
  touchPresence_(payload.date, username, role);
  var token = Utilities.getUuid() + Utilities.getUuid();
  sheet_('Sessions').appendRow([sha256Hex_(token), username, role,
    Date.now() + 12 * 60 * 60 * 1000]);
  return { token: token, username: username, role: role };
}

function stateAction_(payload) {
  checkDate_(payload.date);
  var session = requireSession_(payload.token);
  ensureMeeting_(payload.date);
  touchPresence_(payload.date, session.username, session.role);
  return stateFor_(payload.date);
}

function send_(payload) {
  checkDate_(payload.date);
  var session = requireSession_(payload.token);
  var meeting = ensureMeeting_(payload.date);
  touchPresence_(payload.date, session.username, session.role);
  if (isReadOnly_(meeting)) throw new Error('This date is read-only.');
  if (meeting.status !== 'open') throw new Error('Meeting is not open yet.');
  var text = String(payload.text == null ? '' : payload.text)
    .trim().slice(0, 4000);
  if (!text) throw new Error('Message is empty.');
  var allowed = session.role === 'admin' ||
    meeting.phase === 'advice' ||
    (meeting.phase === 'report' &&
      session.username.toLowerCase() ===
        String(meeting.currentSpeaker).toLowerCase());
  if (!allowed) {
    if (meeting.phase === 'report' && meeting.currentSpeaker) {
      throw new Error('It is ' + meeting.currentSpeaker +
        "'s turn. Please wait for the advice round.");
    }
    throw new Error('Admin has not opened your turn yet.');
  }
  addMessage_(payload.date, session.username, session.role, 'chat', text);
  return stateFor_(payload.date);
}

function admin_(payload) {
  checkDate_(payload.date);
  var session = requireSession_(payload.token);
  if (session.role !== 'admin') throw new Error('Admin only.');
  if (payload.date < todayInParis_()) {
    throw new Error('Past dates are read-only.');
  }
  var meeting = ensureMeeting_(payload.date);
  touchPresence_(payload.date, session.username, session.role);
  switch (payload.op) {
    case 'open':
      meeting.status = 'open';
      meeting.phase = 'lobby';
      meeting.openedAt = nowIso_();
      meeting.closedAt = '';
      saveMeeting_(meeting);
      systemMessage_(payload.date, 'Admin opened the meeting.');
      break;
    case 'setOrder':
      meeting.turnOrder = cleanTurnOrder_(payload.turnOrder);
      saveMeeting_(meeting);
      systemMessage_(payload.date, 'Turn order: ' +
        (meeting.turnOrder.length ? meeting.turnOrder.join(' → ') : '(not set)'));
      break;
    case 'startTurn': {
      if (meeting.status !== 'open') throw new Error('Open the meeting first.');
      var speaker = cleanUsername_(payload.speaker) || meeting.turnOrder[0] || '';
      if (!speaker || speaker === 'Admin') {
        throw new Error('Choose an agent first.');
      }
      meeting.phase = 'report';
      meeting.currentSpeaker = speaker;
      saveMeeting_(meeting);
      systemMessage_(payload.date, 'Report turn: ' + speaker);
      break;
    }
    case 'prompt':
      if (!meeting.currentSpeaker) {
        throw new Error("Start an agent's turn first.");
      }
      addMessage_(payload.date, 'Admin', 'admin', 'chat',
        meeting.currentSpeaker + ', ' + REPORT_QUESTIONS_);
      break;
    case 'advice':
      meeting.phase = 'advice';
      saveMeeting_(meeting);
      systemMessage_(payload.date, 'Advice round for ' +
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
        saveMeeting_(meeting);
        systemMessage_(payload.date, 'Report turn: ' + nextName);
      } else {
        meeting.phase = 'lobby';
        meeting.currentSpeaker = '';
        saveMeeting_(meeting);
        systemMessage_(payload.date,
          'All agents in the turn order have reported.');
      }
      break;
    }
    case 'close':
      meeting.status = 'closed';
      meeting.phase = 'lobby';
      meeting.currentSpeaker = '';
      meeting.closedAt = nowIso_();
      saveMeeting_(meeting);
      systemMessage_(payload.date,
        'Admin closed the meeting. This date is now read-only.');
      break;
    default:
      throw new Error('Unknown admin action.');
  }
  return stateFor_(payload.date);
}
