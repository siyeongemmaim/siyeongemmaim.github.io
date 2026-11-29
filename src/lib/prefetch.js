import PAGE_IMAGES from './pageImages.json'

const done = new Set()

// Warm the cache for a page the visitor is about to open: when they hover or focus an in-site
// link, download that page's first-screen images (the ones not marked lazy), choosing the same
// responsive size the page will use. Nothing is downloaded for pages nobody points at.
function prefetchRoute(route) {
  if (done.has(route)) return
  done.add(route)
  for (const img of PAGE_IMAGES[route] ?? []) {
    if (img.lazy) continue
    const el = new Image()
    el.decoding = 'async'
    if (img.sizes) el.sizes = img.sizes
    if (img.srcSet) el.srcset = img.srcSet
    el.src = img.src
  }
}

export function startHoverPrefetch() {
  const onIntent = (e) => {
    const a = e.target instanceof Element ? e.target.closest('a[href^="/"]') : null
    if (!a) return
    const route = new URL(a.href).pathname.replace(/\/$/, '') || '/'
    if (route !== location.pathname) prefetchRoute(route)
  }
  document.addEventListener('pointerover', onIntent, { passive: true })
  document.addEventListener('focusin', onIntent)
  document.addEventListener('touchstart', onIntent, { passive: true })
  return () => {
    document.removeEventListener('pointerover', onIntent)
    document.removeEventListener('focusin', onIntent)
    document.removeEventListener('touchstart', onIntent)
  }
}
