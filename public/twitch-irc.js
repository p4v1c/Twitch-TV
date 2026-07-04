/*
 * EmberTV — anonymous (read-only) Twitch chat over IRC-WebSocket.
 *
 * Twitch lets you read any channel's chat without authentication by logging in
 * with an anonymous "justinfan" nick and no password. We request the IRCv3
 * `tags` + `commands` capabilities so each PRIVMSG carries the sender's
 * display-name and colour.
 *
 * Docs: https://dev.twitch.tv/docs/chat/irc/
 *
 * The pure parsing helpers are exported for Node so they can be unit-tested
 * against real Twitch traffic; the EmberIRC class only runs in a browser.
 */
(function (root) {
  'use strict';

  var WSS = 'wss://irc-ws.chat.twitch.tv:443';

  // Stable, pleasant colour for users whose chat colour tag is empty.
  var FALLBACK_COLORS = [
    '#ff4f6e', '#1fb8a0', '#7d5bed', '#f0a000', '#3da9fc',
    '#e04fb8', '#46c24a', '#ff7a3d', '#36c0d8', '#c08bff'
  ];
  function hashColor(name) {
    var h = 0;
    for (var i = 0; i < name.length; i++) h = (h * 31 + name.charCodeAt(i)) | 0;
    return FALLBACK_COLORS[Math.abs(h) % FALLBACK_COLORS.length];
  }

  // Parse the IRCv3 tag prefix ("@a=1;b=2 ") into a plain object.
  function parseTags(tagStr) {
    var out = {};
    if (!tagStr) return out;
    if (tagStr[0] === '@') tagStr = tagStr.slice(1);
    var parts = tagStr.split(';');
    for (var i = 0; i < parts.length; i++) {
      var eq = parts[i].indexOf('=');
      if (eq === -1) { out[parts[i]] = ''; continue; }
      var key = parts[i].slice(0, eq);
      // Unescape per IRCv3: \s space, \: semicolon, \\ backslash, \r \n.
      var val = parts[i].slice(eq + 1)
        .replace(/\\s/g, ' ').replace(/\\:/g, ';')
        .replace(/\\r/g, '\r').replace(/\\n/g, '\n').replace(/\\\\/g, '\\');
      out[key] = val;
    }
    return out;
  }

  // Parse a single raw IRC line. Returns one of:
  //   {kind:'ping', payload}
  //   {kind:'privmsg', channel, user, displayName, color, text}
  //   {kind:'notice'|'usernotice'|'other', ...}
  //   null when the line is blank.
  function parseLine(line) {
    line = line.replace(/[\r\n]+$/, '');
    if (!line) return null;

    var tags = {};
    if (line[0] === '@') {
      var sp = line.indexOf(' ');
      tags = parseTags(line.slice(0, sp));
      line = line.slice(sp + 1);
    }

    if (line.indexOf('PING') === 0) {
      return { kind: 'ping', payload: line.slice(line.indexOf(':') + 1) || 'tmi.twitch.tv' };
    }

    // :<prefix> <COMMAND> <params...> [:<trailing>]
    var prefix = '';
    if (line[0] === ':') {
      var sp2 = line.indexOf(' ');
      prefix = line.slice(1, sp2);
      line = line.slice(sp2 + 1);
    }
    var trailing = null;
    var ci = line.indexOf(' :');
    if (ci !== -1) { trailing = line.slice(ci + 2); line = line.slice(0, ci); }
    var args = line.split(' ').filter(Boolean);
    var command = args[0];

    if (command === 'PRIVMSG') {
      var nick = prefix.indexOf('!') !== -1 ? prefix.slice(0, prefix.indexOf('!')) : prefix;
      var display = tags['display-name'] || nick;
      var color = tags.color && /^#[0-9a-fA-F]{6}$/.test(tags.color) ? tags.color : hashColor(display || nick || 'anon');
      return {
        kind: 'privmsg',
        channel: (args[1] || '').replace(/^#/, ''),
        user: nick,
        displayName: display,
        color: color,
        text: trailing == null ? '' : trailing,
        id: tags.id || (nick + ':' + (tags['tmi-sent-ts'] || ''))
      };
    }
    if (command === 'CLEARCHAT' || command === 'CLEARMSG') {
      return { kind: 'clear', channel: (args[1] || '').replace(/^#/, ''), target: trailing || null };
    }
    return { kind: 'other', command: command, prefix: prefix, args: args, trailing: trailing, tags: tags };
  }

  // ---- Browser class -------------------------------------------------------
  function EmberIRC(opts) {
    opts = opts || {};
    this.onMessage = opts.onMessage || function () {};
    this.onStatus = opts.onStatus || function () {};
    this.ws = null;
    this.channel = null;
    this._closedByUs = false;
    this._reconnectT = null;
    this._attempts = 0;
  }

  EmberIRC.prototype._send = function (s) {
    try { if (this.ws && this.ws.readyState === 1) this.ws.send(s + '\r\n'); } catch (e) {}
  };

  // auth: {token, nick} signs in so you can SEND; omit for anonymous read-only.
  EmberIRC.prototype.connect = function (channelLogin, auth) {
    var login = String(channelLogin || '').toLowerCase().replace(/[^a-z0-9_]/g, '');
    if (!login) return;
    var sameAuth = (!!this.auth === !!auth) && (!auth || (this.auth && this.auth.token === auth.token));
    // Same channel + same auth already connected → no-op.
    if (this.channel === login && sameAuth && this.ws && this.ws.readyState <= 1) return;
    if (login !== this.channel) this._attempts = 0; // fresh channel → reset backoff (reconnect keeps it)
    this.auth = auth || null;
    this.disconnect();
    this._closedByUs = false;
    this.channel = login;
    if (typeof WebSocket === 'undefined') { this.onStatus('unsupported'); return; }

    var self = this;
    this.onStatus('connecting');
    var ws;
    try { ws = new WebSocket(WSS); } catch (e) { this.onStatus('error'); return; }
    this.ws = ws;

    ws.onopen = function () {
      self._attempts = 0;                      // reset backoff on a good connection
      self._send('CAP REQ :twitch.tv/tags twitch.tv/commands');
      if (self.auth && self.auth.token && self.auth.nick) {     // authenticated → can post
        self._send('PASS oauth:' + String(self.auth.token).replace(/^oauth:/, ''));
        self._send('NICK ' + String(self.auth.nick).toLowerCase().replace(/[^a-z0-9_]/g, ''));
      } else {                                                  // anonymous read-only
        self._send('NICK justinfan' + (10000 + Math.floor(Math.random() * 80000)));
      }
      self._send('JOIN #' + login);
      self.onStatus('connected');
    };
    ws.onmessage = function (ev) {
      var lines = String(ev.data).split('\n');
      for (var i = 0; i < lines.length; i++) {
        var msg = parseLine(lines[i]);
        if (!msg) continue;
        if (msg.kind === 'ping') { self._send('PONG :' + msg.payload); continue; }
        if (msg.kind === 'privmsg' && msg.channel === self.channel) {
          self.onMessage({ id: msg.id, u: msg.displayName, color: msg.color, t: msg.text });
        }
      }
    };
    ws.onerror = function () { self.onStatus('error'); };
    ws.onclose = function () {
      if (self._closedByUs) return;
      self._attempts++;
      if (self._attempts > 10) { self.onStatus('failed'); return; } // give up on a dead channel
      self.onStatus('reconnecting');
      // Auto-reconnect with linear backoff, capped at 20s.
      var delay = Math.min(2500 * self._attempts, 20000);
      self._reconnectT = setTimeout(function () {
        if (!self._closedByUs && self.channel === login) self.connect(login, self.auth);  // keep auth across reconnects
      }, delay);
    };
  };

  // Post a message to the joined channel (requires auth with chat:edit).
  EmberIRC.prototype.send = function (channelLogin, text) {
    var ch = String(channelLogin || this.channel || '').toLowerCase().replace(/[^a-z0-9_]/g, '');
    var msg = String(text || '').replace(/[\r\n]+/g, ' ').trim();
    if (!ch || !msg) return false;
    if (!this.auth || !this.auth.token) return false;          // anonymous can't post
    this._send('PRIVMSG #' + ch + ' :' + msg);
    return true;
  };

  EmberIRC.prototype.disconnect = function () {
    this._closedByUs = true;
    if (this._reconnectT) { clearTimeout(this._reconnectT); this._reconnectT = null; }
    if (this.ws) {
      try { this.ws.onclose = null; this.ws.close(); } catch (e) {}
      this.ws = null;
    }
    this.channel = null;
  };

  if (typeof window !== 'undefined') {
    window.EmberIRC = EmberIRC;
    window.EmberIRCParse = { parseLine: parseLine, parseTags: parseTags, hashColor: hashColor };
  }
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = { EmberIRC: EmberIRC, parseLine: parseLine, parseTags: parseTags, hashColor: hashColor, WSS: WSS };
  }
})(typeof globalThis !== 'undefined' ? globalThis : this);
