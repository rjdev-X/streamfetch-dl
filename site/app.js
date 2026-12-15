/* streamfetch-dl docs: small, dependency-free. Everything degrades to a readable static page without it. */
(function () {
  'use strict';

  var root = document.documentElement;
  var reduceMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  var live = document.getElementById('live');

  function announce(text) {
    if (!live) return;
    live.textContent = '';
    window.setTimeout(function () {
      live.textContent = text;
    }, 30);
  }

  /* ---------- theme ---------- */
  var themeButton = document.getElementById('theme');
  function currentTheme() {
    if (root.dataset.theme) return root.dataset.theme;
    return window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
  }
  if (themeButton) {
    themeButton.addEventListener('click', function () {
      var next = currentTheme() === 'dark' ? 'light' : 'dark';
      root.dataset.theme = next;
      try {
        localStorage.setItem('sf-theme', next);
      } catch {
        /* private mode: the choice just lasts for this visit */
      }
    });
  }

  /* ---------- syntax colours ---------- */
  function paint(pre) {
    var code = pre.querySelector('code') || pre;
    var lang = pre.getAttribute('data-lang');
    var text = code.textContent || '';
    var escaped = text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
    var pattern;
    if (lang === 'sh') {
      pattern =
        /(^|\s)(#[^\n]*)|('[^'\n]*'|"[^"\n]*")|(^|\s)(--?[A-Za-z][\w-]*)|\b(streamfetch-dl|npx|npm|pnpm|yarn|bun)\b/g;
      escaped = escaped.replace(pattern, function (m, a, comment, str, b, flag, cmd) {
        if (comment) return a + '<span class="tok-c">' + comment + '</span>';
        if (str) return '<span class="tok-s">' + str + '</span>';
        if (flag) return b + '<span class="tok-f">' + flag + '</span>';
        if (cmd) return '<span class="tok-x">' + cmd + '</span>';
        return m;
      });
    } else {
      pattern =
        /(\/\/[^\n]*)|('(?:[^'\\\n]|\\.)*'|"(?:[^"\\\n]|\\.)*"|`(?:[^`\\]|\\.)*`)|\b(import|from|export|const|let|await|async|new|return|if|else|try|catch|finally|default|type|throw|of|for)\b|\b(\d+(?:\.\d+)?)\b/g;
      escaped = escaped.replace(pattern, function (m, comment, str, keyword, number) {
        if (comment) return '<span class="tok-c">' + comment + '</span>';
        if (str) return '<span class="tok-s">' + str + '</span>';
        if (keyword) return '<span class="tok-k">' + keyword + '</span>';
        if (number) return '<span class="tok-n">' + number + '</span>';
        return m;
      });
    }
    code.innerHTML = escaped;
  }
  document.querySelectorAll('pre[data-lang]').forEach(paint);

  /* ---------- copy buttons ---------- */
  function copyText(text) {
    if (navigator.clipboard && window.isSecureContext) return navigator.clipboard.writeText(text);
    return new Promise(function (resolve, reject) {
      var area = document.createElement('textarea');
      area.value = text;
      area.setAttribute('readonly', '');
      area.style.cssText = 'position:fixed;left:-9999px;top:0';
      document.body.appendChild(area);
      area.select();
      try {
        if (document.execCommand('copy')) resolve();
        else reject(new Error('copy refused'));
      } catch (e) {
        reject(e);
      } finally {
        area.remove();
      }
    });
  }
  document.addEventListener('click', function (event) {
    var button = event.target.closest && event.target.closest('.copy');
    if (!button) return;
    var text = button.getAttribute('data-copy-text');
    if (text === null) {
      var pre = button.parentElement && button.parentElement.querySelector('pre');
      text = pre ? pre.textContent || '' : '';
    }
    var original = button.getAttribute('data-label') || button.textContent;
    button.setAttribute('data-label', original);
    copyText(text).then(
      function () {
        button.setAttribute('data-state', 'done');
        button.textContent = 'Copied';
        announce('Copied to clipboard');
        window.setTimeout(function () {
          button.removeAttribute('data-state');
          button.textContent = original;
        }, 1600);
      },
      function () {
        button.textContent = 'Press Ctrl+C';
        window.setTimeout(function () {
          button.textContent = original;
        }, 2000);
      },
    );
  });

  /* ---------- tabs (arrow keys, Home, End) ---------- */
  document.querySelectorAll('[data-tabs]').forEach(function (group) {
    var tabs = Array.prototype.slice.call(group.querySelectorAll('[role="tab"]'));
    function select(tab, focus) {
      tabs.forEach(function (other) {
        var on = other === tab;
        other.setAttribute('aria-selected', on ? 'true' : 'false');
        other.tabIndex = on ? 0 : -1;
        var panel = document.getElementById(other.getAttribute('aria-controls'));
        if (panel) panel.hidden = !on;
      });
      if (focus) tab.focus();
    }
    tabs.forEach(function (tab, index) {
      tab.addEventListener('click', function () {
        select(tab, false);
      });
      tab.addEventListener('keydown', function (event) {
        var target = null;
        if (event.key === 'ArrowRight') target = tabs[(index + 1) % tabs.length];
        else if (event.key === 'ArrowLeft') target = tabs[(index - 1 + tabs.length) % tabs.length];
        else if (event.key === 'Home') target = tabs[0];
        else if (event.key === 'End') target = tabs[tabs.length - 1];
        if (target) {
          event.preventDefault();
          select(target, true);
        }
      });
    });
  });

  /* ---------- recipes slider ---------- */
  var track = document.getElementById('track');
  var dots = document.getElementById('dots');
  if (track && dots) {
    var slides = Array.prototype.slice.call(track.children);
    var dotButtons = slides.map(function (slide, i) {
      var dot = document.createElement('button');
      dot.type = 'button';
      dot.className = 'dot';
      dot.setAttribute('aria-label', 'Recipe ' + (i + 1) + ': ' + (slide.getAttribute('data-title') || ''));
      dot.addEventListener('click', function () {
        goTo(i);
      });
      dots.appendChild(dot);
      return dot;
    });
    var active = 0;
    var lockUntil = 0; // while a button-driven scroll is running, scroll events must not move the dots back
    function mark(i) {
      active = i;
      dotButtons.forEach(function (dot, n) {
        if (n === i) dot.setAttribute('aria-current', 'true');
        else dot.removeAttribute('aria-current');
      });
    }
    function goTo(i) {
      var index = Math.max(0, Math.min(slides.length - 1, i));
      lockUntil = Date.now() + 700;
      track.scrollTo({
        left: slides[index].offsetLeft - slides[0].offsetLeft,
        behavior: reduceMotion ? 'auto' : 'smooth',
      });
      mark(index);
      window.setTimeout(follow, 760);
    }
    function follow() {
      var best = 0;
      var bestDistance = Infinity;
      slides.forEach(function (slide, i) {
        var distance = Math.abs(slide.offsetLeft - slides[0].offsetLeft - track.scrollLeft);
        if (distance < bestDistance) {
          bestDistance = distance;
          best = i;
        }
      });
      if (track.scrollLeft + track.clientWidth >= track.scrollWidth - 2) best = slides.length - 1;
      mark(best);
    }
    var ticking = false;
    track.addEventListener(
      'scroll',
      function () {
        if (ticking || Date.now() < lockUntil) return;
        ticking = true;
        window.requestAnimationFrame(function () {
          ticking = false;
          var best = 0;
          var bestDistance = Infinity;
          slides.forEach(function (slide, i) {
            var distance = Math.abs(slide.offsetLeft - slides[0].offsetLeft - track.scrollLeft);
            if (distance < bestDistance) {
              bestDistance = distance;
              best = i;
            }
          });
          if (track.scrollLeft + track.clientWidth >= track.scrollWidth - 2) best = slides.length - 1;
          mark(best);
        });
      },
      { passive: true },
    );
    document.getElementById('prev').addEventListener('click', function () {
      goTo(active - 1);
    });
    document.getElementById('next').addEventListener('click', function () {
      goTo(active + 1);
    });
    track.addEventListener('keydown', function (event) {
      if (event.target !== track) return;
      if (event.key === 'ArrowRight') {
        event.preventDefault();
        goTo(active + 1);
      } else if (event.key === 'ArrowLeft') {
        event.preventDefault();
        goTo(active - 1);
      }
    });
    mark(0);
  }

  /* ---------- CLI filter ---------- */
  var search = document.getElementById('cli-search');
  var table = document.getElementById('cli-table');
  var empty = document.getElementById('cli-empty');
  if (search && table) {
    var rows = Array.prototype.slice.call(table.querySelectorAll('tbody tr'));
    var haystack = rows.map(function (row) {
      return (row.textContent || '').toLowerCase();
    });
    search.addEventListener('input', function () {
      var words = search.value.toLowerCase().split(/\s+/).filter(Boolean);
      var shown = 0;
      rows.forEach(function (row, i) {
        var match = words.every(function (word) {
          return haystack[i].indexOf(word) !== -1;
        });
        row.hidden = !match;
        if (match) shown++;
      });
      table.hidden = shown === 0;
      if (empty) empty.hidden = shown !== 0;
    });
    document.addEventListener('keydown', function (event) {
      var tag = (event.target && event.target.tagName) || '';
      if (event.key === '/' && !/INPUT|TEXTAREA|SELECT/.test(tag) && !event.metaKey && !event.ctrlKey) {
        event.preventDefault();
        search.scrollIntoView({ block: 'center', behavior: reduceMotion ? 'auto' : 'smooth' });
        search.focus({ preventScroll: true });
      }
    });
  }

  /* ---------- nav highlight, progress bar, scroll-to-top ---------- */
  var progress = document.getElementById('progress');
  var topButton = document.getElementById('top-btn');
  var ring = document.getElementById('top-ring');
  var RING = 144.5;
  var links = Array.prototype.slice.call(document.querySelectorAll('.nav__link'));
  var sections = links
    .map(function (link) {
      return document.querySelector(link.getAttribute('href'));
    })
    .filter(Boolean);

  function onScroll() {
    var max = document.documentElement.scrollHeight - window.innerHeight;
    var ratio = max > 0 ? Math.min(1, window.scrollY / max) : 0;
    if (progress) progress.style.transform = 'scaleX(' + ratio + ')';
    if (ring) ring.style.strokeDashoffset = String(RING * (1 - ratio));
    if (topButton) topButton.classList.toggle('is-shown', window.scrollY > 700);
    var current = null;
    sections.forEach(function (section) {
      if (section.getBoundingClientRect().top <= window.innerHeight * 0.35) current = section.id;
    });
    links.forEach(function (link) {
      if (link.getAttribute('href') === '#' + current) link.setAttribute('aria-current', 'true');
      else link.removeAttribute('aria-current');
    });
  }
  var scheduled = false;
  window.addEventListener(
    'scroll',
    function () {
      if (scheduled) return;
      scheduled = true;
      window.requestAnimationFrame(function () {
        scheduled = false;
        onScroll();
      });
    },
    { passive: true },
  );
  window.addEventListener('resize', onScroll);
  onScroll();
  if (topButton) {
    topButton.addEventListener('click', function () {
      window.scrollTo({ top: 0, behavior: reduceMotion ? 'auto' : 'smooth' });
    });
  }

  /* ---------- quality ladder fills in once, when it is first seen ---------- */
  var ladder = document.getElementById('ladder');
  if (ladder && 'IntersectionObserver' in window && !reduceMotion) {
    var seen = new IntersectionObserver(
      function (entries) {
        entries.forEach(function (entry) {
          if (!entry.isIntersecting) return;
          ladder.classList.add('is-live');
          seen.disconnect();
        });
      },
      { threshold: 0.35 },
    );
    seen.observe(ladder);
  } else if (ladder) {
    ladder.classList.remove('is-armed');
  }

  /* ---------- the sample terminal ---------- */
  var screen = document.getElementById('screen');
  var replay = document.getElementById('replay');
  if (screen) {
    // Each step is either printed instantly, typed, or drawn as a progress bar.
    var script = [
      { type: 'cmd', text: 'streamfetch-dl https://youtu.be/jNQXAC9IVRw -q 1080p' },
      { type: 'out', text: 'Me at the zoo  0:19  22 formats', cls: 't-dim', wait: 450 },
      { type: 'bar', label: 'video', ms: 1500 },
      { type: 'bar', label: 'audio', ms: 700 },
      { type: 'out', text: '✔ Saved ./Me at the zoo.mp4', cls: 't-ok', wait: 500 },
      { type: 'blank' },
      { type: 'cmd', text: 'streamfetch-dl https://youtu.be/jNQXAC9IVRw -f mp3 -b 320k' },
      { type: 'bar', label: 'audio', ms: 900 },
      { type: 'out', text: '✔ Saved ./Me at the zoo.mp3', cls: 't-ok', wait: 500 },
      { type: 'blank' },
      { type: 'cmd', text: 'streamfetch-dl images https://example.com/board --limit 5' },
      { type: 'out', text: '✔ 1.jpg  ✔ 2.jpg  ✔ 3.png  ✔ 4.jpg  ✔ 5.webp', cls: 't-ok', wait: 600 },
      { type: 'out', text: '✔ Saved 5 pictures in ./pictures', cls: 't-ok', wait: 300 },
    ];
    var run = 0;
    var timers = [];

    function later(fn, ms) {
      timers.push(window.setTimeout(fn, ms));
    }
    function clearTimers() {
      timers.forEach(window.clearTimeout);
      timers = [];
    }
    function line(html) {
      var el = document.createElement('div');
      el.innerHTML = html;
      screen.appendChild(el);
      return el;
    }
    function esc(text) {
      return text.replace(/&/g, '&amp;').replace(/</g, '&lt;');
    }
    function barText(done) {
      var width = 18;
      var filled = Math.round(done * width);
      return (
        '█'.repeat(filled) +
        '░'.repeat(width - filled) +
        ' ' +
        String(Math.round(done * 100)).padStart(3, ' ') +
        '%'
      );
    }

    function renderStatic() {
      screen.textContent = '';
      script.forEach(function (step) {
        if (step.type === 'cmd')
          line('<span class="t-prompt">$ </span><span class="t-cmd">' + esc(step.text) + '</span>');
        else if (step.type === 'out') line('<span class="' + step.cls + '">' + esc(step.text) + '</span>');
        else if (step.type === 'bar')
          line(
            '<span class="t-dim">' +
              step.label.padEnd(6) +
              '</span><span class="t-bar">' +
              barText(1) +
              '</span>',
          );
        else line('&nbsp;');
      });
    }

    function play() {
      clearTimers();
      run++;
      var mine = run;
      screen.textContent = '';
      var index = 0;
      function next() {
        if (mine !== run) return;
        if (index >= script.length) return;
        var step = script[index++];
        var cursor = '<span class="t-cursor"></span>';
        if (step.type === 'cmd') {
          var el = line('<span class="t-prompt">$ </span><span class="t-cmd"></span>' + cursor);
          var target = el.querySelector('.t-cmd');
          var typed = 0;
          (function type() {
            if (mine !== run) return;
            typed++;
            target.textContent = step.text.slice(0, typed);
            if (typed < step.text.length) later(type, 16 + Math.random() * 18);
            else {
              var c = el.querySelector('.t-cursor');
              if (c) c.remove();
              later(next, 260);
            }
          })();
        } else if (step.type === 'out') {
          later(function () {
            line('<span class="' + step.cls + '">' + esc(step.text) + '</span>');
            next();
          }, step.wait || 200);
        } else if (step.type === 'bar') {
          var row = line(
            '<span class="t-dim">' + step.label.padEnd(6) + '</span><span class="t-bar"></span>',
          );
          var barEl = row.querySelector('.t-bar');
          var started = performance.now();
          (function tick() {
            if (mine !== run) return;
            var done = Math.min(1, (performance.now() - started) / step.ms);
            barEl.textContent = barText(done * done * (3 - 2 * done));
            if (done < 1) timers.push(window.setTimeout(tick, 40));
            else later(next, 120);
          })();
        } else {
          line('&nbsp;');
          later(next, 150);
        }
      }
      next();
    }

    if (reduceMotion) {
      renderStatic();
      if (replay) replay.hidden = true;
    } else {
      // Start when the terminal is on screen, so visitors who scroll down first do not miss it.
      if ('IntersectionObserver' in window) {
        var watcher = new IntersectionObserver(
          function (entries) {
            if (entries[0] && entries[0].isIntersecting) {
              watcher.disconnect();
              play();
            }
          },
          { threshold: 0.3 },
        );
        watcher.observe(screen);
      } else {
        play();
      }
      if (replay) replay.addEventListener('click', play);
    }
  }
})();
