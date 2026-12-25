# Quran Reels

Makes vertical Quran recitation videos in the browser: https://www.quran-reels.tech

Next.js, React and Tailwind. The video is drawn on a canvas and recorded in the
browser. Nothing is rendered on the server.

## Start

```bash
npm install
npm run dev
```

| Command | What it does |
|---|---|
| `npm test` | Unit tests |
| `npx tsc --noEmit` | Type check |
| `npm run build` | Production build (downloads the Google Fonts) |

Use npm only: `package-lock.json` is the only lock file.

## Settings

Set these in Vercel (Project → Settings → Environment Variables), or in
`.env.local` on your computer. Never commit a key.

| Variable | Needed | Use |
|---|---|---|
| `GROQ_API_KEY` | For the Ask tab | Key from https://console.groq.com |
| `GROQ_MODEL` | No | Model of the Ask tab. Default: `openai/gpt-oss-120b` |

## Limits of the Ask tab

- Questions: 300 characters at most.
- Each IP address: 10 questions per 10 minutes.

The count per IP address is kept in the memory of **each server instance**.
Vercel can run several instances and restarts them often, and every new instance
starts from zero. So this limit stops simple abuse only. A **Vercel Firewall**
rate limit rule on `/api/ask` is stronger, because it works before the request
reaches the server: Vercel → Project → Firewall → add a rule for the path
`/api/ask` with a rate limit per IP address.

## Where things are

| File | Content |
|---|---|
| `lib/reel-renderer.ts` | Draws every frame, for the preview and for the export |
| `lib/export-options.ts` | Turns the settings into export options |
| `lib/verse-chunking.ts` | Splits long verses at stop signs, and their translation |
| `lib/display-segments.ts` | Decides when each part is on the screen |
| `lib/prayer-times.ts` | Prayer times, calculated in the browser for the places in `lib/wilayas.ts` |
| `lib/hijri-date.ts` | Hijri date. **Edit the list of months here** when the ministry publishes a new year |
| `lib/arabic-search.ts` | Search in the Quran |
| `app/api/ask/route.ts` | Ask tab, see [scripts/ASK.md](scripts/ASK.md) |
| `lib/concept-search.ts` | Search by meaning, see [scripts/SEARCH.md](scripts/SEARCH.md) |

## Sources

Verses, translations, tafsir (التفسير الميسر) and word timings: Quran.com API.
Search text: [quran-json](https://www.npmjs.com/package/quran-json) (CC BY 4.0).
Mushaf font: [Amiri Quran](https://fontsource.org/fonts/amiri-quran) (OFL).
Audio: Quran.com and EveryAyah.
