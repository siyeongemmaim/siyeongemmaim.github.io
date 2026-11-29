// Converts Framer's server-rendered HTML for each page into React (JSX) components
// plus one global stylesheet. Usage: node scripts/convert.mjs <dir-with-downloaded-html>
import fs from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'
import { parseDocument, DomUtils } from 'htmlparser2'

const SRC = process.argv[2]
const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..')
const OUT_PAGES = path.join(ROOT, 'src/pages')
const OUT_CSS = path.join(ROOT, 'src/styles/framer.css')

const PAGES = [
  { file: 'index.html', route: '/', name: 'Home' },
  { file: 'work-aide.html', route: '/work/work-aide', name: 'WorkAide' },
  { file: 'work-dump.rendered.html', route: '/work/work-dump', name: 'WorkDump' }, // SSR is empty for this page; uses headless-Chrome DOM,
  { file: 'work-gecko.html', route: '/work/work-gecko', name: 'WorkGecko' },
  { file: 'work-sunna.html', route: '/work/work-sunna', name: 'WorkSunna' },
  { file: 'work-webtoon.html', route: '/work/work-webtoon', name: 'WorkWebtoon' },
]

// Code components whose runtime state isn't in the server HTML: class -> component + per-instance props.
const COMPONENTS = {
  'framer-1kdfoum-container': { name: 'Counter', instances: [{ end: 45, suffix: '%' }, { end: 5, suffix: '%' }] },
  'framer-5xzkus-container': { name: 'FlipBook', instances: [] },
  'framer-Y8raf framer-ezgxev framer-v-ezgxev': { name: 'TapGallery', instances: [] },
  'framer-1cfzyfg-container': { name: 'Stickers', instances: [] }, // props live in src/components/stickersData.js
}

// Link fixes (requested): project titles on the landing page link to their project page,
// the JURINI card links nowhere, and headings that only link to the page they're on are unlinked.
const PROJECT_LINKS = {
  'GECKO ROBOTICS': '/work/work-gecko',
  'NAVER WEBTOON': '/work/work-webtoon',
  "I'M NOT A ROBOT": 'https://www.youtube.com/watch?v=0ZQ9KgJwOg4', // same destination as its card image
  SUNNA: '/work/work-sunna',
  AIDE: '/work/work-aide',
  'DUMP AND GARAGE': '/work/work-dump',
  JURINI: null,
}
const UNLINK_CLASSES = ['framer-cblyym'] // JURINI card image

// Responsive WebP variants produced by scripts/optimize-images.mjs
const VARIANTS_FILE = path.join(ROOT, 'src/lib/imageVariants.json')
const VARIANTS = fs.existsSync(VARIANTS_FILE) ? JSON.parse(fs.readFileSync(VARIANTS_FILE, 'utf8')) : {}
const variantSet = (file) => {
  const widths = VARIANTS[file]
  if (!widths) return null
  const base = file.replace(/\.[^.]+$/, '')
  return { src: `/assets/opt/${base}-${widths[widths.length - 1]}.webp`, srcSet: widths.map((w) => `/assets/opt/${base}-${w}.webp ${w}w`).join(',') }
}
const pageImages = {}

