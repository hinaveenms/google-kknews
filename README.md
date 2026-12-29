# Google KK News (`KK News Daily`)

An independent, English-language news portal inspired by the high-density, fast-reading layout of **kknews.cc**, powered by an automated **Google News US RSS ingestion pipeline** on **GitHub Actions** and hosted on **GitHub Pages**.

## Live Site
- **URL:** `https://hinaveenms.github.io/google-kknews/`

## Automated Google News US RSS Pipeline
- **Script:** `scripts/ingest-rss.mjs`
- **Workflow:** `.github/workflows/rss-ingest.yml` (scheduled `*/5 * * * *` + manual `workflow_dispatch`)
- **Feeds Pulled:** Google News US (`Nation/World`, `Technology`, `Business/Finance`, `Science`, `Health`, `Entertainment/Culture`)
- **How It Works:**
  1. Pulls latest US items from Google News RSS XML feeds.
  2. Resolves publisher URLs and fetches full readable public article text where accessible.
  3. Rewrites stories into unique, original editorial articles with Key Takeaways and source attribution.
  4. Generates unique cover imagery saved under `assets/images/rss/` and updates `data/articles.json`.
  5. Commits changes to `main` and automatically deploys the updated site to GitHub Pages.

### Optional: Enable Full Gemini AI Rewriting + Imagen Photography
Out of the box, the pipeline runs with zero API keys using structured editorial synthesis and bespoke editorial SVG covers.

To upgrade to **Gemini 2.5 Flash** full rewriting + **Gemini Imagen 3** custom photorealistic news photography per article:
1. Open your GitHub repository **Settings → Secrets and variables → Actions**.
2. Click **New repository secret**.
3. Name it `GEMINI_API_KEY` and paste your Google AI Studio API key.
4. Re-run **Ingest Google News US RSS & Publish** in the **Actions** tab.
