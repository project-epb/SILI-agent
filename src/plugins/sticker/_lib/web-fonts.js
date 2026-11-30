/**
 * Font catalog shared by the sticker HTML templates (plain script, sets
 * `window.StickerFonts`).
 *
 * Local fonts come from the sili-core image: HYWenHei 35W–85W, Segoe UI Emoji,
 * JetBrains Mono. `WA85`/`WA75`/`WA65`/`WA55` are aliases declared in fonts.css
 * so the same name resolves on fontconfig (Linux) and CoreText (macOS).
 *
 * Web fonts are sliced CSS packages from 中文网字计划 (@chinese-fonts/* on npm),
 * loaded from npmmirror. Do not switch to cn-font.claude-code-best.win: it 403s
 * requests without an http(s) Referer, and templates are opened from file://.
 * Templates load only the fonts a render picks; on failure text falls back to
 * HYWenHei.
 */
window.StickerFonts = (() => {
  const NPM = 'https://registry.npmmirror.com/@chinese-fonts'
  // [package@version, dist dir, family, weight, tags]
  const WEB = [
    ['syst@3.0.0', 'SourceHanSerifCN', 'Source Han Serif CN VF', 900, 'serif'],
    ['fhst@3.0.0', '飞花宋体', 'FlyFlowerSong', 400, 'serif'],
    ['zjmc@3.0.0', '装甲明朝体', 'SoukouMincho', 400, 'serif'],
    ['lxgwwenkai@3.0.0', 'LXGWWenKai-Medium', 'LXGW WenKai Medium', 500, 'hand'],
    ['ysyrxk@3.0.0', 'slideyouran-Regular2_0', 'slideyouran', 400, 'hand'],
    ['hlxsjt@3.0.0', '鸿雷行书简体', 'hongleixingshu', 400, 'hand'],
    ['dyh@3.0.0', 'SmileySans-Oblique', 'Smiley Sans Oblique', 400, 'display'],
    ['zkxw@3.0.0', '站酷小薇LOGO体_猫啃网', 'xiaowei', 400, 'display'],
    ['ysbth@3.0.0', '优设标题黑', 'YouSheBiaoTiHei', 400, 'display'],
    ['dyzgt@3.0.0', '斗鱼追光体', 'DOUYU Font', 400, 'display'],
    ['cezkzdbs@3.0.0', '仓耳周珂正大榜书', 'TsangerZhoukeZhengdabangshu', 400, 'display'],
    ['hyqzp@3.0.0', '黄引齐招牌体', 'huangyinqi zhaopai', 400, 'display'],
    ['pfmmd@3.0.0', '平方萌萌哒', 'PING FANG MENG MNEG DA', 400, 'cute'],
    ['zhbtt@3.0.0', '字魂扁桃体', 'zihunbiantaoti', 400, 'cute'],
    ['cqscbbt@2.0.0', 'YunFengZiKuZhongQingShanChengBangBangTi-2', 'YunFengchongqingbangbangti', 400, 'cute'],
    ['bxzlzt@3.0.0', '标小智龙珠体', 'LogoSC LongZhuTi', 400, 'display'],
    ['mkzyt@3.0.0', '猫啃珠圆体', 'MaokenZhuyuanTi', 400, 'cute'],
    ['kksjt@3.0.0', 'kuaikanshijieti20231213', '快看世界体', 400, 'display'],
    ['maple-mono-cn@2.0.0', 'MapleMono-CN-ExtraBold', 'Maple Mono CN ExtraBold', 800, 'mono'],
    ['mzxst@3.0.0', 'MZPXflat', 'MuzaiPixel', 400, 'pixel'],
    ['qxs@3.0.0', 'quan', 'QuanPixel 8px', 400, 'pixel'],
  ].map(([pkg, dir, family, weight, tag]) => {
    const at = pkg.lastIndexOf('@')
    return {
      family,
      weight,
      tag,
      css: `${NPM}/${pkg.slice(0, at)}/${pkg.slice(at + 1)}/files/dist/${encodeURIComponent(dir)}/result.css`,
    }
  })

  const LOCAL = [
    { family: 'WA85', weight: 400, tag: 'sans' },
    { family: 'WA75', weight: 400, tag: 'sans' },
    { family: 'WA55', weight: 400, tag: 'sans' },
    { family: 'JetBrains Mono', weight: 800, tag: 'mono' },
  ]

  const style = (f) => ({
    fontFamily: `'${f.family}', WA85, var(--emoji)`,
    fontWeight: f.weight,
  })

  const loadCss = (f) =>
    new Promise((done) => {
      const link = document.createElement('link')
      link.rel = 'stylesheet'
      link.href = f.css
      link.onload = link.onerror = done
      document.head.append(link)
    })

  /**
   * Load the given web fonts. `onCss` runs once the stylesheets are in: render
   * there so Chrome requests the glyph slices before `document.fonts.ready`.
   * Resolves after the fonts are ready, or after `ms` regardless.
   */
  const load = (fonts, onCss, ms = 10000) =>
    Promise.race([
      Promise.all(fonts.filter((f) => f.css).map(loadCss)).then(() => {
        onCss?.()
        return document.fonts.ready
      }),
      new Promise((done) => setTimeout(done, ms)),
    ])

  return { WEB, LOCAL, style, load }
})()
