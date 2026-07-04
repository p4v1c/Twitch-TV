/*
 * EmberTV — thin wrapper around the official Twitch Interactive Video Player.
 *
 *   <script src="https://player.twitch.tv/js/embed/v1.js"></script>
 *   new Twitch.Player(divId, { channel, parent, width, height, muted, autoplay })
 *
 * Docs: https://dev.twitch.tv/docs/embed/video-and-clips/
 *
 * The player iframe lives in a persistent mount element that sits *behind* the
 * React watch chrome, so re-renders of the UI never tear down playback. We size
 * and position the mount to match the on-screen video area (see app rect-sync).
 *
 * `parent` must be the hostname the page is served from (no scheme, no port).
 * `localhost` works over plain HTTP; any other host must be served over HTTPS,
 * otherwise Twitch refuses to frame the player.
 */
(function () {
  'use strict';

  function hostParents() {
    var h = location.hostname || 'localhost';
    var list = [h];
    // Belt-and-suspenders: also allow localhost aliases when developing.
    if (h !== 'localhost') list.push('localhost');
    return list;
  }

  function EmberPlayer(mountEl, opts) {
    opts = opts || {};
    this.mount = mountEl;
    this.player = null;
    this.channel = null;
    this.ready = false;
    this.onReady = opts.onReady || function () {};
    this.onPlay = opts.onPlay || function () {};
    this.onPause = opts.onPause || function () {};
    this.onOffline = opts.onOffline || function () {};
    this._innerId = 'ember-twitch-player';
  }

  EmberPlayer.available = function () {
    return typeof window !== 'undefined' && window.Twitch && window.Twitch.Player;
  };

  // Start (or switch to) a channel. Safe to call repeatedly.
  EmberPlayer.prototype.open = function (channelLogin, startMuted) {
    var login = String(channelLogin || '').toLowerCase().replace(/[^a-z0-9_]/g, '');
    if (!login) return;
    if (!EmberPlayer.available()) { return; }

    if (this.player && this.channel) {
      if (this.channel !== login) {
        this.channel = login;
        this.ready = false;
        try { this.player.setChannel(login); } catch (e) {}
        try { this.player.setMuted(!!startMuted); } catch (e) {}
      }
      return;
    }

    // First creation. The SDK injects an iframe into the inner div.
    this.mount.innerHTML = '<div id="' + this._innerId + '" style="width:100%;height:100%"></div>';
    this.channel = login;
    this.ready = false;
    var self = this;
    var P = window.Twitch.Player;
    try {
      this.player = new P(this._innerId, {
        channel: login,
        parent: hostParents(),
        width: '100%',
        height: '100%',
        muted: !!startMuted,
        autoplay: true
      });
    } catch (e) {
      console.error('[ember] Twitch.Player init failed', e);
      return;
    }
    this.player.addEventListener(P.READY, function () {
      self.ready = true;
      // Belt-and-suspenders: ensure the embed iframe is allowed to autoplay / go fullscreen / use EME.
      try { var ifr = self.mount.querySelector('iframe'); if (ifr) ifr.setAttribute('allow', 'autoplay; fullscreen; encrypted-media; picture-in-picture'); } catch (e) {}
      self._applyQuality();
      self.onReady();
    });
    this.player.addEventListener(P.PLAY, function () { self._applyQuality(); self.onPlay(); });
    this.player.addEventListener(P.PLAYING, function () { self._applyQuality(); self.onPlay(); }); // also re-applies quality after a channel switch
    this.player.addEventListener(P.PAUSE, function () { self.onPause(); });
    this.player.addEventListener(P.OFFLINE, function () { self.onOffline(); });
  };

  EmberPlayer.prototype.play = function () { try { this.player && this.player.play(); } catch (e) {} };
  EmberPlayer.prototype.pause = function () { try { this.player && this.player.pause(); } catch (e) {} };
  EmberPlayer.prototype.isPaused = function () { try { return this.player ? this.player.isPaused() : true; } catch (e) { return true; } };
  EmberPlayer.prototype.setMuted = function (b) { try { this.player && this.player.setMuted(!!b); } catch (e) {} };
  EmberPlayer.prototype.getMuted = function () { try { return this.player ? this.player.getMuted() : true; } catch (e) { return true; } };
  EmberPlayer.prototype.setVolume = function (v) { try { this.player && this.player.setVolume(v); } catch (e) {} };
  // level: 'auto' (default) or 'low' (pick a modest quality to ease weak devices/VMs).
  EmberPlayer.prototype.setQuality = function (level) {
    this._quality = level || 'auto';
    this._applyQuality();
  };
  EmberPlayer.prototype._applyQuality = function () {
    try {
      if (!this.player || !this._quality) return;
      if (this._quality === 'auto') { this.player.setQuality('auto'); return; }
      var qs = this.player.getQualities ? this.player.getQualities() : [];
      if (!qs || !qs.length) return; // qualities not known yet → re-applied on READY
      var pick = null, prefs = ['480p', '480p30', '360p', '360p30', '160p', '160p30'];
      for (var i = 0; i < prefs.length && !pick; i++) {
        var m = qs.find(function (q) { return q.group === prefs[i] || q.name === prefs[i]; });
        if (m) pick = m.group;
      }
      if (!pick) { var nonAuto = qs.filter(function (q) { return q.group !== 'auto'; }); if (nonAuto.length) pick = nonAuto[nonAuto.length - 1].group; }
      if (pick) this.player.setQuality(pick);
    } catch (e) {}
  };
  EmberPlayer.prototype.captions = function (on) {
    try {
      if (!this.player) return;
      if (on && this.player.enableCaptions) this.player.enableCaptions();
      else if (!on && this.player.disableCaptions) this.player.disableCaptions();
    } catch (e) {}
  };

  // Position the mount to cover a screen rectangle (CSS px). display:false hides it.
  EmberPlayer.prototype.setRect = function (r) {
    var m = this.mount;
    if (!r || r.display === false) { m.style.display = 'none'; return; }
    m.style.display = 'block';
    m.style.left = Math.round(r.left) + 'px';
    m.style.top = Math.round(r.top) + 'px';
    m.style.width = Math.round(r.width) + 'px';
    m.style.height = Math.round(r.height) + 'px';
  };

  EmberPlayer.prototype.hide = function () { this.mount.style.display = 'none'; };

  window.EmberPlayer = EmberPlayer;
})();
