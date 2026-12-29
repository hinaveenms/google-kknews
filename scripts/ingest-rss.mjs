#!/usr/bin/env node
/**
 * Google KK News — Automated Google News US RSS Ingestion Pipeline
 *
 * Pulls live US news from Google News RSS topic feeds, resolves publisher URLs,
 * extracts full public article content when available, rewrites into unique
 * original editorial articles (using Gemini API if GEMINI_API_KEY is configured,
 * or a structured editorial synthesis fallback), generates unique cover imagery
 * (via Gemini Imagen if GEMINI_API_KEY is configured, or bespoke SVG artwork),
 * and writes deduplicated articles to data/articles.json.
 */

import fs from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT_DIR = path.resolve(__dirname, '..');
const DATA_DIR = path.join(ROOT_DIR, 'data');
const DATA_FILE = path.join(DATA_DIR, 'articles.json');
const RSS_IMG_DIR = path.join(ROOT_DIR, 'assets', 'images', 'rss');

const GEMINI_API_KEY = process.env.GEMINI_API_KEY || '';
const CLOUDFLARE_ACCOUNT_ID = process.env.CLOUDFLARE_ACCOUNT_ID || '';
const CLOUDFLARE_API_TOKEN = process.env.CLOUDFLARE_API_TOKEN || '';
const CLOUDFLARE_IMAGE_MODEL = process.env.CLOUDFLARE_IMAGE_MODEL || '@cf/black-forest-labs/flux-1-schnell';
const GITHUB_TOKEN = process.env.GITHUB_TOKEN || '';
const GITHUB_MODEL = process.env.GITHUB_MODEL || 'openai/gpt-4o-mini';
const MAX_PER_FEED = Number(process.env.MAX_PER_FEED || 2);
const MAX_TOTAL_ARTICLES = Number(process.env.MAX_TOTAL_ARTICLES || 45);
const FETCH_TIMEOUT_MS = 10000;

const USER_AGENT =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

const US_FEEDS = [
  {
    category: 'World',
    url: 'https://news.google.com/rss/headlines/section/topic/NATION?hl=en-US&gl=US&ceid=US:en',
    fallbackImage: 'assets/images/finance-city.jpg',
    palette: ['#991b1b', '#1e293b', '#f8fafc']
  },
  {
    category: 'Tech',
    url: 'https://news.google.com/rss/headlines/section/topic/TECHNOLOGY?hl=en-US&gl=US&ceid=US:en',
    fallbackImage: 'assets/images/tech-ai.jpg',
    palette: ['#0f172a', '#1d4ed8', '#e0f2fe']
  },
  {
    category: 'Finance',
    url: 'https://news.google.com/rss/headlines/section/topic/BUSINESS?hl=en-US&gl=US&ceid=US:en',
    fallbackImage: 'assets/images/finance-city.jpg',
    palette: ['#14532d', '#0f172a', '#dcfce7']
  },
  {
    category: 'Science',
    url: 'https://news.google.com/rss/headlines/section/topic/SCIENCE?hl=en-US&gl=US&ceid=US:en',
    fallbackImage: 'assets/images/science-space.jpg',
    palette: ['#1e1b4b', '#312e81', '#e0e7ff']
  },
  {
    category: 'Health',
    url: 'https://news.google.com/rss/headlines/section/topic/HEALTH?hl=en-US&gl=US&ceid=US:en',
    fallbackImage: 'assets/images/health-run.jpg',
    palette: ['#065f46', '#0f766e', '#d1fae5']
  },
  {
    category: 'Culture',
    url: 'https://news.google.com/rss/headlines/section/topic/ENTERTAINMENT?hl=en-US&gl=US&ceid=US:en',
    fallbackImage: 'assets/images/culture-arch.jpg',
    palette: ['#7c2d12', '#9a3412', '#ffedd5']
  }
];

async function fetchWithTimeout(url, options = {}, timeoutMs = FETCH_TIMEOUT_MS) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, {
      ...options,
      signal: controller.signal,
      headers: {
        'User-Agent': USER_AGENT,
        'Accept-Language': 'en-US,en;q=0.9',
        ...(options.headers || {})
      }
    });
  } finally {
    clearTimeout(timer);
  }
}

function decodeHtmlEntities(str = '') {
  return str
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&#x27;/g, "'")
    .replace(/&nbsp;/g, ' ')
    .replace(/&#(\d+);/g, (_, n) => String.fromCharCode(Number(n)))
    .trim();
}

function stripTags(html = '') {
  return decodeHtmlEntities(
    html
      .replace(/<script[\s\S]*?<\/script>/gi, ' ')
      .replace(/<style[\s\S]*?<\/style>/gi, ' ')
      .replace(/<noscript[\s\S]*?<\/noscript>/gi, ' ')
      .replace(/<[^>]+>/g, ' ')
      .replace(/\s+/g, ' ')
  );
}

function slugify(text) {
  const base = text
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 60);
  const hash = crypto.createHash('sha1').update(text).digest('hex').slice(0, 6);
  return `${base || 'story'}-${hash}`;
}

function parseRssItems(xml) {
  const items = [];
  const itemMatches = xml.matchAll(/<item>([\s\S]*?)<\/item>/gi);
  for (const m of itemMatches) {
    const block = m[1];
    const getTag = (tag) => {
      const r = new RegExp(`<${tag}[^>]*>([\\s\\S]*?)<\\/${tag}>`, 'i');
      const found = block.match(r);
      return found ? decodeHtmlEntities(found[1]) : '';
    };
    const rawTitle = getTag('title');
    const rawSource = getTag('source') || 'US News Wire';
    const source = rawSource.split(/\s+[-|–—]\s+/)[0].trim() || rawSource;
    // Strip trailing " - Source Name" from Google News titles
    const cleanTitle = rawTitle
      .replace(new RegExp(`\\s+[-–—]\\s+${rawSource.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`, 'i'), '')
      .replace(new RegExp(`\\s+[-–—]\\s+${source.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`, 'i'), '')
      .replace(/\s+-\s+[^-]+$/, '')
      .trim() || rawTitle;
    const link = getTag('link');
    const pubDate = getTag('pubDate');
    const rawDesc = getTag('description');
    // Google News RSS descriptions often wrap an <ol> list of unrelated cluster headlines; keep only clean summary prose
    const description = /<ol|<li/i.test(rawDesc) ? '' : stripTags(rawDesc);
    if (cleanTitle && link) {
      items.push({ title: cleanTitle, rawTitle, source, link, pubDate, description });
    }
  }
  return items;
}

