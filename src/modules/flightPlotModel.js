import { EVENT_SETTINGS } from "./settings.js";
import { palettes } from "../shared/palette.js";
import { getDisplayValue, getUnitLabel } from "../utils/unitConversions.js";

export const PLOT_SIGNAL_DEFINITIONS = [
  {
    id: "estimated-altitude",
    label: "Estimated altitude",
    group: "State estimation",
    stream: "flightInfo",
    traceName: "height",
    axisKind: "altitude",
  },
  {
    id: "estimated-velocity",
    label: "Estimated velocity",
    group: "State estimation",
    stream: "flightInfo",
    traceName: "velocity",
    axisKind: "velocity",
  },
  {
    id: "estimated-acceleration",
    label: "Estimated acceleration",
    group: "State estimation",
    stream: "flightInfo",
    traceName: "acceleration",
    axisKind: "acceleration",
  },
  ...["x", "y", "z"].map((axis) => ({
    id: `imu-acceleration-${axis}`,
    label: `Acceleration ${axis.toUpperCase()}`,
    group: "IMU",
    stream: "imu",
    traceName: `A${axis}`,
    axisKind: "acceleration",
  })),
  ...["x", "y", "z"].map((axis) => ({
    id: `imu-angular-velocity-${axis}`,
    label: `Angular velocity ${axis.toUpperCase()}`,
    group: "IMU",
    stream: "imu",
    traceName: `G${axis}`,
    axisKind: "angular-velocity",
  })),
  {
    id: "barometer-temperature",
    label: "Temperature",
    group: "Barometer",
    stream: "baro",
    traceName: "T",
    axisKind: "temperature",
  },
  {
    id: "barometer-pressure",
    label: "Pressure",
    group: "Barometer",
    stream: "baro",
    traceName: "P",
    axisKind: "pressure",
  },
  {
    id: "filtered-altitude",
    label: "Filtered altitude",
    group: "Barometer",
    stream: "filteredDataInfo",
    traceName: "filteredAltitudeAGL",
    axisKind: "altitude",
  },
  {
    id: "battery-voltage",
    label: "Battery voltage",
    group: "Power",
    stream: "voltageInfo",
    traceName: "voltage",
    axisKind: "voltage",
  },
];

const signalsById = new Map(PLOT_SIGNAL_DEFINITIONS.map((s) => [s.id, s]));

export function createDefaultUserPlotDefinitions() {
  return [
    {
      id: "state-altitude-speed",
      title: "State Estimation: Altitude + Speed",
      signalIds: ["estimated-altitude", "estimated-velocity"],
    },
    {
      id: "imu-acceleration",
      title: "IMU: Acceleration",
      signalIds: [
        "imu-acceleration-x",
        "imu-acceleration-y",
        "imu-acceleration-z",
      ],
    },
    {
      id: "barometer-data",
      title: "Barometer: Pressure + Temperature",
      signalIds: ["barometer-pressure", "barometer-temperature"],
    },
  ];
}

function selectedSignals(definition) {
  return definition.signalIds.map((id) => signalsById.get(id)).filter(Boolean);
}

export function getUserPlotTitle(definition) {
  return (
    definition.title.trim() ||
    selectedSignals(definition)
      .map((s) => s.label)
      .join(" + ") ||
    "Custom plot"
  );
}

export function canAddSignalToUserPlot(definition, signalId) {
  const signal = signalsById.get(signalId);
  if (!signal || definition.signalIds.includes(signalId)) return false;
  const axes = new Set(selectedSignals(definition).map((s) => s.axisKind));
  return axes.add(signal.axisKind).size <= 2;
}

function hasValues(log, signal) {
  return log[signal.stream]?.some((row) =>
    Number.isFinite(row[signal.traceName]),
  );
}

export function userPlotHasData(log, definition) {
  return selectedSignals(definition).some((signal) => hasValues(log, signal));
}

