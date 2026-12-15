import Plotly from "plotly.js-basic-dist-min";
import { palettes } from "../shared/palette.js";
import {
  buildFlightSummary,
  buildUserPlot,
  getUserPlotTitle,
  userPlotHasData,
} from "./flightPlotModel.js";

// The desktop app and the self-contained HTML export share this viewer.
export function createPlotViewer(container, log) {
  const plots = new Map();
  const fullRange = [log.firstTs, log.lastTs];
  let range = fullRange;
  let options;
  let revision = 0;
  let width = container.clientWidth;
  let resizeTimer;

  function zoom(source, event) {
    if (event["xaxis.autorange"]) return reset();
    const [start, end] = event["xaxis.range"] ?? [
      event["xaxis.range[0]"],
      event["xaxis.range[1]"],
    ];
    if (!Number.isFinite(start) || !Number.isFinite(end) || end <= start)
      return;
    if (start === range[0] && end === range[1]) return;
    range = [start, end];
    // A previous box zoom on a different chart may hide this time window.
    for (const plot of plots.values()) {
      if (plot !== source) plot.yRevision++;
    }
    redraw();
  }

  function reset() {
    range = fullRange;
    revision++;
    redraw();
  }

  function purge(plot) {
    if (plot.rendered) Plotly.purge(plot.element);
    plot.rendered = false;
  }

  async function render(plot) {
    const { element, definition } = plot;
    if (!userPlotHasData(log, definition)) {
      purge(plot);
      element.style.height = "auto";
      element.style.padding = "20px 0";
      const message = definition.signalIds.length
        ? "No data recorded for these signals."
        : "No signals selected.";
      element.textContent = `${getUserPlotTitle(definition)} — ${message}`;
      return;
    }

    element.style.padding = "";
    element.style.height = "420px";
    const { data, layout, config } = buildUserPlot(
      log,
      definition,
      options.units,
      options.theme,
      range,
      width,
    );
    layout.width = width || undefined;
    layout.uirevision = `${revision}-${options.units}-${definition.signalIds.join(",")}`;
    for (const axis of [layout.yaxis, layout.yaxis2]) {
      if (axis) axis.uirevision = `${layout.uirevision}-${plot.yRevision}`;
    }
    const first = !plot.rendered;
    if (first) element.replaceChildren();
    plot.rendered = true;
    try {
      await Plotly.react(element, data, layout, config);
      if (first && plot.rendered)
        element.on("plotly_relayout", (event) => zoom(plot, event));
    } catch (error) {
      purge(plot);
      element.textContent = `Could not display ${getUserPlotTitle(definition)}. ${error.message}`;
    }
  }

  const observer =
    typeof IntersectionObserver === "undefined"
      ? null
      : new IntersectionObserver(
          (entries) => {
            for (const entry of entries) {
              if (!entry.isIntersecting) continue;
              const plot = plots.get(entry.target.dataset.plotId);
              if (!plot || plot.element !== entry.target) continue;
              observer.unobserve(entry.target);
              plot.ready = true;
              void render(plot);
            }
          },
          { rootMargin: "400px" },
        );

  function redraw() {
    for (const plot of plots.values()) {
      if (plot.ready) void render(plot);
    }
  }

  function update(next, print = false) {
    const styleChanged =
      options?.theme !== next.theme || options?.units !== next.units;
    options = next;
    for (const [id, plot] of plots) {
      if (!next.definitions.some((item) => item.id === id)) {
        observer?.unobserve(plot.element);
        purge(plot);
        plot.element.remove();
        plots.delete(id);
      }
    }
    for (const [index, definition] of next.definitions.entries()) {
      let plot = plots.get(definition.id);
      if (!plot) {
        const element = document.createElement("div");
        element.dataset.plotId = definition.id;
        element.style.height = "420px";
        container.insertBefore(element, container.children[index] ?? null);
        plot = { element, ready: !observer, yRevision: 0 };
        plots.set(definition.id, plot);
        observer?.observe(element);
      }
      const changed = plot.definition !== definition;
      plot.definition = definition;
      if (print) {
        observer?.unobserve(plot.element);
        plot.ready = true;
      }
      if (plot.ready && (changed || styleChanged || print)) void render(plot);
    }
  }

  // Recompute the legend and short-phase labels only when the available width changes.
  const resize = new ResizeObserver(() => {
    if (!container.clientWidth || width === container.clientWidth) return;
    clearTimeout(resizeTimer);
    resizeTimer = setTimeout(() => {
      width = container.clientWidth;
      redraw();
    }, 100);
  });
  resize.observe(container);

  function destroy() {
    clearTimeout(resizeTimer);
    observer?.disconnect();
    resize.disconnect();
    for (const plot of plots.values()) purge(plot);
    plots.clear();
    container.replaceChildren();
  }

  return { update, reset, destroy };
}

const payload = document.getElementById("flight-data");
if (payload) {
  const [log, options] = JSON.parse(payload.textContent);
  payload.remove();
  const summary = document.getElementById("summary");
  for (const metric of buildFlightSummary(log, options.units)) {
    const item = document.createElement("div");
    item.title = metric.title;
    const label = document.createElement("dt");
    label.textContent = metric.label;
    const value = document.createElement("dd");
    value.textContent = metric.unit
      ? `${metric.value} ${metric.unit}`
      : metric.value;
    item.append(label, value);
    summary.append(item);
  }
  const viewer = createPlotViewer(document.getElementById("plots"), log);
  const toggle = document.getElementById("theme");
  function show(theme, print = false) {
    const palette = palettes[theme];
    const style = document.body.style;
    style.colorScheme = theme;
    style.color = palette.text;
    style.backgroundColor = palette.surface;
    style.setProperty("--border", palette.border);
    style.setProperty("--muted", palette.muted);
    style.setProperty("--accent-text", palette.accentText);
    toggle.textContent = theme === "dark" ? "Light mode" : "Dark mode";
    viewer.update({ ...options, theme }, print);
  }
  document.getElementById("reset").onclick = viewer.reset;
  toggle.onclick = () => {
    options.theme = options.theme === "dark" ? "light" : "dark";
    show(options.theme);
  };
  show(options.theme);
  window.addEventListener("beforeprint", () => show("light", true));
  window.addEventListener("afterprint", () => show(options.theme));
}
