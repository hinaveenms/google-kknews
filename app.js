/* ============================================================
   KK News Daily — Interactive Portal Application Logic
   ============================================================ */

(function () {
  'use strict';

  const STORAGE_SAVED = 'kknews_saved_ids_v1';
  const STORAGE_LIKES = 'kknews_liked_ids_v1';
  const STORAGE_COMMENTS = 'kknews_comments_v1';
  const STORAGE_THEME = 'kknews_theme_v1';
  const PAGE_SIZE = 7;

  let articles = [...(window.KK_ARTICLES || [])];
  const categories = window.KK_CATEGORIES || ['All'];

  const state = {
    category: 'All',
    sort: 'latest',
    search: '',
    tag: '',
    savedOnly: false,
    visibleCount: PAGE_SIZE,
    activeArticleId: null,
    fontSizeStep: 1, // 0=S, 1=M, 2=L
    savedIds: loadJSON(STORAGE_SAVED, []),
    likedIds: loadJSON(STORAGE_LIKES, []),
    customComments: loadJSON(STORAGE_COMMENTS, {}),
    tickerIndex: 0,
    rssUpdatedAt: null
  };

  function formatRelativeTime(isoString, fallback) {
    if (!isoString) return fallback || 'Recently';
    const ts = Date.parse(isoString);
    if (Number.isNaN(ts)) return fallback || 'Recently';
    const diffSec = Math.max(0, Math.floor((Date.now() - ts) / 1000));
    if (diffSec < 60) return 'Just now';
    const diffMin = Math.floor(diffSec / 60);
    if (diffMin < 60) return `${diffMin} min${diffMin === 1 ? '' : 's'} ago`;
    const diffHr = Math.floor(diffMin / 60);
    if (diffHr < 24) return `${diffHr} hour${diffHr === 1 ? '' : 's'} ago`;
    const diffDay = Math.floor(diffHr / 24);
    if (diffDay < 7) return `${diffDay} day${diffDay === 1 ? '' : 's'} ago`;
    return new Date(ts).toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
  }

  const STORAGE_RSS_CACHE = 'kknews_rss_cache_v1';

  function applyLivePayload(payload) {
    if (!payload || !Array.isArray(payload.articles) || !payload.articles.length) return false;
    state.rssUpdatedAt = payload.updatedAt || null;
    const liveItems = payload.articles.map((a) => ({
      ...a,
      timeAgo: formatRelativeTime(a.publishedAt, a.timeAgo)
    }));
    const seen = new Set(liveItems.map((a) => a.id));
    const curated = (window.KK_ARTICLES || []).filter((a) => !seen.has(a.id));
    articles = [...liveItems, ...curated];
    return true;
  }

  function hydrateCachedRssArticles() {
    const cached = loadJSON(STORAGE_RSS_CACHE, null);
    if (cached) applyLivePayload(cached);
  }

  async function loadLiveRssArticles() {
    try {
      const res = await fetch('data/articles.json', { cache: 'no-cache' });
      if (!res.ok) return;
      const payload = await res.json();
      if (!applyLivePayload(payload)) return;
      saveJSON(STORAGE_RSS_CACHE, payload);
      renderAll();
    } catch (_) {
      // Cached or static curated articles remain available offline
    }
  }

  // DOM References
  const el = {
    liveDate: document.getElementById('liveDate'),
    tickerLink: document.getElementById('tickerLink'),
    savedNavBtn: document.getElementById('savedNavBtn'),
    savedCountBadge: document.getElementById('savedCountBadge'),
    themeToggle: document.getElementById('themeToggle'),
    themeIcon: document.getElementById('themeIcon'),
    themeLabel: document.getElementById('themeLabel'),
    brandHome: document.getElementById('brandHome'),
    searchForm: document.getElementById('searchForm'),
    searchInput: document.getElementById('searchInput'),
    searchClear: document.getElementById('searchClear'),
    hotJumpBtn: document.getElementById('hotJumpBtn'),
    categoryList: document.getElementById('categoryList'),
    feedView: document.getElementById('feedView'),
    articleView: document.getElementById('articleView'),
    heroContainer: document.getElementById('heroContainer'),
    feedHeading: document.getElementById('feedHeading'),
    activeFilterChip: document.getElementById('activeFilterChip'),
    activeFilterText: document.getElementById('activeFilterText'),
    clearFilterBtn: document.getElementById('clearFilterBtn'),
    articleFeed: document.getElementById('articleFeed'),
    emptyState: document.getElementById('emptyState'),
    resetAllBtn: document.getElementById('resetAllBtn'),
    loadMoreWrap: document.getElementById('loadMoreWrap'),
    loadMoreBtn: document.getElementById('loadMoreBtn'),
    trendingPanel: document.getElementById('trendingPanel'),
    trendingList: document.getElementById('trendingList'),
    editorsGrid: document.getElementById('editorsGrid'),
    topicCloud: document.getElementById('topicCloud'),
    newsletterForm: document.getElementById('newsletterForm'),
    newsletterEmail: document.getElementById('newsletterEmail'),
    newsletterStatus: document.getElementById('newsletterStatus'),
    toast: document.getElementById('toast')
  };

  function loadJSON(key, fallback) {
    try {
      const raw = localStorage.getItem(key);
      return raw ? JSON.parse(raw) : fallback;
    } catch (_) {
      return fallback;
    }
  }

  function saveJSON(key, value) {
    try {
      localStorage.setItem(key, JSON.stringify(value));
    } catch (_) {}
  }

  function formatViews(num) {
    if (num >= 1000) {
      return (num / 1000).toFixed(1).replace(/\.0$/, '') + 'k';
    }
    return String(num);
  }

  function getArticleComments(article) {
    const extra = state.customComments[article.id] || [];
    return [...extra, ...(article.comments || [])];
  }

  function escapeHTML(str) {
    return String(str)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  function initials(name) {
    return name
      .split(/\s+/)
      .filter(Boolean)
      .slice(0, 2)
      .map((p) => p[0].toUpperCase())
      .join('');
  }

  function categoryFallbackImage(category) {
    const map = {
      Tech: 'assets/images/tech-ai.jpg',
      Finance: 'assets/images/finance-city.jpg',
      World: 'assets/images/finance-city.jpg',
      Science: 'assets/images/science-space.jpg',
      Health: 'assets/images/health-run.jpg',
      Travel: 'assets/images/travel-train.jpg',
      Food: 'assets/images/food-culinary.jpg',
      Culture: 'assets/images/culture-arch.jpg',
      Auto: 'assets/images/auto-ev.jpg'
    };
    return map[category] || 'assets/images/tech-ai.jpg';
  }

  function imgTag(src, alt, category, lazy = true) {
    const fallback = categoryFallbackImage(category);
    let hash = 0;
    const key = String(alt || '');
    for (let i = 0; i < key.length; i++) hash = (hash * 31 + key.charCodeAt(i)) >>> 0;
    const gradeCls = `ed-grade-${hash % 4}`;
    const priorityAttrs = lazy ? 'loading="lazy" decoding="async"' : 'fetchpriority="high" decoding="sync"';
    return `<img src="${escapeHTML(src || fallback)}" alt="${escapeHTML(alt)}" width="640" height="400" class="${gradeCls}" referrerpolicy="no-referrer" ${priorityAttrs} onerror="this.onerror=null;this.src='${fallback}'" />`;
  }

  let toastTimer = null;
  function showToast(msg) {
    el.toast.textContent = msg;
    el.toast.classList.remove('hidden');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => {
      el.toast.classList.add('hidden');
    }, 2400);
  }

  // ---------- Theme ----------
  function initTheme() {
    const saved = localStorage.getItem(STORAGE_THEME);
    const prefersDark = window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches;
    applyTheme(saved || (prefersDark ? 'dark' : 'light'));
  }

  function applyTheme(theme) {
    document.documentElement.setAttribute('data-theme', theme);
    localStorage.setItem(STORAGE_THEME, theme);
    el.themeIcon.textContent = theme === 'dark' ? '☀' : '☾';
    el.themeLabel.textContent = theme === 'dark' ? 'Light' : 'Dark';
  }

  // ---------- Date & Breaking Ticker ----------
  function initDateAndTicker() {
    const now = new Date();
    el.liveDate.textContent = now.toLocaleDateString('en-US', {
      weekday: 'long',
      month: 'long',
      day: 'numeric',
      year: 'numeric'
    });

    const tickerItems = articles.slice(0, 6);
    function updateTicker() {
      if (!tickerItems.length) return;
      const item = tickerItems[state.tickerIndex % tickerItems.length];
      el.tickerLink.textContent = item.title;
      el.tickerLink.dataset.articleId = item.id;
      state.tickerIndex++;
    }
    updateTicker();
    setInterval(updateTicker, 5500);

    el.tickerLink.addEventListener('click', () => {
      const id = el.tickerLink.dataset.articleId;
      if (id) openArticle(id);
    });
  }

  // ---------- Category Navigation ----------
  function renderCategories() {
    el.categoryList.innerHTML = '';
    categories.forEach((cat) => {
      const li = document.createElement('li');
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'category-btn' + (!state.savedOnly && state.category === cat ? ' active' : '');
      btn.textContent = cat === 'All' ? 'Headlines' : cat;
      btn.addEventListener('click', () => {
        state.category = cat;
        state.savedOnly = false;
        state.tag = '';
        state.visibleCount = PAGE_SIZE;
        state.activeArticleId = null;
        window.location.hash = cat === 'All' ? 'home' : 'category/' + encodeURIComponent(cat);
        renderAll();
        window.scrollTo({ top: 0, behavior: 'smooth' });
      });
      li.appendChild(btn);
      el.categoryList.appendChild(li);
    });
  }

  // ---------- Filtering & Sorting ----------
  function getFilteredArticles() {
    let list = [...articles];

    if (state.savedOnly) {
      list = list.filter((a) => state.savedIds.includes(a.id));
    } else if (state.category !== 'All') {
      list = list.filter((a) => a.category === state.category);
    }

    if (state.tag) {
      const t = state.tag.toLowerCase();
      list = list.filter((a) => a.tags.some((tg) => tg.toLowerCase() === t));
    }

    if (state.search.trim()) {
      const q = state.search.trim().toLowerCase();
      list = list.filter(
        (a) =>
          a.title.toLowerCase().includes(q) ||
          a.excerpt.toLowerCase().includes(q) ||
          a.category.toLowerCase().includes(q) ||
          a.author.toLowerCase().includes(q) ||
          a.tags.some((tg) => tg.toLowerCase().includes(q))
      );
    }

    if (state.sort === 'views') {
      list.sort((a, b) => b.views - a.views);
    } else if (state.sort === 'comments') {
      list.sort((a, b) => getArticleComments(b).length - getArticleComments(a).length);
    } else {
      list.sort((a, b) => new Date(b.publishedAt) - new Date(a.publishedAt));
    }

    return list;
  }

  // ---------- Bookmark Toggle ----------
  function toggleBookmark(id, e) {
    if (e) e.stopPropagation();
    const idx = state.savedIds.indexOf(id);
    if (idx === -1) {
      state.savedIds.unshift(id);
      showToast('Saved to your reading list');
    } else {
      state.savedIds.splice(idx, 1);
      showToast('Removed from saved stories');
    }
    saveJSON(STORAGE_SAVED, state.savedIds);
    updateSavedBadge();
    renderAll();
  }

  function updateSavedBadge() {
    el.savedCountBadge.textContent = String(state.savedIds.length);
  }

  // ---------- Feed View Rendering ----------
  function renderFeedView() {
    el.feedView.classList.remove('hidden');
    el.articleView.classList.add('hidden');

    const filtered = getFilteredArticles();
    const showHero =
      !state.savedOnly &&
      state.category === 'All' &&
      !state.search.trim() &&
      !state.tag &&
      state.sort === 'latest' &&
      filtered.length > 0;

    // Hero Card
    el.heroContainer.innerHTML = '';
    let feedList = filtered;

    if (showHero) {
      const hero = filtered.find((a) => a.featured) || filtered[0];
      feedList = filtered.filter((a) => a.id !== hero.id);
      const isSaved = state.savedIds.includes(hero.id);

      const heroCard = document.createElement('article');
      heroCard.className = 'hero-card';
      heroCard.innerHTML = `
        <div class="hero-media">
          ${imgTag(hero.image, hero.title, hero.category, false)}
        </div>
        <div class="hero-body">
          <div class="kicker-row">
            <span class="cat-badge">${escapeHTML(hero.category)}</span>
            <span style="color: var(--text-muted);">LEAD STORY</span>
          </div>
          <h2 class="hero-title">${escapeHTML(hero.title)}</h2>
          <p class="hero-excerpt">${escapeHTML(hero.excerpt)}</p>
          <div class="meta-row">
            <div class="meta-left">
              <span>${escapeHTML(hero.author)}</span>
              <span class="meta-dot">&middot;</span>
              <span>${escapeHTML(hero.timeAgo)}</span>
              <span class="meta-dot">&middot;</span>
              <span>${formatViews(hero.views)} views</span>
            </div>
            <button type="button" class="bookmark-btn ${isSaved ? 'saved' : ''}" data-bookmark="${hero.id}">
              ${isSaved ? '★ Saved' : '☆ Save'}
            </button>
          </div>
        </div>
      `;
      heroCard.addEventListener('click', () => openArticle(hero.id));
      heroCard.querySelector('[data-bookmark]').addEventListener('click', (e) => toggleBookmark(hero.id, e));
      el.heroContainer.appendChild(heroCard);
    }

    // Heading & Active Filter Chip
    if (state.savedOnly) {
      el.feedHeading.textContent = 'Saved Reading List';
    } else if (state.category !== 'All') {
      el.feedHeading.textContent = state.category + ' News';
    } else {
      el.feedHeading.textContent = 'Latest Headlines';
    }

    if (state.tag) {
      el.activeFilterText.textContent = 'Topic: ' + state.tag;
      el.activeFilterChip.classList.remove('hidden');
    } else if (state.search.trim()) {
      el.activeFilterText.textContent = 'Search: "' + state.search.trim() + '"';
      el.activeFilterChip.classList.remove('hidden');
    } else {
      el.activeFilterChip.classList.add('hidden');
    }

    // Feed Items
    el.articleFeed.innerHTML = '';
    if (feedList.length === 0 && !showHero) {
      el.articleFeed.classList.add('hidden');
      el.emptyState.classList.remove('hidden');
      el.loadMoreWrap.classList.add('hidden');
      return;
    }

    el.articleFeed.classList.remove('hidden');
    el.emptyState.classList.add('hidden');

    const visibleItems = feedList.slice(0, state.visibleCount);
    visibleItems.forEach((article) => {
      const isSaved = state.savedIds.includes(article.id);
      const commentCount = getArticleComments(article).length;
      const card = document.createElement('article');
      const isGallery = article.layout === 'gallery' && Array.isArray(article.gallery) && article.gallery.length >= 3;
      card.className = 'feed-card ' + (isGallery ? 'gallery' : 'standard');

      if (isGallery) {
        card.innerHTML = `
          <div class="feed-body">
            <div class="kicker-row">
              <span class="cat-badge">${escapeHTML(article.category)}</span>
              <span style="color: var(--text-muted); font-weight: 500;">PHOTO FEATURE</span>
            </div>
            <h2 class="feed-title">${escapeHTML(article.title)}</h2>
            <div class="gallery-strip">
              ${article.gallery
                .slice(0, 3)
                .map(
                  (src) => `
                  <div class="strip-img">
                    <img src="${escapeHTML(src)}" alt="${escapeHTML(article.title)}" loading="lazy" />
                  </div>`
                )
                .join('')}
            </div>
            <div class="meta-row">
              <div class="meta-left">
                <span>${escapeHTML(article.source)}</span>
                <span class="meta-dot">&middot;</span>
                <span>${escapeHTML(article.timeAgo)}</span>
                <span class="meta-dot">&middot;</span>
                <span>${formatViews(article.views)} views</span>
                <span class="meta-dot">&middot;</span>
                <span>${commentCount} comments</span>
              </div>
              <button type="button" class="bookmark-btn ${isSaved ? 'saved' : ''}" data-bookmark="${article.id}">
                ${isSaved ? '★ Saved' : '☆ Save'}
              </button>
            </div>
          </div>
        `;
      } else {
        card.innerHTML = `
          <div class="feed-thumb">
            ${imgTag(article.image, article.title, article.category, true)}
          </div>
          <div class="feed-body">
            <div class="kicker-row">
              <span class="cat-badge">${escapeHTML(article.category)}</span>
              ${article.isLiveRss ? '<span class="rss-badge">LIVE US RSS</span>' : ''}
              <span style="color: var(--text-muted); font-weight: 500;">${escapeHTML(article.readTime)}</span>
            </div>
            <h2 class="feed-title">${escapeHTML(article.title)}</h2>
            <p class="feed-excerpt">${escapeHTML(article.excerpt)}</p>
            <div class="meta-row">
              <div class="meta-left">
                <span>${escapeHTML(article.author)}</span>
                <span class="meta-dot">&middot;</span>
                <span>${escapeHTML(article.timeAgo)}</span>
                <span class="meta-dot">&middot;</span>
                <span>${formatViews(article.views)} views</span>
                <span class="meta-dot">&middot;</span>
                <span>${commentCount} comments</span>
              </div>
              <button type="button" class="bookmark-btn ${isSaved ? 'saved' : ''}" data-bookmark="${article.id}">
                ${isSaved ? '★ Saved' : '☆ Save'}
              </button>
            </div>
          </div>
        `;
      }

      card.addEventListener('click', () => openArticle(article.id));
      card.querySelector('[data-bookmark]').addEventListener('click', (e) => toggleBookmark(article.id, e));
      el.articleFeed.appendChild(card);
    });

    if (feedList.length > state.visibleCount) {
      el.loadMoreWrap.classList.remove('hidden');
      el.loadMoreBtn.textContent = `Load More Stories (${feedList.length - state.visibleCount} remaining)`;
    } else {
      el.loadMoreWrap.classList.add('hidden');
    }
  }

  // ---------- Article Reader View ----------
  function openArticle(id) {
    state.activeArticleId = id;
    const hashTarget = 'article/' + encodeURIComponent(id);
    if (window.location.hash !== '#' + hashTarget) {
      window.location.hash = hashTarget;
    }
    renderArticleView();
    window.scrollTo({ top: 0, behavior: 'smooth' });
  }

  function applyArticleFontSize() {
    const sizes = ['0.96rem', '1.08rem', '1.22rem'];
    document.documentElement.style.setProperty('--article-font-size', sizes[state.fontSizeStep] || sizes[1]);
  }

  function renderArticleView() {
    const article = articles.find((a) => a.id === state.activeArticleId);
    if (!article) {
      state.activeArticleId = null;
      renderFeedView();
      return;
    }

    el.feedView.classList.add('hidden');
    el.articleView.classList.remove('hidden');
    applyArticleFontSize();

    const isSaved = state.savedIds.includes(article.id);
    const isLiked = state.likedIds.includes(article.id);
    const likeCount = article.likes + (isLiked ? 1 : 0);
    const comments = getArticleComments(article);
    const related = articles
      .filter((a) => a.id !== article.id)
      .sort((a, b) => (a.category === article.category ? -1 : 1) - (b.category === article.category ? -1 : 1))
      .slice(0, 3);

    el.articleView.innerHTML = `
      <div class="reader-nav">
        <button id="backToFeedBtn" class="back-btn" type="button">&larr; Back to ${escapeHTML(article.category)} &amp; Headlines</button>
        <div class="reader-tools" aria-label="Reading controls">
          <button type="button" class="tool-btn ${state.fontSizeStep === 0 ? 'active' : ''}" data-font="0">A-</button>
          <button type="button" class="tool-btn ${state.fontSizeStep === 1 ? 'active' : ''}" data-font="1">A</button>
          <button type="button" class="tool-btn ${state.fontSizeStep === 2 ? 'active' : ''}" data-font="2">A+</button>
          <button id="readerSaveBtn" type="button" class="tool-btn ${isSaved ? 'active' : ''}">${isSaved ? '★ Saved' : '☆ Save'}</button>
          <button id="readerShareBtn" type="button" class="tool-btn">Copy Link</button>
        </div>
      </div>

      <div class="kicker-row">
        <span class="cat-badge">${escapeHTML(article.category)}</span>
        ${article.isLiveRss ? '<span class="rss-badge">LIVE US RSS</span>' : ''}
        <span style="color: var(--text-muted);">${escapeHTML(article.source)}</span>
      </div>

      <h1 class="reader-title">${escapeHTML(article.title)}</h1>
      <p class="reader-deck">${escapeHTML(article.excerpt)}</p>

      <div class="reader-byline">
        <span class="author-avatar">${escapeHTML(initials(article.author))}</span>
        <span><strong>${escapeHTML(article.author)}</strong></span>
        <span class="meta-dot">&middot;</span>
        <span>${escapeHTML(article.timeAgo)}</span>
        <span class="meta-dot">&middot;</span>
        <span>${escapeHTML(article.readTime)}</span>
        <span class="meta-dot">&middot;</span>
        <span>${formatViews(article.views)} views</span>
      </div>

      <figure class="reader-figure">
        ${imgTag(article.image, article.title, article.category, false)}
        <figcaption>${escapeHTML(article.caption || '')}</figcaption>
      </figure>

      ${
        article.takeaways && article.takeaways.length
          ? `
        <div class="takeaways-box">
          <h2 class="takeaways-title">Key Takeaways</h2>
          <ul>
            ${article.takeaways.map((pt) => `<li>${escapeHTML(pt)}</li>`).join('')}
          </ul>
        </div>`
          : ''
      }

      <div class="reader-prose">
        ${article.body
          .map((para, idx) => {
            const pHtml = `<p>${escapeHTML(para)}</p>`;
            if (idx === 1 && article.quote) {
              return pHtml + `<blockquote class="reader-quote">&ldquo;${escapeHTML(article.quote)}&rdquo;</blockquote>`;
            }
            return pHtml;
          })
          .join('')}
      </div>

      <div class="reader-tags">
        ${article.tags
          .map((tg) => `<button type="button" class="topic-tag" data-reader-tag="${escapeHTML(tg)}"># ${escapeHTML(tg)}</button>`)
          .join('')}
      </div>

      <div class="reader-actions-bar">
        <button id="readerLikeBtn" type="button" class="tool-btn ${isLiked ? 'active' : ''}">
          ${isLiked ? '♥' : '♡'} Recommend (${likeCount.toLocaleString()})
        </button>
        <button id="readerBookmarkBarBtn" type="button" class="tool-btn ${isSaved ? 'active' : ''}">
          ${isSaved ? '★ In Reading List' : '☆ Save for Later'}
        </button>
        ${
          article.sourceUrl
            ? `<a href="${escapeHTML(article.sourceUrl)}" target="_blank" rel="noopener noreferrer" class="source-link-btn">Read Original Source &nearr;</a>`
            : ''
        }
      </div>

      <section class="comments-section">
        <h3>Reader Discussion (${comments.length})</h3>
        <form id="commentForm" class="comment-form">
          <input id="commentAuthor" type="text" placeholder="Your name" required maxlength="40" />
          <textarea id="commentBody" placeholder="Share a thoughtful perspective on this story..." required maxlength="500"></textarea>
          <div><button type="submit" class="btn-primary">Post Comment</button></div>
        </form>
        <div class="comment-list">
          ${
            comments.length
              ? comments
                  .map(
                    (c) => `
                  <div class="comment-item">
                    <div class="comment-meta">
                      <span class="comment-author">${escapeHTML(c.author)}</span>
                      <span>${escapeHTML(c.time)}</span>
                    </div>
                    <p class="comment-body">${escapeHTML(c.body)}</p>
                  </div>`
                  )
                  .join('')
              : '<p style="font-size:0.86rem;color:var(--text-muted);margin:0;">No comments yet. Start the discussion above.</p>'
          }
        </div>
      </section>

      <section class="related-section">
        <h3>More From KK News</h3>
        <div class="related-grid">
          ${related
            .map(
              (r) => `
              <div class="related-card" data-related-id="${r.id}">
                ${imgTag(r.image, r.title, r.category, true)}
                <div class="related-card-body">
                  <span class="cat-badge">${escapeHTML(r.category)}</span>
                  <h4 class="related-card-title">${escapeHTML(r.title)}</h4>
                </div>
              </div>`
            )
            .join('')}
        </div>
      </section>
    `;

    // Wire Reader Controls
    document.getElementById('backToFeedBtn').addEventListener('click', () => {
      state.activeArticleId = null;
      window.location.hash = state.category === 'All' ? 'home' : 'category/' + encodeURIComponent(state.category);
      renderFeedView();
    });

    el.articleView.querySelectorAll('[data-font]').forEach((btn) => {
      btn.addEventListener('click', () => {
        state.fontSizeStep = Number(btn.dataset.font);
        renderArticleView();
      });
    });

    document.getElementById('readerSaveBtn').addEventListener('click', (e) => toggleBookmark(article.id, e));
    document.getElementById('readerBookmarkBarBtn').addEventListener('click', (e) => toggleBookmark(article.id, e));

    document.getElementById('readerShareBtn').addEventListener('click', () => {
      const url = window.location.href;
      if (navigator.clipboard && navigator.clipboard.writeText) {
        navigator.clipboard.writeText(url).then(() => showToast('Article link copied'));
      } else {
        showToast('Share URL ready in address bar');
      }
    });

    document.getElementById('readerLikeBtn').addEventListener('click', () => {
      const idx = state.likedIds.indexOf(article.id);
      if (idx === -1) {
        state.likedIds.push(article.id);
        showToast('Recommended story');
      } else {
        state.likedIds.splice(idx, 1);
      }
      saveJSON(STORAGE_LIKES, state.likedIds);
      renderArticleView();
    });

    el.articleView.querySelectorAll('[data-reader-tag]').forEach((btn) => {
      btn.addEventListener('click', () => {
        state.tag = btn.dataset.readerTag;
        state.activeArticleId = null;
        state.savedOnly = false;
        state.category = 'All';
        window.location.hash = 'home';
        renderAll();
      });
    });

    document.getElementById('commentForm').addEventListener('submit', (e) => {
      e.preventDefault();
      const author = document.getElementById('commentAuthor').value.trim();
      const body = document.getElementById('commentBody').value.trim();
      if (!author || !body) return;
      if (!state.customComments[article.id]) state.customComments[article.id] = [];
      state.customComments[article.id].unshift({ author, body, time: 'Just now' });
      saveJSON(STORAGE_COMMENTS, state.customComments);
      showToast('Comment posted');
      renderArticleView();
    });

    el.articleView.querySelectorAll('[data-related-id]').forEach((card) => {
      card.addEventListener('click', () => openArticle(card.dataset.relatedId));
    });
  }

  // ---------- Sidebar Rendering ----------
  function renderSidebar() {
    // Top 10 Trending
    const top10 = [...articles].sort((a, b) => b.views - a.views).slice(0, 10);
    el.trendingList.innerHTML = '';
    top10.forEach((item, idx) => {
      const li = document.createElement('li');
      li.className = 'trending-item';
      const rankClass = idx === 0 ? 'top-1' : idx === 1 ? 'top-2' : idx === 2 ? 'top-3' : '';
      li.innerHTML = `
        <span class="rank-num ${rankClass}">${idx + 1}</span>
        <div>
          <p class="trending-title">${escapeHTML(item.title)}</p>
          <div class="trending-meta">${escapeHTML(item.category)} &middot; ${formatViews(item.views)} views</div>
        </div>
      `;
      li.addEventListener('click', () => openArticle(item.id));
      el.trendingList.appendChild(li);
    });

    // Editor's Picks (4 visual cards)
    const picks = [articles[2], articles[3], articles[5], articles[7]].filter(Boolean);
    el.editorsGrid.innerHTML = '';
    picks.forEach((item) => {
      const card = document.createElement('div');
      card.className = 'editor-card';
      card.innerHTML = `
        <div class="editor-thumb">
          <img src="${escapeHTML(item.image)}" alt="${escapeHTML(item.title)}" loading="lazy" />
        </div>
        <p class="editor-card-title">${escapeHTML(item.title)}</p>
      `;
      card.addEventListener('click', () => openArticle(item.id));
      el.editorsGrid.appendChild(card);
    });

    // Popular Topics Cloud
    const tagCounts = {};
    articles.forEach((a) => {
      a.tags.forEach((t) => {
        tagCounts[t] = (tagCounts[t] || 0) + 1;
      });
    });
    const topTags = Object.keys(tagCounts).slice(0, 12);
    el.topicCloud.innerHTML = '';
    topTags.forEach((tg) => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'topic-tag' + (state.tag === tg ? ' active' : '');
      btn.textContent = tg;
      btn.addEventListener('click', () => {
        state.tag = state.tag === tg ? '' : tg;
        state.activeArticleId = null;
        state.savedOnly = false;
        state.category = 'All';
        state.visibleCount = PAGE_SIZE;
        window.location.hash = 'home';
        renderAll();
        window.scrollTo({ top: 0, behavior: 'smooth' });
      });
      el.topicCloud.appendChild(btn);
    });
  }

  // ---------- Hash Routing ----------
  function syncFromHash() {
    const hash = window.location.hash.replace(/^#/, '');
    if (hash.startsWith('article/')) {
      const id = decodeURIComponent(hash.slice('article/'.length));
      if (articles.some((a) => a.id === id)) {
        state.activeArticleId = id;
        renderAll();
        return;
      }
    } else if (hash.startsWith('category/')) {
      const cat = decodeURIComponent(hash.slice('category/'.length));
      if (categories.includes(cat)) {
        state.activeArticleId = null;
        state.savedOnly = false;
        state.category = cat;
        renderAll();
        return;
      }
    } else if (hash === 'saved') {
      state.activeArticleId = null;
      state.savedOnly = true;
      renderAll();
      return;
    }

    state.activeArticleId = null;
    if (hash === 'home' || !hash) {
      state.savedOnly = false;
    }
    renderAll();
  }

  function renderAll() {
    renderCategories();
    renderSidebar();
    updateSavedBadge();
    if (state.activeArticleId) {
      renderArticleView();
    } else {
      renderFeedView();
    }
  }

  // ---------- Event Wiring ----------
  function wireEvents() {
    el.themeToggle.addEventListener('click', () => {
      const current = document.documentElement.getAttribute('data-theme');
      applyTheme(current === 'dark' ? 'light' : 'dark');
    });

    el.brandHome.addEventListener('click', (e) => {
      e.preventDefault();
      state.category = 'All';
      state.savedOnly = false;
      state.search = '';
      state.tag = '';
      state.activeArticleId = null;
      state.visibleCount = PAGE_SIZE;
      el.searchInput.value = '';
      el.searchClear.classList.add('hidden');
      window.location.hash = 'home';
      renderAll();
      window.scrollTo({ top: 0, behavior: 'smooth' });
    });

    el.savedNavBtn.addEventListener('click', () => {
      state.savedOnly = true;
      state.activeArticleId = null;
      state.tag = '';
      window.location.hash = 'saved';
      renderAll();
      window.scrollTo({ top: 0, behavior: 'smooth' });
    });

    el.hotJumpBtn.addEventListener('click', () => {
      el.trendingPanel.scrollIntoView({ behavior: 'smooth', block: 'start' });
    });

    el.searchForm.addEventListener('submit', (e) => {
      e.preventDefault();
      state.search = el.searchInput.value;
      state.activeArticleId = null;
      renderAll();
    });

    el.searchInput.addEventListener('input', () => {
      state.search = el.searchInput.value;
      el.searchClear.classList.toggle('hidden', !state.search);
      state.activeArticleId = null;
      renderFeedView();
    });

    el.searchClear.addEventListener('click', () => {
      el.searchInput.value = '';
      state.search = '';
      el.searchClear.classList.add('hidden');
      renderFeedView();
    });

    el.clearFilterBtn.addEventListener('click', () => {
      state.tag = '';
      state.search = '';
      el.searchInput.value = '';
      el.searchClear.classList.add('hidden');
      renderAll();
    });

    el.resetAllBtn.addEventListener('click', () => {
      state.category = 'All';
      state.savedOnly = false;
      state.tag = '';
      state.search = '';
      el.searchInput.value = '';
      el.searchClear.classList.add('hidden');
      renderAll();
    });

    document.querySelectorAll('.sort-tab').forEach((tab) => {
      tab.addEventListener('click', () => {
        document.querySelectorAll('.sort-tab').forEach((t) => {
          t.classList.remove('active');
          t.setAttribute('aria-selected', 'false');
        });
        tab.classList.add('active');
        tab.setAttribute('aria-selected', 'true');
        state.sort = tab.dataset.sort;
        renderFeedView();
      });
    });

    el.loadMoreBtn.addEventListener('click', () => {
      state.visibleCount += PAGE_SIZE;
      renderFeedView();
    });

    el.newsletterForm.addEventListener('submit', (e) => {
      e.preventDefault();
      const email = el.newsletterEmail.value.trim();
      if (!email) return;
      el.newsletterStatus.textContent = `Subscribed ${email} to the 7:00 AM briefing.`;
      el.newsletterStatus.classList.remove('hidden');
      el.newsletterEmail.value = '';
      showToast('Subscribed to Morning Briefing');
    });

    window.addEventListener('hashchange', syncFromHash);
  }

  // ---------- Boot ----------
  initTheme();
  hydrateCachedRssArticles();
  initDateAndTicker();
  wireEvents();
  syncFromHash();
  loadLiveRssArticles();

  if ('serviceWorker' in navigator) {
    window.addEventListener('load', () => {
      navigator.serviceWorker.register('sw.js').catch(() => {});
    });
  }
})();
