// Generates resized WebP variants of every raster image in public/assets into
// public/assets/opt/<name>-<width>.webp and writes src/lib/imageVariants.json
// ({ "<file>": [widths...] }) which scripts/convert.mjs uses to emit srcSet.
// Usage: node scripts/optimize-images.mjs   (skips variants that already exist)
import fs from 'node:fs'
import path from 'node:path'
import sharp from 'sharp'

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..')
const SRC = path.join(ROOT, 'public/assets')
const OUT = path.join(SRC, 'opt')
const MANIFEST = path.join(ROOT, 'src/lib/imageVariants.json')
const WIDTHS = [512, 1024, 2048, 3072]
fs.mkdirSync(OUT, { recursive: true })

const files = fs.readdirSync(SRC).filter((f) => /\.(png|jpe?g|gif|webp)$/i.test(f))
const manifest = {}
let before = 0, after = 0
for (const file of files) {
  const input = path.join(SRC, file)
  const animated = /\.(gif|webp)$/i.test(file)
  const meta = await sharp(input, { animated }).metadata()
  const width = meta.width
  const widths = WIDTHS.filter((w) => w < width)
  widths.push(Math.min(width, 3072))
  const uniq = [...new Set(widths)]
  const base = file.replace(/\.[^.]+$/, '')
  before += fs.statSync(input).size
  for (const w of uniq) {
    const out = path.join(OUT, `${base}-${w}.webp`)
    if (!fs.existsSync(out)) {
      await sharp(input, { animated, limitInputPixels: false })
        .resize({ width: w, withoutEnlargement: true })
        .webp({ quality: animated ? 75 : 82, effort: 5, smartSubsample: true })
        .toFile(out)
    }
    if (w === uniq[uniq.length - 1]) after += fs.statSync(out).size
  }
  manifest[file] = uniq
  process.stdout.write('.')
}
fs.writeFileSync(MANIFEST, JSON.stringify(manifest, null, 0))
console.log(`\n${files.length} images. Originals ${(before / 1e6).toFixed(1)} MB -> largest variants ${(after / 1e6).toFixed(1)} MB`)