function unit(kind, units) {
  if (kind === "voltage") return "V";
  if (kind === "angular-velocity") return "deg/s";
  if (kind === "pressure" && units === "metric") return "hPa";
  return getUnitLabel(kind, units);
}

function displayValue(value, kind, units) {
  if (!Number.isFinite(value)) return null;
  if (kind === "voltage" || kind === "angular-velocity") return value;
  // Logs store Pa. The shared imperial converter expects kPa, while Flights shows hPa.
  if (kind === "pressure") {
    if (units === "metric") return value / 100;
    value /= 1000;
  }
  return units === "imperial" ? getDisplayValue(value, kind) : value;
}

export function buildFlightSummary(log, units = "metric") {
  // Events can have delayed actions. Use the earliest matching timestamp,
  // falling back to the phase change when no action was logged.
  const events = [...(log.eventInfo ?? [])].sort((a, b) => a.ts - b.ts);
  function transition(event, state, after = -Infinity) {
    return (
      events.find((row) => row.event === event && row.ts >= after)?.ts ??
      log.flightStates?.find((row) => row.state === state && row.ts >= after)
        ?.ts
    );
  }
  const liftoff = transition(2, 3);
  const burnout = transition(3, 4, liftoff);
  const touchdown = transition(6, 7, liftoff);
  let apogee = -Infinity;
  let velocity = -Infinity;
  let acceleration = -Infinity;
  // Use every state estimate, independent of visible traces and zoom.
  for (const row of log.flightInfo ?? []) {
    if (Number.isFinite(row.height)) apogee = Math.max(apogee, row.height);
    if (Number.isFinite(row.velocity))
      velocity = Math.max(velocity, row.velocity);
    if (
      row.ts >= liftoff &&
      row.ts <= burnout &&
      row.acceleration > 0 &&
      Number.isFinite(row.acceleration)
    ) {
      acceleration = Math.max(acceleration, row.acceleration);
    }
  }

  function metric(label, value, kind, title) {
    const time = kind === "time";
    const decimals = time ? 2 : 1;
    const number = time ? value : displayValue(value, kind, units);
    if (!Number.isFinite(number)) return { label, value: "—", title };
    return {
      label,
      title,
      value: number.toLocaleString("en-US", {
        minimumFractionDigits: decimals,
        maximumFractionDigits: decimals,
      }),
      unit: time ? "s" : unit(kind, units),
    };
  }
  return [
    metric(
      "Apogee",
      apogee,
      "altitude",
      "Highest estimated altitude above launch",
    ),
    metric(
      "Max velocity",
      velocity,
      "velocity",
      "Highest estimated vertical velocity",
    ),
    metric(
      "Peak boost acceleration",
      acceleration,
      "acceleration",
      "Highest positive estimated acceleration from liftoff to burnout",
    ),
    metric(
      "Flight time",
      touchdown - liftoff,
      "time",
      "Elapsed time from liftoff to touchdown",
    ),
  ];
}

const DISPLAY_POINT_BUDGET = 2000;

// Sample the original rows at each zoom level. Keep a neighbour beyond each
// edge so the trace meets the edge of the plot even between sample times.
function displayRows(rows, key, [start, end], eventTimes) {
  let first = 0;
  let last = rows.length - 1;
  for (let i = 0; i < rows.length; i++) {
    const time = rows[i].ts;
    if (i && time < rows[i - 1].ts) return rows;
    if (time < start) first = i;
    if (time > end && i < last) last = i;
  }
  const count = last - first + 1;
  if (count <= DISPLAY_POINT_BUDGET) return rows.slice(first, last + 1);
  const sampled = [];
  // Allow room for first, minimum, maximum, last and gap boundaries.
  // Always keep both sides of gaps and events, even if we exceed the budget.
  const size = Math.ceil(count / Math.floor(DISPLAY_POINT_BUDGET / 6));
  let eventIndex = 0;
  for (let from = first; from <= last; from += size) {
    const to = Math.min(from + size - 1, last);
    let min = from;
    let max = from;
    const indices = new Set([from, to]);
    for (let i = from; i <= to; i++) {
      const value = rows[i][key];
      while (eventTimes[eventIndex] <= rows[i].ts) {
        indices.add(i);
        if (i > from) indices.add(i - 1);
        eventIndex++;
      }
      if (
        i > from &&
        Number.isFinite(value) !== Number.isFinite(rows[i - 1][key])
      ) {
        indices.add(i - 1).add(i);
      }
      if (!Number.isFinite(value)) continue;
      if (!Number.isFinite(rows[min][key]) || value < rows[min][key]) min = i;
      if (!Number.isFinite(rows[max][key]) || value > rows[max][key]) max = i;
    }
    indices.add(min).add(max);
    for (const i of [...indices].sort((a, b) => a - b)) sampled.push(rows[i]);
  }
  return sampled;
}

