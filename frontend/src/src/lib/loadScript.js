// Load heavy third-party libraries only on the pages that use them (#280).
// Every script is pinned and carries a Subresource Integrity hash.

const cache = new Map();

function loadScript(src, integrity) {
  if (!cache.has(src)) {
    cache.set(
      src,
      new Promise((resolve, reject) => {
        const el = document.createElement("script");
        el.src = src;
        el.integrity = integrity;
        el.crossOrigin = "anonymous";
        el.async = true;
        el.onload = resolve;
        el.onerror = () => {
          cache.delete(src);
          reject(new Error(`Failed to load ${src}`));
        };
        document.head.appendChild(el);
      })
    );
  }
  return cache.get(src);
}

export async function loadPlotly() {
  await loadScript(
    "https://cdn.plot.ly/plotly-2.26.0.min.js",
    "sha384-xuh4dD2xC9BZ4qOrUrLt8psbgevXF2v+K+FrXxV4MlJHnWKgnaKoh74vd/6Ik8uF"
  );
  return window.Plotly;
}

export async function loadMathJax() {
  await loadScript(
    "https://cdn.jsdelivr.net/npm/mathjax@3.2.2/es5/tex-mml-chtml.js",
    "sha384-Wuix6BuhrWbjDBs24bXrjf4ZQ5aFeFWBuKkFekO2t8xFU0iNaLQfp2K6/1Nxveei"
  );
  return window.MathJax;
}
