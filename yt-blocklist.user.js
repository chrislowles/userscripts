// ==UserScript==
// @name         YouTube Blocklist
// @namespace    https://chrislowles.com/
// @version      2026.12.20
// @description  Adds "Block video" / "Block channel" buttons to YouTube video cards, hides blocked items and redirects away from their pages.
// @author       Chris Lowles, Claude
// @match        http*://www.youtube.com/*
// @match        http*://m.youtube.com/*
// @grant        GM_getValue
// @grant        GM_setValue
// @grant        GM_addValueChangeListener
// @grant        GM_registerMenuCommand
// @grant        GM_addStyle
// @updateURL    https://raw.githubusercontent.com/chrislowles/userscripts/main/yt-blocklist.user.js
// @downloadURL  https://raw.githubusercontent.com/chrislowles/userscripts/main/yt-blocklist.user.js
// @run-at       document-idle
// ==/UserScript==

(function () {
    'use strict';

    // Two separate lists in storage:
    //   blockedVideos   -> 11-char video ids
    //   blockedChannels -> UC channel ids and/or lowercased @handles
    // Feed cards mostly expose handles rather than UC ids, so a channel is stored under
    // whichever keys could be found, and matched on any of them.
    const VK = 'blockedVideos';
    const CK = 'blockedChannels';

    const CARDS = [
        'ytd-rich-item-renderer',
        'ytd-video-renderer',
        'ytd-grid-video-renderer',
        'ytd-compact-video-renderer',
        'ytd-reel-item-renderer',
        'yt-lockup-view-model',
        'ytm-shorts-lockup-view-model',
        'ytm-video-with-context-renderer',
    ].join(',');

    // The buttons are anchored to the card's thumbnail (falls back to the whole card).
    const THUMB = 'yt-thumbnail-view-model, ytd-thumbnail, ytm-thumbnail';

    // Anything inside a card matching these means it isn't a plain video recommendation
    // (playlists, mixes, podcasts, ads, etc.). Tweak this list as YouTube changes.
    const EXCLUDE = [
        'yt-collection-thumbnail-view-model',
        'ytd-playlist-renderer',
        'ytd-radio-renderer',
        'ytd-compact-radio-renderer',
        'ytd-compact-playlist-renderer',
        'ytd-ad-slot-renderer',
        'ytd-display-ad-renderer',
        'ytd-in-feed-ad-layout-renderer',
        'ytd-promoted-sparkles-web-renderer',
    ].join(',');

    GM_addStyle(`
        [data-ytbl-hidden] { display: none !important; }
        [data-ytbl-host] { position: relative; }
        /* Bottom-left of the thumbnail; YouTube's own badges sit top-left/top-right/bottom-right. */
        .ytbl-actions { position: absolute; bottom: 8px; left: 6px; z-index: 2000; display: flex; gap: 4px; }
        .ytbl-actions button {
            all: unset; cursor: pointer; padding: 4px 8px; border-radius: 4px;
            font: 600 11px/1 Roboto, Arial, sans-serif; color: #FFF;
            background: rgba(18, 18, 18, 0.75); box-shadow: 0 1px 4px rgba(0, 0, 0, 0.5);
        }
        .ytbl-actions button:hover { background: #CC0000; }
        .ytbl-actions button[hidden] { display: none; }
    `);

    // ── Storage ─────────────────────────────────────────────────────────────

    const norm = s => {
        s = String(s).trim();
        try { s = decodeURIComponent(s); } catch (_) {}
        return s.startsWith('@') ? s.toLowerCase() : s;
    };

    const load = key => new Set((GM_getValue(key, []) || []).map(norm).filter(Boolean));
    let videos = load(VK);
    let channels = load(CK);

    const saveVideos = () => GM_setValue(VK, [...videos]);
    const saveChannels = () => GM_setValue(CK, [...channels]);

    // Keeps other open tabs in sync.
    GM_addValueChangeListener(VK, () => { videos = load(VK); scan(); });
    GM_addValueChangeListener(CK, () => { channels = load(CK); scan(); });

    // ── Extraction ──────────────────────────────────────────────────────────

    function videoIdFromHref(href) {
        try {
            const u = new URL(href, location.origin);
            if (u.pathname === '/watch') return u.searchParams.get('v');
            const m = u.pathname.match(/^\/shorts\/([\w-]{11})/);
            return m ? m[1] : null;
        } catch (_) { return null; }
    }

    function channelKeyFromHref(href) {
        try {
            const p = new URL(href, location.origin).pathname;
            let m = p.match(/^\/(@[^/]+)/);
            if (m) return norm(m[1]);
            m = p.match(/^\/channel\/(UC[\w-]{22})/);
            return m ? m[1] : null;
        } catch (_) { return null; }
    }

    // Read at click/scan time, never cached: YouTube recycles card elements with new content.
    function cardVideoId(card) {
        const a = card.querySelector('a[href*="/watch?v="], a[href^="/shorts/"]');
        return a ? videoIdFromHref(a.getAttribute('href')) : null;
    }

    // A "direct recommendation": one standalone video/short, not a mix, playlist,
    // podcast, ad, etc. Mixes and playlists carry a list= param or a /playlist link.
    function isPlainVideo(card) {
        if (card.querySelector(EXCLUDE)) return false;
        if (card.querySelector('a[href*="list="], a[href^="/playlist"], a[href*="/podcast"]')) return false;
        return !!cardVideoId(card);
    }

    function cardChannelKeys(card) {
        const keys = new Set();
        card.querySelectorAll('a[href^="/@"], a[href^="/channel/"]').forEach(a => {
            keys.add(channelKeyFromHref(a.getAttribute('href')));
        });
        keys.delete(null);
        return [...keys];
    }

    function currentVideoId() {
        return videoIdFromHref(location.href);
    }

    // Channel keys for the page being viewed (watch page or channel page).
    function currentChannelKeys() {
        const keys = new Set();

        keys.add(channelKeyFromHref(location.pathname));

        const canonical = document.querySelector('link[rel="canonical"]')?.href;
        if (canonical) keys.add(channelKeyFromHref(canonical));

        if (location.pathname === '/watch' || location.pathname.startsWith('/shorts/')) {
            try {
                const mp = document.getElementById('movie_player');
                const id = (mp?.wrappedJSObject ?? mp)?.getPlayerResponse?.()?.videoDetails?.channelId;
                if (id) keys.add(id);
            } catch (_) {}
            const a = document.querySelector('ytd-watch-metadata a[href^="/@"]');
            if (a) keys.add(channelKeyFromHref(a.getAttribute('href')));
        }
        keys.delete(null);
        return [...keys];
    }

    // ── Blocking actions ────────────────────────────────────────────────────

    function blockVideo(id) {
        if (!id) { alert('Could not find a video ID here.'); return; }
        videos.add(id);
        saveVideos();
        scan();
    }

    function blockChannel(keys) {
        if (!keys.length) { alert('Could not find a channel ID or handle here.'); return; }
        keys.forEach(k => channels.add(k));
        saveChannels();
        scan();
    }

    // ── Card buttons ────────────────────────────────────────────────────────

    function makeButton(label, onClick) {
        const b = document.createElement('button');
        b.type = 'button';
        b.textContent = label;
        b.addEventListener('click', e => {
            e.preventDefault();
            e.stopPropagation();
            onClick();
        });
        return b;
    }

    // Adds buttons to plain video cards, removes them if a recycled card stopped being one,
    // and hides the channel button while the card has no channel link to block.
    function removeActions(box) {
        if (!box) return;
        box.parentElement?.removeAttribute('data-ytbl-host');
        box.remove();
    }

    function syncActions(card) {
        let box = card.querySelector('.ytbl-actions');

        if (!isPlainVideo(card)) {
            removeActions(box);
            return;
        }

        const host = card.querySelector(THUMB) || card;
        if (box && box.parentElement !== host) {
            removeActions(box);
            box = null;
        }

        if (!box) {
            // Only force position: relative if the host isn't already positioned.
            if (getComputedStyle(host).position === 'static') host.setAttribute('data-ytbl-host', '');
            box = document.createElement('div');
            box.className = 'ytbl-actions';
            box.append(
                makeButton('Block video', () => blockVideo(cardVideoId(card))),
                makeButton('Block channel', () => blockChannel(cardChannelKeys(card)))
            );
            host.appendChild(box);
        }

        box.lastElementChild.hidden = cardChannelKeys(card).length === 0;
    }

    // ── Scan: hide + inject + guard ─────────────────────────────────────────

    function scan() {
        document.querySelectorAll(CARDS).forEach(card => {
            // Only act on the outermost card (e.g. rich-item, not the lockup inside it).
            if (card.parentElement?.closest(CARDS)) return;

            // Video-ID matching only applies to plain videos, so a mix or playlist isn't
            // hidden just because its first video is blocked. Channel matching applies to all.
            const plain = isPlainVideo(card);
            const vid = plain ? cardVideoId(card) : null;
            const hit =
                (vid && videos.has(vid)) ||
                cardChannelKeys(card).some(k => channels.has(k));

            if (hit) card.setAttribute('data-ytbl-hidden', '');
            else card.removeAttribute('data-ytbl-hidden');

            syncActions(card);
        });
        guardPage();
    }

    // Landing directly on a blocked video/channel bounces to the front page.
    function guardPage() {
        const onVideo = location.pathname === '/watch' || location.pathname.startsWith('/shorts/');
        const onChannel = /^\/(@|channel\/)/.test(location.pathname);
        if (!onVideo && !onChannel) return;

        const vid = onVideo ? currentVideoId() : null;
        if ((vid && videos.has(vid)) || currentChannelKeys().some(k => channels.has(k))) {
            location.replace('/');
        }
    }

    let timer;
    const schedule = () => { clearTimeout(timer); timer = setTimeout(scan, 250); };

    new MutationObserver(schedule).observe(document.body, { childList: true, subtree: true });
    document.addEventListener('yt-navigate-finish', schedule);
    scan();

    // ── Menu commands ───────────────────────────────────────────────────────

    GM_registerMenuCommand('Block this video', () => blockVideo(currentVideoId()));
    GM_registerMenuCommand('Block this channel', () => blockChannel(currentChannelKeys()));

    GM_registerMenuCommand('Edit blocked videos', () => {
        const input = prompt('Blocked video IDs (comma-separated):', [...videos].join(', '));
        if (input === null) return;
        videos = new Set(input.split(',').map(norm).filter(Boolean));
        saveVideos();
        scan();
    });

    GM_registerMenuCommand('Edit blocked channels', () => {
        const input = prompt('Blocked channels (comma-separated UC ids or @handles):', [...channels].join(', '));
        if (input === null) return;
        channels = new Set(input.split(',').map(norm).filter(Boolean));
        saveChannels();
        scan();
    });

})();