function plotTheme(palette, events) {
  return {
    background: palette.surface,
    text: palette.text,
    muted: palette.muted,
    grid: palette.border,
    zero: palette.borderStrong,
    events,
    traces: [palette.accentText, palette.blue, palette.green],
    bands: [palette.surfaceRaised, palette.surfaceSoft],
    bars: [palette.surfaceSoft, palette.border],
  };
}

// Keep the dotted event markers distinct from the signal traces.
const themes = {
  dark: plotTheme(palettes.dark, {
    2: "#ff958d",
    3: "#f5c46c",
    4: "#cba5ff",
    5: "#65dcec",
  }),
  light: plotTheme(palettes.light, {
    2: "#b33d37",
    3: "#9b6212",
    4: "#7441b2",
    5: "#006f81",
  }),
};

const phaseNames = [
  null,
  "Calibrating",
  "Ready",
  "Thrust",
  "Coast",
  "Drogue",
  "Main",
  "Touchdown",
];
const eventNames = [
  "Movement detected",
  "Ready",
  "Liftoff",
  "Burnout",
  "Apogee",
  "Main deployment",
  "Touchdown",
  "Custom event 1",
  "Custom event 2",
];
const barHeight = 0.09;

function phaseOverlay(log, [start, end], width, colors) {
  const states = [...(log.flightStates ?? [])].sort((a, b) => a.ts - b.ts);
  if (!states.length || log.firstTs < states[0].ts) {
    states.unshift({
      ts: log.firstTs,
      name: states.length ? "Preflight" : "Recorded flight",
    });
  }
  const duration = end - start;
  const zoomed = duration <= Math.min(120, (log.lastTs - log.firstTs) * 0.35);
  const shapes = [];
  const annotations = [];
  let shortLabels = 0;
  for (const [i, phase] of states.entries()) {
    const x0 = phase.ts;
    const x1 = states[i + 1]?.ts ?? log.lastTs;
    const left = Math.max(start, x0);
    const right = Math.min(end, x1);
    if (!(right > left)) continue;
    const shade = (phase.state ?? 0) % 2;
    const rect = {
      type: "rect",
      xref: "x",
      yref: "paper",
      x0,
      x1,
      layer: "below",
      line: { width: 0 },
    };
    shapes.push(
      { ...rect, y0: barHeight, y1: 1, fillcolor: colors.bands[shade] },
      { ...rect, y0: 0, y1: barHeight, fillcolor: colors.bars[shade] },
    );
    const text = (
      phase.name ??
      phaseNames[phase.state] ??
      `State ${phase.state}`
    ).toUpperCase();
    const x = (left + right) / 2;
    const label = {
      text,
      x,
      xref: "x",
      yref: "paper",
      font: { color: colors.text, size: 10 },
    };
    const labelWidth = text.length * 7 + 10;
    if (((right - left) * width) / duration >= labelWidth) {
      annotations.push({
        ...label,
        y: barHeight / 2,
        xanchor: "center",
        yanchor: "middle",
        showarrow: false,
      });
    } else if (zoomed) {
      const position = ((x - start) * width) / duration;
      annotations.push({
        ...label,
        y: barHeight,
        showarrow: true,
        arrowhead: 0,
        arrowcolor: colors.muted,
        ax:
          Math.max(labelWidth / 2, Math.min(width - labelWidth / 2, position)) -
          position,
        ay: -18 - 24 * (shortLabels++ % 3),
        bgcolor: colors.background,
        borderpad: 3,
      });
    }
  }
  return { shapes, annotations };
}

