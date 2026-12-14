import {
  canAddSignalToUserPlot,
  createDefaultUserPlotDefinitions,
} from "./flightPlotModel.js";

const storageKey = "cats-flight-plot-layout";
export const MAX_PLOTS = 24;
export const MAX_TITLE_LENGTH = 80;

function validPlot(plot) {
  return (
    typeof plot?.id === "string" &&
    plot.id.length > 0 &&
    typeof plot.title === "string" &&
    plot.title.length <= MAX_TITLE_LENGTH &&
    Array.isArray(plot.signalIds) &&
    plot.signalIds.every((id, index) =>
      canAddSignalToUserPlot({ signalIds: plot.signalIds.slice(0, index) }, id),
    )
  );
}

export function loadPlotLayout() {
  try {
    const plots = JSON.parse(window.localStorage.getItem(storageKey));
    if (
      Array.isArray(plots) &&
      plots.length <= MAX_PLOTS &&
      plots.every(validPlot) &&
      new Set(plots.map((plot) => plot.id)).size === plots.length
    ) {
      return plots;
    }
  } catch {
    // Invalid JSON or unavailable storage. Use the default layout.
  }
  return createDefaultUserPlotDefinitions();
}

export function savePlotLayout(plots) {
  try {
    window.localStorage.setItem(storageKey, JSON.stringify(plots));
    return true;
  } catch {
    return false;
  }
}
