(() => {
  try {
    const pref = localStorage.getItem("color-scheme");
    if (pref === "light" || pref === "dark") {
      const meta = document.head.querySelector('meta[name="color-scheme"]');
      if (meta) meta.setAttribute("content", pref);
    }
    const root = document.documentElement;
    const labels = localStorage.getItem("hp-labels");
    if (labels === "hover" || labels === "always") root.dataset.labels = labels;
    const density = localStorage.getItem("hp-density");
    if (density === "comfy" || density === "compact") root.dataset.density = density;
    const colorbar = localStorage.getItem("hp-colorbar");
    if (colorbar === "on" || colorbar === "off") root.dataset.colorbar = colorbar;
  } catch {}
})();
