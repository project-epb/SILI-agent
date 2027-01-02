export interface SheetCell {
  /** Drawn in the cell's corner; results are told apart by it, not by position. */
  label: string
  type: string
  bytes: Uint8Array
  /** Drawn in another colour: the picture the rest are compared with. */
  reference?: boolean
}

const CELL = 256
const GAP = 4

/**
 * Several images as one, near square, for `ctx.html` to screenshot: a model
 * pays once for the sheet instead of once per image. Images are scaled whole,
 * never cropped. The script undoes the browser's pixel ratio (puppeteer's
 * default here is 2), which would make the sheet four times as expensive.
 */
export function contactSheetHtml(cells: SheetCell[]): string {
  const columns = Math.ceil(Math.sqrt(cells.length))
  const body = cells
    .map(({ label, type, bytes, reference }) => {
      const colour = reference ? '#d00' : '#000'
      const src = `data:${type};base64,${Buffer.from(bytes).toString('base64')}`
      return `<div style="position:relative;width:${CELL}px;height:${CELL}px;background:#eee;outline:2px solid ${colour}">
<img src="${src}" style="width:100%;height:100%;object-fit:contain;display:block">
<b style="position:absolute;left:0;top:0;padding:0 7px;font-size:24px;line-height:32px;color:#fff;background:${colour}">${label}</b>
</div>`
    })
    .join('')
  return `<div id="sheet" style="display:inline-grid;grid-template-columns:repeat(${columns},${CELL}px);gap:${GAP}px;padding:${GAP}px;background:#fff">${body}</div>
<script>document.getElementById('sheet').style.zoom = 1 / devicePixelRatio</script>`
}