const assetUrl = /https:\/\/framerusercontent\.com\/(?:images|assets|third-party-assets)\/([^"'\s)&,?]+)(\?[^"'\s),]*)?/g
const localize = (s) => s.replace(assetUrl, (_, f) => `/assets/${f}`)

const ATTR_MAP = {
  class: 'className', for: 'htmlFor', tabindex: 'tabIndex', srcset: 'srcSet',
  fetchpriority: 'fetchPriority', playsinline: 'playsInline', autoplay: 'autoPlay',
  crossorigin: 'crossOrigin', readonly: 'readOnly', maxlength: 'maxLength',
  colspan: 'colSpan', rowspan: 'rowSpan', contenteditable: 'contentEditable',
  'xlink:href': 'xlinkHref', 'xmlns:xlink': 'xmlnsXlink', 'xml:space': 'xmlSpace',
  enctype: 'encType', allowfullscreen: 'allowFullScreen', frameborder: 'frameBorder',
  referrerpolicy: 'referrerPolicy', decoding: 'decoding', loading: 'loading',
}
const BOOL_ATTRS = new Set(['loop', 'muted', 'playsinline', 'autoplay', 'controls', 'hidden', 'disabled', 'checked', 'allowfullscreen', 'async', 'defer'])
const camel = (s) => s.replace(/-([a-z])/g, (_, c) => c.toUpperCase())
const attrName = (n) => {
  if (ATTR_MAP[n]) return ATTR_MAP[n]
  if (n.startsWith('data-') || n.startsWith('aria-')) return n
  if (n.includes('-') || n.includes(':')) return camel(n.replace(':', '-'))
  return n
}

function styleToObj(css) {
  const obj = {}
  // split on ; not inside parentheses or quotes
  let depth = 0, quote = null, cur = ''
  const parts = []
  for (const ch of css) {
    if (quote) { if (ch === quote) quote = null; cur += ch; continue }
    if (ch === '"' || ch === "'") { quote = ch; cur += ch; continue }
    if (ch === '(') depth++
    if (ch === ')') depth--
    if (ch === ';' && depth === 0) { parts.push(cur); cur = ''; continue }
    cur += ch
  }
  if (cur.trim()) parts.push(cur)
  for (const p of parts) {
    const i = p.indexOf(':')
    if (i < 0) continue
    const k = p.slice(0, i).trim(), v = p.slice(i + 1).trim()
    if (!k) continue
    let key
    if (k.startsWith('--')) key = k
    else if (k.startsWith('-webkit-')) key = 'Webkit' + camel(k.slice(8)).replace(/^./, (c) => c.toUpperCase())
    else if (k.startsWith('-moz-')) key = 'Moz' + camel(k.slice(5)).replace(/^./, (c) => c.toUpperCase())
    else if (k.startsWith('-ms-')) key = 'ms' + camel(k.slice(4)).replace(/^./, (c) => c.toUpperCase())
    else key = camel(k)
    obj[key] = localize(v)
  }
  return obj
}

const VOID = new Set(['br', 'img', 'input', 'hr', 'meta', 'link', 'source', 'area', 'col', 'embed', 'track', 'wbr', 'use', 'path', 'circle', 'rect', 'line', 'polyline', 'polygon', 'ellipse', 'stop'])

function resolveHref(href, pageRoute) {
  if (!href || /^(https?:|mailto:|tel:|#)/.test(href)) {
    const m = href && href.match(/^https:\/\/emmaiim\.framer\.website(\/.*)?$/)
    if (m) return { internal: true, to: m[1] || '/' }
    return { internal: false, to: href }
  }
  const base = new URL(pageRoute, 'https://x.local')
  const u = new URL(href, base)
  let to = u.pathname.replace(/\/$/, '') || '/'
  return { internal: true, to: to + u.hash }
}

function convertPage(page, styles) {
  const html = fs.readFileSync(path.join(SRC, page.file), 'utf8')
  const doc = parseDocument(html, { lowerCaseAttributeNames: false, lowerCaseTags: false, recognizeSelfClosing: true, decodeEntities: true })
  // head styles
  for (const st of DomUtils.getElementsByTagName('style', doc)) {
    const css = DomUtils.textContent(st)
    if (css.trim().startsWith('#__framer-badge-container')) continue
    styles.add(localize(css))
  }
  const main = DomUtils.findOne((e) => e.attribs && e.attribs.id === 'main', doc.children)
  const root = main.children.find((c) => c.type === 'tag' && c.attribs['data-framer-root'] !== undefined)

  const seenComponents = {}
  const ind = (d) => '  '.repeat(d)
  function emit(node, d) {
    if (node.type === 'comment' || node.type === 'directive') return ''
    if (node.type === 'text') {
      if (!node.data) return ''
      if (/^\s+$/.test(node.data) && node.data.includes('\n')) return ''
      return `${ind(d)}{${JSON.stringify(node.data)}}\n`
    }
    if (node.type === 'style') { styles.add(localize(DomUtils.textContent(node))); return '' }
    if (node.type === 'script') return ''
    if (node.type !== 'tag') return ''
    let tag = node.name
    const a = { ...node.attribs }
    if (tag === 'link') return '' // lenis css is imported globally
    const props = []
    let comp = tag
    if (tag === 'a' && a.href !== undefined) {
      let r = resolveHref(a.href, page.route)
      const text = DomUtils.textContent(node).trim()
      const isHeading = (a.class || '').includes('framer-text')
      if (page.route === '/' && isHeading && text in PROJECT_LINKS) {
        const dest = PROJECT_LINKS[text]
        r = dest == null ? null : resolveHref(dest, page.route)
      } else if (isHeading && r.internal && r.to === page.route) r = null
      if (UNLINK_CLASSES.some((c) => (a.class || '').split(' ').includes(c))) {
        comp = 'div'
        r = undefined
      }
      delete a.target
      delete a.rel
      delete a.href
      if (r === null) {
        // keep <a> (the text style preset targets it) but without href: not clickable
      } else if (r === undefined) {
        // rendered as a plain div
      } else if (r.internal) {
        comp = 'Link' // in-site: same tab
        props.push(`to=${JSON.stringify(r.to)}`)
      } else {
        // off-site: always a new tab
        props.push(`href=${JSON.stringify(r.to)}`, 'target="_blank"', 'rel="noopener noreferrer"')
      }
    }
    if (tag === 'image') {
      // SVG <image> (duotone photos on the landing page): use a ~2048px WebP variant
      for (const k of ['xlink:href', 'href']) {
        if (!a[k]) continue
        const file = localize(a[k]).replace('/assets/', '')
        const widths = VARIANTS[file]
        if (!widths) continue
        const w = widths.filter((x) => x <= 2048).pop() ?? widths[0]
        a[k] = `/assets/opt/${file.replace(/\.[^.]+$/, '')}-${w}.webp`
        ;(pageImages[page.route] ||= []).push({ src: a[k] })
      }
    }
    // Animated GIFs: when public/assets/<name>.mp4 exists (an H.264 copy of the GIF), play that as a
    // looping muted video instead. It is a fraction of the bytes of the GIF or its animated WebP.
    const gifMp4 = tag === 'img' && a.src && /\.gif$/i.test(a.src) ? localize(a.src).replace('/assets/', '').replace(/\.gif$/i, '.mp4') : null
    if (gifMp4 && fs.existsSync(path.join(ROOT, 'public/assets', gifMp4))) {
      for (const k of Object.keys(a)) if (k !== 'style' && k !== 'class') delete a[k]
      Object.assign(a, { src: `/assets/${gifMp4}`, loop: '', muted: '', playsinline: '', autoplay: '', preload: 'none' })
      comp = 'Video'
    } else if (tag === 'img' && a.src) {
      const file = localize(a.src).replace('/assets/', '')
      const v = variantSet(file)
      if (v) { a.src = v.src; a.srcset = v.srcSet }
      else if (a.srcset) a.srcset = localize(a.srcset).split(',').map((x) => x.trim().split(' ')[0]).filter((x, i, arr) => arr.indexOf(x) === i).join(',')
      // Keep Framer's own lazy hints (it marks everything below the first screen); images inside
      // code components carry no hints (no `decoding` attr) and sit further down, so lazy-load them too.
      const lazy = a.loading === 'lazy' || !a.decoding
      if (lazy) a.loading = 'lazy'
      else delete a.loading
      a.decoding = 'async'
      ;(pageImages[page.route] ||= []).push({ src: localize(a.src), srcSet: a.srcset ? localize(a.srcset) : undefined, sizes: a.sizes, lazy: lazy || undefined })
    }
    if (tag === 'video') comp = 'Video'
    const special = tag === 'div' && COMPONENTS[a.class]
    if (special) {
      const i = (seenComponents[a.class] = (seenComponents[a.class] ?? -1) + 1)
      comp = special.name
      for (const [k, v] of Object.entries(special.instances[i] ?? {})) props.push(`${k}={${JSON.stringify(v)}}`)
    }
    for (const [k, v] of Object.entries(a)) {
      if (k === 'style') { props.push(`style={${JSON.stringify(styleToObj(v))}}`); continue }
      const n = attrName(k)
      if (BOOL_ATTRS.has(k.toLowerCase())) { props.push(n); continue }
      if (k === 'rel' && v === '') continue
      if (k === 'as') continue
      props.push(`${n}={${JSON.stringify(localize(v))}}`)
    }
    const open = `${ind(d)}<${comp}${props.length ? ' ' + props.join(' ') : ''}`
    const kids = (node.children || []).map((c) => emit(c, d + 1)).join('')
    if (!kids && (VOID.has(tag) || !node.children?.length)) return `${open} />\n`
    return `${open}>\n${kids}${ind(d)}</${comp}>\n`
  }

  const templates = DomUtils.findOne((e) => e.attribs && e.attribs.id === 'svg-templates', doc.children)
  let body = emit(root, 3)
  if (templates) body += emit(templates, 3)
  body = `    <>\n${body}    </>\n`
  const src = `// Generated from the Framer site by scripts/convert.mjs — page ${page.route}
import { Link } from 'react-router-dom'
import Video from '../components/Video.jsx'
${[...new Set(Object.values(COMPONENTS).map((c) => c.name))].filter((c) => body.includes('<' + c + ' ')).map((c) => `import ${c} from '../components/${c}.jsx'\n`).join('')}
export default function ${page.name}() {
  return (
${body}  )
}
`
  fs.writeFileSync(path.join(OUT_PAGES, `${page.name}.jsx`), src)
  console.log(page.route, '->', `${page.name}.jsx`, (src.length / 1024).toFixed(0) + 'KB')
}

fs.mkdirSync(OUT_PAGES, { recursive: true })
process.on('exit', () => fs.writeFileSync(path.join(ROOT, 'src/lib/pageImages.json'), JSON.stringify(pageImages)))
fs.mkdirSync(path.dirname(OUT_CSS), { recursive: true })
const styles = new Set()
for (const p of PAGES) convertPage(p, styles)
const seen = new Set()
let css = ''
for (const s of styles) {
  const h = crypto.createHash('md5').update(s).digest('hex')
  if (seen.has(h)) continue
  seen.add(h)
  css += s + '\n'
}
fs.writeFileSync(OUT_CSS, css)
console.log('css', (css.length / 1024).toFixed(0) + 'KB')