function eventDescription({ event, action, argument }) {
  const name = eventNames[event] ?? `Event ${event}`;
  if (!action) return name;
  const setting = EVENT_SETTINGS[action];
  if (!setting) return `${name} · Action ${action} (${argument})`;
  const value =
    setting.type === "SELECT"
      ? (setting.args.find((item) => item.value === argument)?.text ?? argument)
      : `${argument}${setting.unit}`;
  return `${name} · ${setting.name} ${value}`;
}

function addEvents(log, range, colors, shapes, data) {
  // Combine simultaneous actions into one hover target. A later action for
  // the same event still gets its own marker at its actual timestamp.
  const events = new Map();
  for (const row of log.eventInfo ?? []) {
    if (row.ts < range[0] || row.ts > range[1]) continue;
    if (!events.has(row.ts)) {
      events.set(row.ts, []);
      shapes.push({
        type: "line",
        xref: "x",
        yref: "paper",
        x0: row.ts,
        x1: row.ts,
        y0: barHeight,
        y1: 1,
        line: {
          color: colors.events[row.event] ?? colors.muted,
          width: 1.5,
          dash: "dot",
        },
      });
    }
    events.get(row.ts).push(eventDescription(row));
  }
  // Lines use paper coordinates. Only the invisible hover points need a
  // sample, which may be on the secondary axis when zoomed into a gap.
  if (!events.size) return;
  for (const trace of data) {
    const y = trace.y.find(Number.isFinite);
    if (y === undefined) continue;
    data.push({
      name: "Events",
      type: "scatter",
      mode: "markers",
      showlegend: false,
      x: [...events.keys()],
      yaxis: trace.yaxis,
      y: Array(events.size).fill(y),
      marker: { opacity: 0 },
      text: [...events.values()].map((lines) => lines.join("<br>")),
      hovertemplate: "%{text}<br>%{x:.3f} s<extra></extra>",
    });
    break;
  }
}

// Plotly cannot draw a line through a single point between gaps. Mark only
// those points, leaving continuous sections as lines even in sparse logs.
function traceStyle(y, color, index) {
  if (!y.some((value, i) => value != null && y[i - 1] != null)) {
    return { mode: "markers", marker: { color, size: 7 } };
  }
  const line = {
    color,
    width: 1.6,
    dash: index < 3 ? "solid" : index < 6 ? "dash" : "dot",
  };
  const isolated = (value, i) =>
    value != null && y[i - 1] == null && y[i + 1] == null;
  if (!y.some(isolated)) return { mode: "lines", line };
  return {
    mode: "lines+markers",
    line,
    marker: { color, size: y.map((value, i) => (isolated(value, i) ? 7 : 0)) },
  };
}

