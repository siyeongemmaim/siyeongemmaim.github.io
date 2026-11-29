# Emma Im — personal website (React)

A React (Vite) copy of the Framer site at https://emmaiim.framer.website, with all
pages, styles, fonts, images and videos served locally.

```bash
npm install
npm run dev      # http://localhost:5173
npm run build    # static build in dist/
```

## Routes

| Path | Page |
| --- | --- |
| `/` | Home |
| `/work/work-gecko` | Gecko Robotics |
| `/work/work-webtoon` | Naver Webtoon |
| `/work/work-sunna` | SUNNA |
| `/work/work-aide` | AIDE |
| `/work/work-dump` | Dump + Garage |

The app uses client-side routing, so a static host must rewrite unknown paths to
`index.html` (e.g. Netlify `_redirects`, Vercel `rewrites`).

## How it's built

The pages are generated from Framer's own rendered HTML so the layout matches the
live site pixel-for-pixel (verified element-by-element at 1440px wide).

- `scripts/source/*.html` — HTML captured from the live site (`work-dump` is
  client-rendered on Framer, so it was captured after JavaScript ran in headless Chrome).
- `scripts/convert.mjs` — turns that HTML into JSX pages (`src/pages/*.jsx`) and one
  stylesheet (`src/styles/framer.css`), rewriting asset URLs to `/assets/…` and internal
  links to React Router `<Link>`s. Re-run with:
  `node scripts/convert.mjs scripts/source`
  Pages in `src/pages/` are generated — edit the converter or components, not the pages.
  The converter also applies the site's link rules: in-site links open in the same tab,
  off-site links always open a new tab, landing-page project titles link to their project,
  and the JURINI card is not a link (see `PROJECT_LINKS` / `UNLINK_CLASSES`).
- `public/assets/` — every image, video and font the site uses (~530 MB, mostly video).
- `scripts/optimize-images.mjs` — makes resized WebP copies of every image in
  `public/assets/opt/` (512–3072px) so each page serves a right-sized `srcSet`. Run it after
  adding images, then re-run the converter.

Framer's runtime behaviour is re-implemented in React:

| Behaviour | Where |
| --- | --- |
| Scroll reveal (fade + rise 150px, 1s) on every text/image/video block, plus Framer's own | `src/components/Page.jsx`, `src/lib/revealThresholds.json`, `src/styles/app.css` |
| Videos: metadata preloaded, buffered when within half a screen, muted autoplay in view, original start times | `src/components/Video.jsx`, `Page.jsx` |
| Preloading: first-screen images load eagerly, the rest lazily (Framer's own hints); hovering an in-site link prefetches that page's first-screen images; fonts preloaded | `src/lib/prefetch.js`, `index.html` |
| Custom cursor: arrow over any link, dot elsewhere, "not clickable" on the JURINI card | `src/components/Cursor.jsx` |
| Smooth scrolling (Lenis, as Framer's Smooth Scroll component) | `src/lib/lenis.js` |
| Asterisk hover spin | `src/styles/app.css` |
| Webtoon stat counters (0 → 45%, 0 → 5%) | `src/components/Counter.jsx` |
| Webtoon tap-to-advance image cards | `src/components/TapGallery.jsx` |
| Gecko lookbook page-flip | `src/components/FlipBook.jsx` |
| Gecko peelable sticker board | `src/components/Stickers.jsx` |

Framer class names (`framer-xxxx`) are kept as-is because the extracted CSS targets them.
