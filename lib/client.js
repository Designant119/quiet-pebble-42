window.__ModuleLoader__.load({
  id: 'dsh-cua-sky',
  factory() {
    const STYLE_ID = 'dsh-cua-sky/font.css';

    function apply(ctx) {
      ctx.effect(() => {
        if (typeof document === 'undefined') return undefined;
        const fontUrl = (name) => new URL(`dsh-toybox-font/${encodeURIComponent(name)}`, document.baseURI).href;
        const existing = document.querySelector(`style[data-plugin-css="${STYLE_ID}"]`);
        if (existing !== null) existing.remove();
        const style = document.createElement('style');
        style.dataset.plugin = 'dsh-cua-sky';
        style.dataset.pluginCss = STYLE_ID;
        style.textContent = `
@font-face {
  font-family: "DSH Toybox Text";
  src: url("${fontUrl('font.ttf')}") format("truetype");
  font-style: normal;
  font-weight: 400;
  font-display: swap;
}
@font-face {
  font-family: "DSH Toybox Display";
  src: url("${fontUrl('halva.ttf')}") format("truetype");
  font-style: normal;
  font-weight: 400;
  font-display: swap;
}
:root, body {
  --dsh-font-family-text: "DSH Toybox Text", "Microsoft YaHei", "PingFang SC", sans-serif !important;
}
html, body {
  font-family: "DSH Toybox Text", "Microsoft YaHei", "PingFang SC", sans-serif !important;
}
`;
        document.head.appendChild(style);
        return () => { style.remove(); };
      }, 'cua-sky: bundled font styles');
    }

    return { apply };
  },
});