export function buildUserPlot(
  log,
  definition,
  units = "metric",
  theme = "light",
  visibleRange = [log.firstTs, log.lastTs],
  plotWidth = 900,
) {
  const colors = themes[theme];
  const signals = selectedSignals(definition).filter((s) => hasValues(log, s));
  const [primary, secondary] = new Set(signals.map((s) => s.axisKind));
  const eventTimes = (log.eventInfo ?? [])
    .map((event) => event.ts)
    .sort((a, b) => a - b);
  const data = signals.map(
    ({ id, label, stream, traceName, axisKind }, index) => {
      const rows = displayRows(
        log[stream],
        traceName,
        visibleRange,
        eventTimes,
      );
      const color = colors.traces[index % colors.traces.length];
      const y = rows.map((row) =>
        displayValue(row[traceName], axisKind, units),
      );
      return {
        type: "scatter",
        ...traceStyle(y, color, index),
        uid: id,
        name: label,
        yaxis: axisKind === primary ? "y" : "y2",
        x: rows.map((row) => row.ts),
        y,
        hovertemplate: `<b>${label}</b><br>%{y:.2f} ${unit(axisKind, units)}<extra></extra>`,
      };
    },
  );
  const compact = plotWidth <= 520;
  // Keep event markers vertically aligned across single- and dual-axis plots.
  const side = compact ? 54 : 72;
  const width = Math.max(1, plotWidth - 2 * side);
  const columns = Math.max(1, Math.floor(width / 165));
  const legendRows =
    signals.length > 1 ? Math.ceil(signals.length / columns) : 0;
  const { shapes, annotations } = phaseOverlay(
    log,
    visibleRange,
    width,
    colors,
  );
  addEvents(log, visibleRange, colors, shapes, data);
  const fullTitle = getUserPlotTitle(definition);
  const titleLimit = Math.max(
    8,
    Math.floor((plotWidth - 24) / (compact ? 8 : 9)),
  );
  const title = (
    fullTitle.length > titleLimit
      ? fullTitle.slice(0, titleLimit - 1) + "…"
      : fullTitle
  )
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;");
  // Put the title below the hover toolbar if they cannot share a row.
  const titlePad = fullTitle.length * 9 + 270 > plotWidth ? 26 : 0;
  function axis(kind) {
    const name =
      kind === "angular-velocity"
        ? "Angular velocity"
        : kind[0].toUpperCase() + kind.slice(1);
    return {
      title: { text: `${name} [${unit(kind, units)}]`, standoff: 8 },
      zerolinecolor: colors.zero,
      // Let each scale choose round intervals, even when its peer has a different unit.
      tickmode: "auto",
      separatethousands: true,
      automargin: true,
    };
  }
  return {
    data,
    layout: {
      title: {
        text: title,
        x: 0.02,
        xanchor: "left",
        y: 0.98,
        yanchor: "top",
        pad: { t: titlePad },
        font: { size: compact ? 14 : 16 },
      },
      autosize: true,
      margin: { l: side, r: side, b: 58, t: 48 + titlePad + legendRows * 24 },
      xaxis: {
        title: { text: "Mission time [s]" },
        anchor: "free",
        position: 0,
        range:
          visibleRange[0] === visibleRange[1]
            ? [visibleRange[0] - 0.5, visibleRange[1] + 0.5]
            : [...visibleRange],
        gridcolor: colors.grid,
        zerolinecolor: colors.zero,
        hoverformat: ",.3f",
        tickformat: ",.3~f",
        automargin: true,
      },
      ...(primary && {
        yaxis: {
          ...axis(primary),
          domain: [barHeight, 1],
          gridcolor: colors.grid,
        },
      }),
      ...(secondary && {
        yaxis2: {
          ...axis(secondary),
          overlaying: "y",
          side: "right",
          showgrid: false,
        },
      }),
      shapes,
      annotations,
      paper_bgcolor: colors.background,
      plot_bgcolor: colors.background,
      font: {
        family: "Inter Variable, Inter, Arial, sans-serif",
        color: colors.text,
      },
      hovermode: "x unified",
      hoverlabel: {
        bgcolor: colors.background,
        bordercolor: colors.muted,
        font: { color: colors.text },
      },
      showlegend: signals.length > 1,
      ...(legendRows > 0 && {
        legend: {
          orientation: "h",
          y: 1.02,
          yanchor: "bottom",
          x: compact ? 0 : 1,
          xanchor: compact ? "left" : "right",
          ...(compact && {
            entrywidth: 1 / columns,
            entrywidthmode: "fraction",
            font: { size: 11 },
          }),
        },
      }),
    },
    config: {
      responsive: false,
      displaylogo: false,
      showSendToCloud: false,
      scrollZoom: true,
      // A plot first displayed mid-zoom has a partial initial range.
      doubleClick: "autosize",
      modeBarButtonsToRemove: ["lasso2d", "select2d", "resetScale2d"],
    },
  };
}
