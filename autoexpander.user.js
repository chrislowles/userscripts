// ==UserScript==
// @name         Autoexpander
// @namespace    https://chrislowles.com/
// @version      2026.11.14
// @description  Automatically expands truncated content: reviews on Letterboxd and comments/descriptions on YouTube.
// @author       Chris Lowles, Claude, Gemini
// @license      AGPL-3.0-or-later
// @match        https://letterboxd.com/film/*/
// @match        https://letterboxd.com/film/*/reviews/by/activity/
// @match        http*://www.youtube.com/*
// @match        http*://m.youtube.com/*
// @grant        none
// @updateURL    https://raw.githubusercontent.com/chrislowles/userscripts/main/autoexpander.user.js
// @downloadURL  https://raw.githubusercontent.com/chrislowles/userscripts/main/autoexpander.user.js
// @run-at       document-idle
// ==/UserScript==

(function () {
  'use strict';

  // ── Letterboxd ──────────────────────────────────────────────────────────────
  // Clicks every "Read the full review" / "more" link, including ones that are loaded in later (pagination, lazy-loaded reviews).

  function letterboxd() {
    const clicked = new WeakSet();

    function expandAllReviews() {
      const links = Array.from(document.querySelectorAll('a')).filter(link => {
        const text = link.textContent.trim();
        return (text === 'Read the full review' || text === 'more') && !clicked.has(link);
      });

      if (links.length === 0) return;

      links.forEach(link => {
        clicked.add(link);
        link.click();
      });

      console.log(`[Autoexpander] Expanded ${links.length} new review(s).`);
    }

    new MutationObserver(expandAllReviews).observe(document.body, {
      childList: true,
      subtree: true,
    });

    // Fallback in case the observer misses something.
    setInterval(expandAllReviews, 1000);

    expandAllReviews();
  }

  // ── YouTube ─────────────────────────────────────────────────────────────────
  // Clicks truncated "Read more" / "Show more" buttons, re-checking when comments are added and when the page is scrolled.

  function youtube() {
    const SELECTORS = [
      'tp-yt-paper-button#more',
      'button#more',
      'ytd-expander tp-yt-paper-button',
      '#more-button button',
    ];

    function expandComments() {
      SELECTORS.forEach(selector => {
        document.querySelectorAll(selector).forEach(button => {
          const text = button.textContent.toLowerCase();
          if (
            (text.includes('read more') || text.includes('show more')) &&
            button.offsetParent !== null
          ) {
            button.click();
          }
        });
      });
    }

    const commentObserver = new MutationObserver(mutations => {
      const shouldExpand = mutations.some(mutation =>
        Array.from(mutation.addedNodes).some(node =>
          node.nodeType === 1 && (
            node.matches?.('ytd-comment-thread-renderer, ytd-comment-renderer') ||
            node.querySelector?.('ytd-comment-thread-renderer, ytd-comment-renderer')
          )
        )
      );
      if (shouldExpand) setTimeout(expandComments, 500);
    });

    function startCommentObserver() {
      const commentsSection = document.querySelector('ytd-comments#comments');
      if (commentsSection) {
        commentObserver.observe(commentsSection, { childList: true, subtree: true });
      } else {
        setTimeout(startCommentObserver, 1000);
      }
    }

    let scrollTimer;
    window.addEventListener('scroll', () => {
      clearTimeout(scrollTimer);
      scrollTimer = setTimeout(expandComments, 300);
    });

    setTimeout(expandComments, 2000);
    startCommentObserver();
  }

  // ── Dispatch ────────────────────────────────────────────────────────────────

  const host = location.hostname;

  if (host === 'letterboxd.com') {
    letterboxd();
  } else if (host === 'www.youtube.com' || host === 'm.youtube.com') {
    youtube();
  }

})();