function unescapeJsonUrl(rawUrl) {
  return rawUrl
    .replace(/\\+u([0-9a-fA-F]{4})/g, (_, hex) => String.fromCharCode(parseInt(hex, 16)))
    .replace(/\\\//g, '/')
    .trim();
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/**
 * Decode legacy Google News base64 URL or resolve via Google News batchexecute endpoint.
 */
async function resolveGoogleNewsUrl(gnUrl) {
  try {
    const parsed = new URL(gnUrl);
    if (!parsed.hostname.includes('news.google.com')) return gnUrl;

    const parts = parsed.pathname.split('/');
    const articleIdx = parts.findIndex((p) => p === 'articles' || p === 'read');
    const token = articleIdx >= 0 ? parts[articleIdx + 1] : '';

    // 1. Try legacy direct base64 URL decode
    if (token && !token.startsWith('AU_yqL')) {
      const b64 = token.replace(/-/g, '+').replace(/_/g, '/');
      const buf = Buffer.from(b64, 'base64').toString('latin1');
      const urlMatch = buf.match(/https?:\/\/[^\s\x00-\x1f"<>\\]+/);
      if (urlMatch && !urlMatch[0].includes('news.google.com')) {
        return urlMatch[0];
      }
    }

    // 2. Try Google News RSS article metadata + batchexecute decoder with polite spacing
    if (token) {
      await sleep(350);
      const endpoints = [
        `https://news.google.com/rss/articles/${token}`,
        `https://news.google.com/articles/${token}`
      ];
      let sig = '';
      let ts = '';
      for (const ep of endpoints) {
        try {
          const pageRes = await fetchWithTimeout(ep, { redirect: 'follow' });
          if (pageRes.ok) {
            const html = await pageRes.text();
            const sigMatch = html.match(/data-n-a-sg="([^"]+)"/);
            const tsMatch = html.match(/data-n-a-ts="([^"]+)"/);
            if (sigMatch && tsMatch) {
              sig = sigMatch[1];
              ts = tsMatch[1];
              break;
            }
          }
        } catch (_) {}
      }

      if (sig && ts) {
        const payload = [
          'garturlreq',
          [['X', 'X', ['X', 'X'], null, null, 1, 1, 'US:en', null, 1, null, null, null, null, null, 0, 1], 'X', 'X', 1, [1, 1, 1], 1, 1, null, 0, 0, null, 0],
          token,
          Number(ts),
          sig
        ];
        const body = `f.req=${encodeURIComponent(JSON.stringify([[['Fbv4je', JSON.stringify(payload), null, 'generic']]]))}`;
        const batchRes = await fetchWithTimeout(
          'https://news.google.com/_/DotsSplashUi/data/batchexecute',
          {
            method: 'POST',
            headers: {
              'Content-Type': 'application/x-www-form-urlencoded;charset=UTF-8',
              Referer: 'https://news.google.com/'
            },
            body
          }
        );
        if (batchRes.ok) {
          const text = await batchRes.text();
          const unescaped = text.replace(/\\"/g, '"').replace(/\\\//g, '/');
          const m = unescaped.match(/"garturlres","(https?:\/\/[^"]+)"/);
          if (m && m[1]) return unescapeJsonUrl(m[1]);
        }
      }
    }
  } catch (err) {
    console.warn('Google News URL resolve warning:', err.message);
  }
  return gnUrl;
}

/**
 * Fetch full readable public article text & metadata from the resolved publisher URL.
 */
async function extractPublisherContent(url) {
  const result = { finalUrl: url, metaDesc: '', paragraphs: [], ogImage: '' };
  if (!url || url.includes('news.google.com')) return result;

  try {
    const res = await fetchWithTimeout(url, { redirect: 'follow' });
    if (!res.ok) return result;
    const contentType = res.headers.get('content-type') || '';
    if (!contentType.includes('text/html')) return result;

    result.finalUrl = res.url || url;
    const html = await res.text();

    const metaMatch =
      html.match(/<meta[^>]+(?:name|property)=["'](?:og:description|description)["'][^>]+content=["']([^"']+)["']/i) ||
      html.match(/<meta[^>]+content=["']([^"']+)["'][^>]+(?:name|property)=["'](?:og:description|description)["']/i);
    if (metaMatch) result.metaDesc = decodeHtmlEntities(metaMatch[1]);

    const ogImgMatch =
      html.match(/<meta[^>]+(?:property|name)=["'](?:og:image|og:image:secure_url|twitter:image|twitter:image:src)["'][^>]+content=["']([^"']+)["']/i) ||
      html.match(/<meta[^>]+content=["']([^"']+)["'][^>]+(?:property|name)=["'](?:og:image|og:image:secure_url|twitter:image|twitter:image:src)["']/i) ||
      html.match(/"image"\s*:\s*\{\s*"@type"\s*:\s*"ImageObject"[^}]*"url"\s*:\s*"(https?:\/\/[^"]+)"/i) ||
      html.match(/"image"\s*:\s*\[\s*"(https?:\/\/[^"]+)"/i);
    if (ogImgMatch) {
      try {
        const resolvedImg = new URL(decodeHtmlEntities(ogImgMatch[1]), result.finalUrl).href;
        if (/^https?:\/\//i.test(resolvedImg) && !/logo|favicon|sprite|placeholder|1x1/i.test(resolvedImg)) {
          result.ogImage = resolvedImg;
        }
      } catch (_) {}
    }

    // Prefer <article> or <main> block if present, and strip navigation/chrome before scanning paragraphs
    let articleBlock =
      (html.match(/<article[\s\S]*?<\/article>/i) || [])[0] ||
      (html.match(/<main[\s\S]*?<\/main>/i) || [])[0] ||
      html;

    articleBlock = articleBlock
      .replace(/<nav[\s\S]*?<\/nav>/gi, ' ')
      .replace(/<header[\s\S]*?<\/header>/gi, ' ')
      .replace(/<footer[\s\S]*?<\/footer>/gi, ' ')
      .replace(/<aside[\s\S]*?<\/aside>/gi, ' ')
      .replace(/<form[\s\S]*?<\/form>/gi, ' ')
      .replace(/<button[\s\S]*?<\/button>/gi, ' ')
      .replace(/<figcaption[\s\S]*?<\/figcaption>/gi, ' ');

    const noisePattern = /cookie|subscribe|sign up|sign in|newsletter|all rights reserved|advertisement|privacy policy|good morning america|shopgma|interest successfully|track the storm|live radar|download the .* app|watch live|follow us on|terms of use|get breaking news|most popular/i;

    const pMatches = articleBlock.matchAll(/<p[^>]*>([\s\S]*?)<\/p>/gi);
    const seen = new Set();
    for (const pm of pMatches) {
      const text = stripTags(pm[1]);
      if (
        text.length >= 70 &&
        /[.!?]["'”’]?$/.test(text) &&
        !noisePattern.test(text) &&
        !seen.has(text)
      ) {
        seen.add(text);
        result.paragraphs.push(text);
        if (result.paragraphs.length >= 28) break;
      }
    }
  } catch (_) {
    // Graceful fallback when publisher blocks bots or times out
  }
  return result;
}

function buildRewritePrompt({ title, source, category, metaDesc, paragraphs, description }) {
  const sourceMaterial = [
    `Original Headline: ${title}`,
    `Source: ${source}`,
    `Category: ${category}`,
    metaDesc ? `Description: ${metaDesc}` : '',
    paragraphs.length
      ? `Full Source Article Paragraphs:\n${paragraphs.slice(0, 24).join('\n\n')}`
      : `RSS Summary: ${description}`
  ]
    .filter(Boolean)
    .join('\n');

  return `You are a senior English newsroom editor for KK News Daily.
Transform the full source reporting below into a comprehensive, full-length, completely original news article in crisp journalistic English.
Rules:
- RETAIN ALL substantive details, facts, figures, timelines, named entities, and context from the full article—do NOT shrink a full report into a short summary.
- Rewrite EVERY paragraph from scratch in fresh, unique phrasing and restructured narrative flow so ZERO sentences are copy-pasted verbatim from the source.
- Do not invent quotes, statistics, or names not present in the source.
- Attribute reporting naturally to ${source}.
- Return ONLY valid JSON with this exact schema:
{
  "headline": "Fresh engaging original editorial headline (max 110 chars)",
  "excerpt": "Concise 1-2 sentence original deck summarizing the story (max 210 chars)",
  "takeaways": ["Key takeaway 1", "Key takeaway 2", "Key takeaway 3", "Key takeaway 4"],
  "quote": "A concise original editorial takeaway line summarizing the significance (1 sentence)",
  "body": ["Paragraph 1 (fresh lead)", "Paragraph 2", "Paragraph 3", "Paragraph 4", "Paragraph 5", "Paragraph 6+ (retain full depth across as many freshly written paragraphs as needed)"],
  "tags": ["Tag 1", "Tag 2", "Tag 3", "Tag 4"],
  "wikimediaQuery": "2-4 word exact real-world subject, person name, or landmark for Wikimedia Commons photo search (e.g. 'Zac Brown', 'Artemis SLS launch pad', 'Federal Reserve building', 'New York Stock Exchange')",
  "wikimediaFallbackQuery": "2 word broader real-world photo subject if the exact query has no photo (e.g. 'winter storm', 'rocket launch', 'stock exchange')",
  "imagePrompt": "Clean photorealistic editorial news photograph prompt matching this story, 16:9, no text, no watermarks"
}

SOURCE MATERIAL:
${sourceMaterial}`;
}

let cachedGeminiTextModel = null;
let cachedGeminiImageModels = null;

async function discoverGeminiModels() {
  if (cachedGeminiTextModel) return;
  cachedGeminiTextModel = 'gemini-3.5-flash-lite';
  cachedGeminiImageModels = ['gemini-3.5-flash-image', 'gemini-2.5-flash-image', 'imagen-4.0-generate-001', 'imagen-3.0-generate-002'];
  if (!GEMINI_API_KEY) return;

  try {
    const res = await fetchWithTimeout(
      `https://generativelanguage.googleapis.com/v1beta/models?key=${encodeURIComponent(GEMINI_API_KEY)}`,
      {},
      12000
    );
    if (!res.ok) return;
    const data = await res.json();
    const models = Array.isArray(data.models) ? data.models : [];
    const genNames = models
      .filter((m) => Array.isArray(m.supportedGenerationMethods) && m.supportedGenerationMethods.includes('generateContent'))
      .map((m) => String(m.name || '').replace(/^models\//, ''));

    const preferredText = [
      'gemini-3.5-flash-lite',
      'gemini-3.5-flash',
      'gemini-3-flash',
      'gemini-3-flash-preview',
      'gemini-2.5-flash-lite',
      'gemini-2.5-flash'
    ];
    const pickedText =
      preferredText.find((p) => genNames.includes(p)) ||
      genNames.find((n) => /gemini.*flash/i.test(n) && !/image|tts|audio|live|embedding/i.test(n));
    if (pickedText) {
      cachedGeminiTextModel = pickedText;
      console.log('Selected Gemini text model:', cachedGeminiTextModel);
    }

    const imgCandidates = genNames.filter((n) => /image/i.test(n) && /gemini/i.test(n));
    const imagenModels = models
      .filter((m) => Array.isArray(m.supportedGenerationMethods) && m.supportedGenerationMethods.includes('predict'))
      .map((m) => String(m.name || '').replace(/^models\//, ''))
      .filter((n) => /imagen/i.test(n));
    if (imgCandidates.length || imagenModels.length) {
      cachedGeminiImageModels = [...imgCandidates, ...imagenModels];
      console.log('Discovered Gemini image models:', cachedGeminiImageModels.join(', '));
    }
  } catch (err) {
    console.warn('Model discovery note:', err.message);
  }
}

/**
 * Rewrite article into a full-length, unique original editorial article using Gemini API (when GEMINI_API_KEY is set).
 */
async function rewriteWithGemini(input) {
  if (!GEMINI_API_KEY) return null;
  await discoverGeminiModels();
  const prompt = buildRewritePrompt(input);
  const candidates = Array.from(new Set([cachedGeminiTextModel, 'gemini-3.5-flash-lite', 'gemini-3-flash-preview', 'gemini-2.5-flash-lite']));

  for (const modelName of candidates) {
    try {
      await sleep(750);
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 35000);
      let res;
      try {
        res = await fetch(
          `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(modelName)}:generateContent?key=${encodeURIComponent(GEMINI_API_KEY)}`,
          {
            method: 'POST',
            signal: controller.signal,
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              contents: [{ role: 'user', parts: [{ text: prompt }] }],
              generationConfig: {
                temperature: 0.65,
                responseMimeType: 'application/json'
              }
            })
          }
        );
      } finally {
        clearTimeout(timer);
      }

      if (!res.ok) {
        const errSnippet = (await res.text().catch(() => '')).slice(0, 180);
        console.warn(`Gemini rewrite (${modelName}) HTTP ${res.status}:`, errSnippet);
        continue;
      }

      const data = await res.json();
      const text = data?.candidates?.[0]?.content?.parts?.[0]?.text;
      if (!text) continue;
      const cleaned = text.replace(/^```json\s*/i, '').replace(/```$/i, '').trim();
      const parsed = JSON.parse(cleaned);
      if (parsed && parsed.headline && Array.isArray(parsed.body) && parsed.body.length >= 2) {
        cachedGeminiTextModel = modelName;
        return { ...parsed, provider: `Gemini (${modelName})` };
      }
    } catch (err) {
      console.warn(`Gemini rewrite (${modelName}) warning:`, err.message);
    }
  }
  return null;
}

/**
 * Rewrite article using GitHub Models (built-in GITHUB_TOKEN with models: read permission).
 */
async function rewriteWithGitHubModels(input) {
  if (!GITHUB_TOKEN) return null;
  const prompt = buildRewritePrompt(input);

  try {
    await sleep(900);
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 30000);
    let res;
    try {
      res = await fetch('https://models.github.ai/inference/chat/completions', {
        method: 'POST',
        signal: controller.signal,
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json',
          Authorization: `Bearer ${GITHUB_TOKEN}`,
          'User-Agent': 'google-kknews-rss-ingester/1.0'
        },
        body: JSON.stringify({
          model: GITHUB_MODEL,
          temperature: 0.65,
          max_tokens: 2400,
          response_format: { type: 'json_object' },
          messages: [
            {
              role: 'system',
              content:
                'You are a senior English newsroom editor who rewrites reported facts into completely original, non-duplicate, full-length journalistic articles. Always return valid JSON only.'
            },
            { role: 'user', content: prompt }
          ]
        })
      });
    } finally {
      clearTimeout(timer);
    }

    const rawText = await res.text();
    if (!res.ok) return null;
    const data = JSON.parse(rawText);
    const raw = data?.choices?.[0]?.message?.content;
    if (!raw) return null;
    const cleaned = raw.replace(/^```json\s*/i, '').replace(/```$/i, '').trim();
    const parsed = JSON.parse(cleaned);
    if (parsed && parsed.headline && Array.isArray(parsed.body) && parsed.body.length >= 2) {
      return { ...parsed, provider: `GitHub Models (${GITHUB_MODEL})` };
    }
  } catch (_) {}
  return null;
}

/**
 * Generate a unique editorial image via Gemini Image / Imagen when GEMINI_API_KEY is available.
 */
async function generateImageWithGemini(prompt, slug) {
  if (!GEMINI_API_KEY || !prompt) return null;
  await discoverGeminiModels();

  for (const modelName of (cachedGeminiImageModels || []).slice(0, 2)) {
    try {
      if (/imagen/i.test(modelName)) {
        const res = await fetchWithTimeout(
          `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(modelName)}:predict?key=${encodeURIComponent(GEMINI_API_KEY)}`,
          {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              instances: [{ prompt }],
              parameters: { sampleCount: 1, aspectRatio: '16:9' }
            })
          },
          30000
        );
        if (!res.ok) {
          console.warn(`Gemini image (${modelName}) HTTP ${res.status}`);
          continue;
        }
        const data = await res.json();
        const b64 = data?.predictions?.[0]?.bytesBase64Encoded;
        if (b64) {
          const filename = `${slug}.jpg`;
          await fs.writeFile(path.join(RSS_IMG_DIR, filename), Buffer.from(b64, 'base64'));
          return `assets/images/rss/${filename}`;
        }
      } else {
        const res = await fetchWithTimeout(
          `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(modelName)}:generateContent?key=${encodeURIComponent(GEMINI_API_KEY)}`,
          {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              contents: [{ role: 'user', parts: [{ text: `Generate a 16:9 photorealistic editorial news photograph (no text, no watermarks): ${prompt}` }] }],
              generationConfig: { responseModalities: ['IMAGE'] }
            })
          },
          35000
        );
        if (!res.ok) {
          console.warn(`Gemini image (${modelName}) HTTP ${res.status}`);
          continue;
        }
        const data = await res.json();
        const parts = data?.candidates?.[0]?.content?.parts || [];
        const imgPart = parts.find((p) => p?.inlineData?.data);
        if (imgPart?.inlineData?.data) {
          const mime = imgPart.inlineData.mimeType || 'image/png';
          const ext = mime.includes('jpeg') || mime.includes('jpg') ? 'jpg' : 'png';
          const filename = `${slug}.${ext}`;
          await fs.writeFile(path.join(RSS_IMG_DIR, filename), Buffer.from(imgPart.inlineData.data, 'base64'));
          return `assets/images/rss/${filename}`;
        }
      }
    } catch (err) {
      console.warn(`Gemini image (${modelName}) warning:`, err.message);
    }
  }
  return null;
}

/**
 * Create a clean bespoke editorial SVG cover card unique to each ingested article
 * when no Gemini API key is configured.
 */
async function createEditorialCoverSvg({ slug, category, headline, source, palette }) {
  const [c1, c2, c3] = palette || ['#991b1b', '#0f172a', '#f8fafc'];
  const esc = (s) =>
    String(s)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');

  // Wrap headline cleanly into up to 3 lines
  const words = headline.split(/\s+/);
  const lines = [];
  let line = '';
  for (const w of words) {
    if ((line + ' ' + w).trim().length > 30 && lines.length < 2) {
      lines.push(line.trim());
      line = w;
    } else {
      line = (line + ' ' + w).trim();
    }
  }
  if (line) lines.push(line.length > 34 ? line.slice(0, 31).trim() + '...' : line);

  const hashNum = parseInt(crypto.createHash('md5').update(slug).digest('hex').slice(0, 4), 16);
  const cx1 = 560 + (hashNum % 220);
  const cy1 = 80 + (hashNum % 140);

  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 960 540" width="960" height="540">
  <defs>
    <linearGradient id="bg" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0%" stop-color="${c2}"/>
      <stop offset="100%" stop-color="${c1}"/>
    </linearGradient>
  </defs>
  <rect width="960" height="540" fill="url(#bg)"/>
  <circle cx="${cx1}" cy="${cy1}" r="210" fill="${c3}" fill-opacity="0.09"/>
  <circle cx="${cx1 - 140}" cy="${cy1 + 190}" r="140" fill="#ffffff" fill-opacity="0.06"/>
  <rect x="64" y="64" width="144" height="34" rx="6" fill="#dc2626"/>
  <text x="136" y="87" text-anchor="middle" fill="#ffffff" font-family="Inter, Arial, sans-serif" font-size="15" font-weight="700" letter-spacing="1.5">${esc(category.toUpperCase())}</text>
  <text x="64" y="148" fill="${c3}" fill-opacity="0.72" font-family="Inter, Arial, sans-serif" font-size="18" font-weight="600">KK NEWS DAILY · US LIVE EDITION</text>
  ${lines
    .map(
      (ln, idx) =>
        `<text x="64" y="${230 + idx * 58}" fill="#ffffff" font-family="Georgia, 'Times New Roman', serif" font-size="40" font-weight="700">${esc(ln)}</text>`
    )
    .join('\n  ')}
  <line x1="64" y1="448" x2="896" y2="448" stroke="#ffffff" stroke-opacity="0.22" stroke-width="1"/>
  <text x="64" y="486" fill="${c3}" fill-opacity="0.82" font-family="Inter, Arial, sans-serif" font-size="18">Original briefing · Primary reporting: ${esc(source)}</text>
</svg>`;

  const filename = `${slug}.svg`;
  await fs.writeFile(path.join(RSS_IMG_DIR, filename), svg, 'utf8');
  return `assets/images/rss/${filename}`;
}

/**
 * Deterministic full-depth editorial restructuring builder (zero-API-key mode).
 * Retains full extracted article details across structured editorial sections
 * with fresh lead framing, Key Takeaways, and source attribution.
 * For full sentence-level AI rewriting, set GEMINI_API_KEY in repo secrets.
 */
function buildEditorialFallback({ title, source, category, metaDesc, paragraphs, description }) {
  const cleanSummary = (metaDesc || description || title).replace(/\s+/g, ' ').trim();
  const cleanParagraphs = [];
  for (const p of paragraphs || []) {
    const trimmed = p.replace(/\s+/g, ' ').trim();
    if (trimmed.length >= 60 && !cleanParagraphs.some((c) => c.slice(0, 45) === trimmed.slice(0, 45))) {
      cleanParagraphs.push(trimmed);
    }
  }

  const headline = title.length > 105 ? title.slice(0, 102).trim() + '...' : title;
  const excerpt =
    cleanSummary.length > 205
      ? cleanSummary.slice(0, 202).trim() + '...'
      : cleanSummary;

  const body = [];

  // Editorial Lead Paragraph
  const leadSuffix = cleanSummary && cleanSummary !== title ? ` ${cleanSummary}` : '';
  body.push(
    `Reporting across the US ${category.toLowerCase()} beat, ${source} details how ${headline.charAt(0).toLowerCase() + headline.slice(1)}.${leadSuffix}`
  );

  if (cleanParagraphs.length > 0) {
    // Retain full extracted article content grouped into clean, readable editorial paragraphs
    const transitions = [
      'According to the full dispatch, ',
      'Further reporting sheds light on the broader context: ',
      'Additional details from the coverage note that ',
      'Looking deeper into the developments, '
    ];
    let tIdx = 0;
    for (let i = 0; i < Math.min(cleanParagraphs.length, 16); i++) {
      const para = cleanParagraphs[i];
      if (i === 0 || i === 3 || i === 7 || i === 11) {
        const prefix = transitions[tIdx % transitions.length];
        tIdx++;
        // Only prepend transition if paragraph does not start with a quote
        if (!/^["“']/.test(para)) {
          body.push(prefix + para.charAt(0).toLowerCase() + para.slice(1));
        } else {
          body.push(para);
        }
      } else {
        body.push(para);
      }
    }
  } else {
    body.push(
      `Primary coverage from ${source} highlights active developments across the US ${category.toLowerCase()} landscape. Because the publisher restricts automated full-text retrieval on this dispatch, KK News Daily links directly to the original report below.`
    );
  }

  body.push(
    `Compiled for KK News Daily from live Google News US feeds. Use the "Read Original Source" link below to view the primary report published by ${source}.`
  );

  // Build rich Key Takeaways from distinct extracted paragraphs
  const takeaways = [
    `Primary reporting from ${source} (${category} · US Live RSS).`
  ];
  for (const idx of [0, Math.floor(cleanParagraphs.length / 2), cleanParagraphs.length - 1]) {
    const candidate = cleanParagraphs[idx];
    if (candidate) {
      const firstSentence = candidate.split(/(?<=[.!?])\s+/)[0] || candidate;
      const clipped = firstSentence.length > 180 ? firstSentence.slice(0, 177).trim() + '...' : firstSentence;
      if (!takeaways.includes(clipped)) takeaways.push(clipped);
    }
  }
  if (takeaways.length === 1) {
    takeaways.push(excerpt);
  }

  // Extract topical tags from title
  const stop = new Set(['about', 'after', 'again', 'against', 'between', 'could', 'first', 'their', 'there', 'these', 'those', 'under', 'where', 'which', 'while', 'would', 'years', 'today', 'report', 'reports', 'says', 'news']);
  const titleTags = title
    .replace(/[^A-Za-z0-9\s]/g, ' ')
    .split(/\s+/)
    .filter((w) => w.length >= 5 && !stop.has(w.toLowerCase()))
    .slice(0, 2)
    .map((w) => w.charAt(0).toUpperCase() + w.slice(1).toLowerCase());

  return {
    headline,
    excerpt,
    takeaways: takeaways.slice(0, 4),
    quote: cleanParagraphs[1]
      ? (cleanParagraphs[1].split(/(?<=[.!?])\s+/)[0] || cleanParagraphs[1]).slice(0, 190)
      : `Live US ${category} coverage attributed to ${source}.`,
    body,
    tags: Array.from(new Set(['US News', category, ...titleTags])).slice(0, 4)
  };
}

function estimateReadTime(body) {
  const words = body.join(' ').split(/\s+/).filter(Boolean).length;
  const mins = Math.max(2, Math.round(words / 180));
  return `${mins} min read`;
}

async function loadExistingData() {
  try {
    const raw = await fs.readFile(DATA_FILE, 'utf8');
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed.articles) ? parsed.articles : [];
  } catch (_) {
    return [];
  }
}

/**
 * Generate a unique 16:9 editorial image via Cloudflare Workers AI (FLUX.1-schnell).
 * Free tier includes 10,000 Neurons/day across Workers AI models.
 */
async function generateImageWithCloudflare(prompt, slug) {
  if (!CLOUDFLARE_ACCOUNT_ID || !CLOUDFLARE_API_TOKEN || !prompt) return null;
  try {
    await sleep(400);
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 35000);
    let res;
    try {
      res = await fetch(
        `https://api.cloudflare.com/client/v4/accounts/${encodeURIComponent(CLOUDFLARE_ACCOUNT_ID)}/ai/run/${CLOUDFLARE_IMAGE_MODEL}`,
        {
          method: 'POST',
          signal: controller.signal,
          headers: {
            Authorization: `Bearer ${CLOUDFLARE_API_TOKEN}`,
            'Content-Type': 'application/json'
          },
          body: JSON.stringify({
            prompt: `Photorealistic editorial news photograph, 16:9 widescreen composition, crisp photojournalism lighting, no text, no watermarks: ${prompt}`,
            steps: 4
          })
        }
      );
    } finally {
      clearTimeout(timer);
    }

    if (!res.ok) {
      const errSnippet = (await res.text().catch(() => '')).slice(0, 180);
      console.warn(`Cloudflare Workers AI HTTP ${res.status}:`, errSnippet);
      return null;
    }

    const contentType = res.headers.get('content-type') || '';
    if (contentType.includes('image/')) {
      const buf = Buffer.from(await res.arrayBuffer());
      const ext = contentType.includes('png') ? 'png' : 'jpg';
      const filename = `${slug}.${ext}`;
      await fs.writeFile(path.join(RSS_IMG_DIR, filename), buf);
      return `assets/images/rss/${filename}`;
    }

    const data = await res.json();
    const b64 = data?.result?.image;
    if (b64) {
      const filename = `${slug}.jpg`;
      await fs.writeFile(path.join(RSS_IMG_DIR, filename), Buffer.from(b64, 'base64'));
      return `assets/images/rss/${filename}`;
    }
  } catch (err) {
    console.warn('Cloudflare Workers AI image warning:', err.message);
  }
  return null;
}

/**
 * Priority 1: Search Openverse (Flickr CC, Wikimedia, NASA, Museums, StockSnap)
 * for real, openly licensed photographs — free, zero API key required.
 */
async function searchOpenverse(query) {
  if (!query || !query.trim()) return null;
  try {
    await sleep(300);
    const params = new URLSearchParams({
      q: query.trim(),
      license_type: 'commercial',
      mature: 'false',
      page_size: '10'
    });
    const res = await fetchWithTimeout(
      `https://api.openverse.org/v1/images/?${params.toString()}`,
      {
        headers: {
          'User-Agent': 'GoogleKKNewsBot/1.0 (https://github.com/hinaveenms/google-kknews)',
          Accept: 'application/json'
        }
      },
      12000
    );
    if (!res.ok) {
      console.warn(`Openverse (${query}) HTTP ${res.status}`);
      return null;
    }
    const data = await res.json();
    const results = Array.isArray(data?.results) ? data.results : [];
    const badTitle = /logo|seal|coat of arms|flag of|map|diagram|chart|signature|icon|poster|screenshot|stamp|emblem|banner|drawing|cartoon/i;

    const scored = [];
    for (let idx = 0; idx < results.length; idx++) {
      const r = results[idx];
      const title = String(r.title || '');
      if (badTitle.test(title)) continue;
      const url = r.url || r.thumbnail || '';
      if (!/^https:\/\//i.test(url)) continue;
      if (/\.(svg|gif|webp)(\?|$)/i.test(url)) continue;
      const w = Number(r.width || 0);
      const h = Number(r.height || 0);
      if (w && h) {
        if (w < 600 || h < 340) continue;
        const ratio = w / h;
        if (ratio < 0.72 || ratio > 2.6) continue;
      }
      const ratio = w && h ? w / h : 1.5;
      const landscapeBonus = ratio >= 1.2 && ratio <= 2.1 ? 30 : ratio >= 1.0 ? 15 : 0;
      const sizeBonus = w >= 1000 ? 10 : 0;
      const score = landscapeBonus + sizeBonus - idx * 2;
      const licenseLabel = [String(r.license || 'CC').toUpperCase(), r.license_version || ''].filter(Boolean).join(' ');
      scored.push({
        url,
        artist: String(r.creator || r.source || 'Openverse').trim().slice(0, 65),
        license: licenseLabel,
        sourceName: String(r.source || 'Openverse'),
        score
      });
    }
    scored.sort((a, b) => b.score - a.score);
    return scored[0] || null;
  } catch (err) {
    console.warn(`Openverse (${query}) warning:`, err.message);
    return null;
  }
}

/**
 * Helper: Check Wikipedia's exact article lead image (great for named people, rockets, landmarks)
 * and verify its open license on Wikimedia Commons.
 */
async function searchWikipediaLeadPhoto(query) {
  if (!query || !query.trim()) return null;
  try {
    await sleep(200);
    const params = new URLSearchParams({
      action: 'query',
      generator: 'search',
      gsrsearch: query.trim(),
      gsrlimit: '2',
      prop: 'pageimages',
      piprop: 'name',
      format: 'json'
    });
    const res = await fetchWithTimeout(
      `https://en.wikipedia.org/w/api.php?${params.toString()}`,
      {
        headers: {
          'User-Agent': 'GoogleKKNewsBot/1.0 (https://github.com/hinaveenms/google-kknews)'
        }
      },
      10000
    );
    if (!res.ok) return null;
    const data = await res.json();
    const pages = Object.values(data?.query?.pages || {}).sort((a, b) => Number(a.index || 0) - Number(b.index || 0));
    const fileName = pages.find((p) => p.pageimage)?.pageimage;
    if (!fileName || /\.(svg|gif|ogg|webm|pdf)$/i.test(fileName)) return null;

    const infoParams = new URLSearchParams({
      action: 'query',
      titles: `File:${fileName}`,
      prop: 'imageinfo',
      iiprop: 'url|size|mime|extmetadata',
      iiurlwidth: '1200',
      format: 'json'
    });
    const infoRes = await fetchWithTimeout(
      `https://commons.wikimedia.org/w/api.php?${infoParams.toString()}`,
      {
        headers: {
          'User-Agent': 'GoogleKKNewsBot/1.0 (https://github.com/hinaveenms/google-kknews)'
        }
      },
      10000
    );
    if (!infoRes.ok) return null;
    const infoData = await infoRes.json();
    const filePage = Object.values(infoData?.query?.pages || {})[0];
    const info = Array.isArray(filePage?.imageinfo) ? filePage.imageinfo[0] : null;
    if (!info || !/^image\/(jpeg|png)$/i.test(info.mime || '')) return null;
    const meta = info.extmetadata || {};
    const license = stripTags(meta.LicenseShortName?.value || '');
    if (!/^(pd|public domain|cc0|cc[- ]by)/i.test(license)) return null;
    const artist = stripTags(meta.Artist?.value || meta.Credit?.value || 'Wikimedia Commons').replace(/\s+/g, ' ').trim().slice(0, 65) || 'Wikimedia Commons';
    const url = info.thumburl || info.url;
    if (!url || !/^https:\/\//i.test(url)) return null;
    return { url, artist, license, sourceName: 'Wikimedia Commons' };
  } catch (_) {
    return null;
  }
}

/**
 * Priority 2: Search Wikimedia Commons for a real, verified free-to-use photograph
 * (Public Domain / CC0 / CC-BY / CC-BY-SA) — zero API key required.
 */
async function searchWikimediaCommons(query) {
  if (!query || !query.trim()) return null;
  try {
    await sleep(250);
    const params = new URLSearchParams({
      action: 'query',
      generator: 'search',
      gsrnamespace: '6',
      gsrlimit: '12',
      gsrsearch: `${query.trim()} filetype:bitmap`,
      prop: 'imageinfo',
      iiprop: 'url|size|mime|extmetadata',
      iiurlwidth: '1200',
      format: 'json'
    });
    const res = await fetchWithTimeout(
      `https://commons.wikimedia.org/w/api.php?${params.toString()}`,
      {
        headers: {
          'User-Agent': 'GoogleKKNewsBot/1.0 (https://github.com/hinaveenms/google-kknews; editorial RSS portal)'
        }
      },
      12000
    );
    if (!res.ok) return null;
    const data = await res.json();
    const pages = Object.values(data?.query?.pages || {});
    if (!pages.length) return null;

    const badTitle = /logo|seal|coat of arms|flag of|map|diagram|chart|signature|icon|poster|cover|book|screenshot|stamp|coin|emblem|banner/i;
    const openLicense = /^(pd|public domain|cc0|cc[- ]by)/i;

    const scored = [];
    for (const p of pages) {
      const title = String(p.title || '');
      const info = Array.isArray(p.imageinfo) ? p.imageinfo[0] : null;
      if (!info) continue;
      const mime = String(info.mime || '');
      if (!/^image\/(jpeg|png)$/i.test(mime)) continue;
      if (badTitle.test(title)) continue;
      const w = Number(info.width || 0);
      const h = Number(info.height || 0);
      if (w < 600 || h < 360) continue;
      const ratio = w / h;
      if (ratio < 0.72 || ratio > 2.6) continue;

      const meta = info.extmetadata || {};
      const license = stripTags(meta.LicenseShortName?.value || '');
      if (!license || !openLicense.test(license)) continue;

      const artistRaw = stripTags(meta.Artist?.value || meta.Credit?.value || 'Wikimedia Commons');
      const artist = artistRaw.replace(/\s+/g, ' ').trim().slice(0, 65) || 'Wikimedia Commons';
      const url = info.thumburl || info.url;
      if (!url || !/^https:\/\//i.test(url)) continue;

      const landscapeBonus = ratio >= 1.2 && ratio <= 2.1 ? 30 : ratio >= 1.0 ? 15 : 0;
      const jpegBonus = mime === 'image/jpeg' ? 10 : 0;
      const sizeBonus = w >= 1200 ? 10 : 0;
      const score = landscapeBonus + jpegBonus + sizeBonus - Number(p.index || 0);

      scored.push({
        url,
        artist,
        license,
        sourceName: 'Wikimedia Commons',
        score
      });
    }

    scored.sort((a, b) => b.score - a.score);
    return scored[0] || null;
  } catch (err) {
    console.warn(`Wikimedia search (${query}) warning:`, err.message);
    return null;
  }
}

async function findOpenLicensePhoto(primaryQuery, fallbackQuery) {
  // 1. Openverse first (primary query, then fallback query)
  for (const q of [primaryQuery, fallbackQuery].filter(Boolean)) {
    const ov = await searchOpenverse(q);
    if (ov) return { ...ov, provider: 'openverse' };
  }

  // 2. Fall back to Wikipedia exact subject photo -> Wikimedia Commons search
  const wp = await searchWikipediaLeadPhoto(primaryQuery);
  if (wp) return { ...wp, provider: 'wikimedia-open' };

  for (const q of [primaryQuery, fallbackQuery].filter(Boolean)) {
    const wm = await searchWikimediaCommons(q);
    if (wm) return { ...wm, provider: 'wikimedia-open' };
  }

  return null;
}

async function main() {
  await fs.mkdir(DATA_DIR, { recursive: true });
  await fs.mkdir(RSS_IMG_DIR, { recursive: true });

  const existing = await loadExistingData();
  const existingById = new Map(existing.map((a) => [a.id, a]));
  const existingSourceUrls = new Set(existing.map((a) => a.sourceUrl).filter(Boolean));
  const newlyAdded = [];

  console.log(
    `Starting Google News US RSS sync (Gemini: ${GEMINI_API_KEY ? 'ON' : 'OFF'}, Openverse->Wikimedia: ON, Cloudflare FLUX: ${CLOUDFLARE_ACCOUNT_ID && CLOUDFLARE_API_TOKEN ? 'ON' : 'OFF'})...`
  );

  for (const feed of US_FEEDS) {
    try {
      const res = await fetchWithTimeout(feed.url);
      if (!res.ok) {
        console.warn(`Feed HTTP ${res.status}: ${feed.category}`);
        continue;
      }
      const xml = await res.text();
      const items = parseRssItems(xml).slice(0, MAX_PER_FEED);
      console.log(`[${feed.category}] Parsed ${items.length} candidate items`);

      for (const item of items) {
        const id = slugify(`${feed.category}-${item.title}`);
        if (existingById.has(id) || existingSourceUrls.has(item.link)) {
          continue;
        }

        const resolvedUrl = await resolveGoogleNewsUrl(item.link);
        if (existingSourceUrls.has(resolvedUrl)) continue;

        const extracted = await extractPublisherContent(resolvedUrl);

        // Rewrite priority: 1) Gemini (if GEMINI_API_KEY set) -> 2) GitHub Models -> 3) Structured fallback
        const rewriteInput = {
          title: item.title,
          source: item.source,
          category: feed.category,
          metaDesc: extracted.metaDesc,
          paragraphs: extracted.paragraphs,
          description: item.description
        };
        const aiResult =
          (await rewriteWithGemini(rewriteInput)) ||
          (await rewriteWithGitHubModels(rewriteInput));

        const editorial = aiResult || buildEditorialFallback(rewriteInput);

        // Image priority:
        // 1) Openverse (Creative Commons / Public Domain real photos)
        // 2) Wikimedia Commons / Wikipedia exact subject photo
        // 3) AI image generation (Cloudflare FLUX.1 -> Gemini Image)
        // 4) Clean local editorial fallback photo
        let imagePath = null;
        let imageSourceType = 'editorial-fallback';
        let imageCaption = `Editorial file image · Reporting via ${item.source}`;

        const searchPrimary = (aiResult && aiResult.wikimediaQuery) || editorial.tags.slice(0, 2).join(' ') || item.title.split(/\s+/).slice(0, 4).join(' ');
        const searchFallback = (aiResult && aiResult.wikimediaFallbackQuery) || '';
        const openPhoto = await findOpenLicensePhoto(searchPrimary, searchFallback);
        if (openPhoto) {
          imagePath = openPhoto.url;
          imageSourceType = openPhoto.provider;
          imageCaption = `Photo: ${openPhoto.artist} via ${openPhoto.sourceName} (${openPhoto.license})`;
        }

        const imgPrompt =
          (aiResult && aiResult.imagePrompt) ||
          `${feed.category} news scene depicting: ${editorial.headline}`;

        if (!imagePath && CLOUDFLARE_ACCOUNT_ID && CLOUDFLARE_API_TOKEN) {
          imagePath = await generateImageWithCloudflare(imgPrompt, id);
          if (imagePath) {
            imageSourceType = 'cloudflare-flux';
            imageCaption = `AI-generated editorial photograph (FLUX.1) · Reporting via ${item.source}`;
          }
        }
        if (!imagePath && aiResult && aiResult.imagePrompt) {
          imagePath = await generateImageWithGemini(aiResult.imagePrompt, id);
          if (imagePath) {
            imageSourceType = 'gemini-imagen';
            imageCaption = `AI-generated editorial illustration for KK News Daily`;
          }
        }
        if (!imagePath && extracted.ogImage) {
          imagePath = extracted.ogImage;
          imageSourceType = 'og-preview';
          imageCaption = `Preview image via ${item.source}`;
        }
        if (!imagePath) {
          imagePath = feed.fallbackImage;
          imageSourceType = 'editorial-fallback';
        }

        const pubIso = item.pubDate && !Number.isNaN(Date.parse(item.pubDate))
          ? new Date(item.pubDate).toISOString()
          : new Date().toISOString();

        const article = {
          id,
          title: editorial.headline,
          excerpt: editorial.excerpt,
          category: feed.category,
          author: `KK News ${feed.category} Desk`,
          source: `${item.source} · US Live RSS`,
          sourceUrl: extracted.finalUrl || item.link,
          publishedAt: pubIso,
          readTime: estimateReadTime(editorial.body),
          views: 1200 + Math.floor(Math.random() * 6800),
          likes: 25 + Math.floor(Math.random() * 180),
          featured: false,
          isLiveRss: true,
          rewrittenBy: aiResult ? aiResult.provider : 'KK News Synthesis',
          imageSourceType,
          layout: 'standard',
          image: imagePath,
          caption: imageCaption,
          tags: editorial.tags,
          takeaways: editorial.takeaways,
          quote: editorial.quote,
          body: editorial.body,
          comments: []
        };

        newlyAdded.push(article);
        existingById.set(id, article);
        existingSourceUrls.add(item.link);
        existingSourceUrls.add(article.sourceUrl);
      }
    } catch (err) {
      console.warn(`[${feed.category}] Feed error:`, err.message);
    }
  }

  // Merge newest first, prune old RSS articles + orphaned SVG/JPG covers beyond cap
  const merged = [...newlyAdded, ...existing]
    .sort((a, b) => new Date(b.publishedAt) - new Date(a.publishedAt))
    .slice(0, MAX_TOTAL_ARTICLES);

  const keepImages = new Set(merged.map((a) => path.basename(a.image || '')));
  try {
    const files = await fs.readdir(RSS_IMG_DIR);
    for (const f of files) {
      if (!keepImages.has(f)) {
        await fs.unlink(path.join(RSS_IMG_DIR, f)).catch(() => {});
      }
    }
  } catch (_) {}

  const output = {
    updatedAt: new Date().toISOString(),
    feedRegion: 'US (en-US)',
    aiMode: GEMINI_API_KEY ? 'gemini' : 'synthesis',
    totalLiveArticles: merged.length,
    articles: merged
  };

  await fs.writeFile(DATA_FILE, JSON.stringify(output, null, 2) + '\n', 'utf8');
  console.log(`Done! Added ${newlyAdded.length} new articles. Total live RSS articles stored: ${merged.length}.`);
}

main().catch((err) => {
  console.error('Fatal RSS ingestion error:', err);
  process.exit(1);
});
