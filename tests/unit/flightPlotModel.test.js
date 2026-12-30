import { describe, expect, it } from "vitest";
import Plotly from "plotly.js-basic-dist-min";
import {
  PLOT_SIGNAL_DEFINITIONS,
  buildFlightSummary,
  buildUserPlot,
  canAddSignalToUserPlot,
  createDefaultUserPlotDefinitions,
  getUserPlotTitle,
  userPlotHasData,
} from "@/modules/flightPlotModel.js";

const [altitude, acceleration, barometer] = createDefaultUserPlotDefinitions();
const log = {
  firstTs: -1,
  lastTs: 100,
  flightInfo: [
    { ts: 0, height: 10, velocity: 5, acceleration: 1 },
    { ts: 1, height: 15, velocity: 3, acceleration: 0 },
  ],
  imu: [{ ts: 0, Ax: 1, Ay: 2, Az: 3, Gx: 4, Gy: 5, Gz: 6 }],
  baro: [{ ts: 0, T: 20, P: 101665 }],
  filteredDataInfo: [{ ts: 0, filteredAltitudeAGL: 10 }],
  voltageInfo: [{ ts: 0, voltage: 3.7 }],
  flightStates: [
    { ts: 0, state: 3 },
    { ts: 0.2, state: 4 },
    { ts: 15, state: 5 },
  ],
  eventInfo: [
    { ts: 0, event: 2, action: 7, argument: 2 },
    { ts: 0, event: 2, action: 1, argument: 200 },
    { ts: 0.2, event: 2, action: 7, argument: 0 },
    { ts: 15, event: 99, action: 89, argument: 123 },
  ],
};

describe("flight summary", () => {
  it("uses the full flight estimates, limits acceleration to boost and excludes preflight time", () => {
    const flight = {
      firstTs: -3,
      lastTs: 60,
      eventInfo: [
        { event: 2, ts: 1 },
        { event: 3, ts: 5 },
        { event: 3, ts: 2 },
      ],
      flightStates: [{ state: 7, ts: 48.29 }],
      flightInfo: [
        { ts: 0, height: 0, velocity: 0, acceleration: 110 },
        { ts: 2, height: 30, velocity: 72.825, acceleration: 91.459 },
        { ts: 4, height: 250, velocity: 40, acceleration: 120 },
        { ts: 8, height: 333.843, velocity: 0, acceleration: -9.81 },
        { ts: 25, height: 100, velocity: -90, acceleration: null },
      ],
    };
    expect(buildFlightSummary(flight)).toMatchObject([
      { label: "Apogee", value: "333.8", unit: "m" },
      { label: "Max velocity", value: "72.8", unit: "m/s" },
      { label: "Peak boost acceleration", value: "91.5", unit: "m/s²" },
      { label: "Flight time", value: "47.29", unit: "s" },
    ]);
    expect(buildFlightSummary(flight, "imperial")).toMatchObject([
      { value: "1,095.3", unit: "ft" },
      { value: "238.9", unit: "ft/s" },
      { value: "300.1", unit: "ft/s²" },
      { value: "47.29", unit: "s" },
    ]);
  });

  it("uses phase transitions when event actions are absent", () => {
    const metrics = buildFlightSummary({
      flightStates: [
        { state: 3, ts: 1 },
        { state: 4, ts: 2 },
        { state: 7, ts: 8 },
      ],
      flightInfo: [{ ts: 1.1, acceleration: 15.2 }],
    });
    expect(metrics[2].value).toBe("15.2");
    expect(metrics[3].value).toBe("7.00");
  });

  it("distinguishes zero measurements from missing or nonpositive boost estimates", () => {
    const partial = {
      flightStates: [
        { state: 3, ts: 0 },
        { state: 4, ts: 1 },
      ],
      flightInfo: [{ ts: 0, height: 0, velocity: null, acceleration: -3.435 }],
      imu: [{ ts: 0, Ax: 114.9 }],
    };
    expect(buildFlightSummary(partial).map((metric) => metric.value)).toEqual([
      "0.0",
      "—",
      "—",
      "—",
    ]);
    expect(buildFlightSummary({}).every((metric) => metric.value === "—")).toBe(
      true,
    );
  });
});

describe("flight plot model", () => {
  it("accepts multiple signals on at most two scales", () => {
    expect(PLOT_SIGNAL_DEFINITIONS).toHaveLength(13);
    expect(canAddSignalToUserPlot(altitude, "filtered-altitude")).toBe(true);
    expect(canAddSignalToUserPlot(altitude, "estimated-velocity")).toBe(false);
    expect(canAddSignalToUserPlot(altitude, "battery-voltage")).toBe(false);
    expect(canAddSignalToUserPlot(acceleration, "estimated-acceleration")).toBe(
      true,
    );
    expect(canAddSignalToUserPlot(acceleration, "unknown")).toBe(false);
    expect(
      getUserPlotTitle({ title: " ", signalIds: ["battery-voltage"] }),
    ).toBe("Battery voltage");
  });

  it("generates valid Plotly Basic layouts for full, compact, and zoomed views", () => {
    for (const definition of createDefaultUserPlotDefinitions()) {
      for (const chart of [
        buildUserPlot(log, definition),
        buildUserPlot(log, definition, "imperial", "dark", [-1, 10], 360),
      ]) {
        expect(Plotly.validate(chart.data, chart.layout)).toBeUndefined();
        expect(chart.config.showSendToCloud).toBe(false);
      }
    }
  });

  it("converts raw Pa to hPa or psi without changing the original log", () => {
    const metric = buildUserPlot(log, barometer);
    const imperial = buildUserPlot(log, barometer, "imperial", "dark");
    expect(metric.layout.yaxis.title.text).toBe("Pressure [hPa]");
    expect(metric.data[0].y[0]).toBeCloseTo(1016.65);
    expect(imperial.layout.yaxis.title.text).toBe("Pressure [psi]");
    expect(imperial.data[0].y[0]).toBeCloseTo(14.74526, 5);
    expect(imperial.layout.yaxis2.title.text).toBe("Temperature [°F]");
    expect(imperial.data[1]).toMatchObject({ yaxis: "y2", y: [68] });
    expect(log.baro[0].P).toBe(101665);
  });

  it("skips missing streams and keeps a lone sample visible", () => {
    const single = {
      firstTs: 2,
      lastTs: 2,
      flightInfo: [{ ts: 2, velocity: 0 }],
    };
    expect(userPlotHasData(single, acceleration)).toBe(false);
    expect(userPlotHasData(single, altitude)).toBe(true);
    const { data, layout } = buildUserPlot(single, altitude);
    expect(data).toHaveLength(1);
    expect(data[0]).toMatchObject({ mode: "markers", yaxis: "y", y: [0] });
    expect(layout.yaxis.title.text).toBe("Velocity [m/s]");
    expect(layout.yaxis2).toBeUndefined();
    expect(layout.xaxis.range).toEqual([1.5, 2.5]);
  });

  it("preserves gaps and marks isolated values among continuous samples", () => {
    const heights = [0, null, 2, 3, NaN, 5, null, 7];
    const partial = {
      firstTs: 0,
      lastTs: 7,
      flightInfo: heights.map((height, ts) => ({ ts, height })),
    };
    const { data, layout } = buildUserPlot(partial, altitude);
    expect(data[0]).toMatchObject({
      mode: "lines+markers",
      y: [0, null, 2, 3, null, 5, null, 7],
      marker: { size: [7, 0, 0, 0, 0, 7, 0, 7] },
    });
    expect(Plotly.validate(data, layout)).toBeUndefined();
    const detail = buildUserPlot(
      partial,
      altitude,
      "metric",
      "dark",
      [4.5, 5.5],
    );
    expect(detail.data[0]).toMatchObject({
      mode: "markers",
      y: [null, 5, null],
    });
  });

  it("keeps event lines and uses the available axis for hover when zooming into gaps", () => {
    const partial = {
      firstTs: 0,
      lastTs: 10,
      flightInfo: Array.from({ length: 11 }, (_, ts) => ({
        ts,
        height: ts > 1 && ts < 9 ? null : ts * 10,
        velocity: 40 - ts,
      })),
      eventInfo: [{ ts: 5, event: 3 }],
    };
    for (const [signalIds, axis] of [
      [altitude.signalIds, "y2"],
      [[...altitude.signalIds].reverse(), "y"],
      [["estimated-altitude"], null],
    ]) {
      const { data, layout } = buildUserPlot(
        partial,
        { ...altitude, signalIds },
        "metric",
        "light",
        [4, 6],
      );
      expect(layout.shapes).toContainEqual(
        expect.objectContaining({ type: "line", x0: 5, x1: 5 }),
      );
      const events = data.find((trace) => trace.name === "Events");
      if (axis) {
        expect(Plotly.validate(data, layout)).toBeUndefined();
        expect(events).toMatchObject({
          x: [5],
          y: [37],
          yaxis: axis,
          text: ["Burnout"],
        });
      } else {
        expect(events).toBeUndefined();
      }
    }
  });

  it("keeps every action and time, including unknown event IDs", () => {
    const { data, layout } = buildUserPlot(log, altitude);
    expect(
      layout.shapes.filter((s) => s.line.dash === "dot").map((s) => s.x0),
    ).toEqual([0, 0.2, 15]);
    expect(data.at(-1)).toMatchObject({
      x: [0, 0.2, 15],
      showlegend: false,
      text: [
        "Liftoff · Recorder LOG<br>Liftoff · Delay 200ms",
        "Liftoff · Recorder OFF",
        "Event 99 · Action 89 (123)",
      ],
    });
  });

  it("adapts short phase labels and colors on zoom without sharing mutable ranges", () => {
    const full = buildUserPlot(log, altitude);
    expect(full.layout.paper_bgcolor).toBe("#ffffff");
    expect(full.layout.font.color).toBe("#1b1d20");
    expect(full.data[0].line.color).toBe("#9a4d00");
    expect(full.layout.annotations.map((a) => a.text)).not.toContain("THRUST");
    const range = [0, 10];
    const { layout } = buildUserPlot(
      log,
      altitude,
      "metric",
      "dark",
      range,
      400,
    );
    expect(layout.xaxis.range).not.toBe(range);
    expect(layout.plot_bgcolor).toBe("#111214");
    expect(layout.font.color).toBe("#f5f5f4");
    expect(layout.shapes[0]).toMatchObject({
      type: "rect",
      fillcolor: "#1c1e22",
    });
    expect(layout.annotations[0]).toMatchObject({
      text: "THRUST",
      showarrow: true,
    });
    expect(layout.legend.entrywidthmode).toBe("fraction");
  });

  it("samples peaks, gaps and event neighbours and restores detail when zooming", () => {
    const flightInfo = Array.from({ length: 10000 }, (_, ts) => ({
      ts,
      height: ts,
    }));
    flightInfo[155].height = -100;
    flightInfo[156].height = 12000;
    flightInfo[998].height = null;
    const long = {
      firstTs: 0,
      lastTs: 9999,
      flightInfo,
      eventInfo: [{ ts: 435, event: 4 }],
    };
    const overview = buildUserPlot(long, altitude).data[0];
    expect(overview.x.length).toBeLessThanOrEqual(2000);
    expect(overview.x).toEqual(
      expect.arrayContaining([0, 435, 997, 998, 999, 9999]),
    );
    expect(overview.y).toEqual(expect.arrayContaining([-100, 12000, null]));
    const detail = buildUserPlot(long, altitude, "metric", "light", [995, 1000])
      .data[0];
    expect(detail.y).toEqual([994, 995, 996, 997, null, 999, 1000, 1001]);
    expect(flightInfo).toHaveLength(10000);
    expect(buildUserPlot(long, altitude).data[0].x).toEqual(overview.x);
  });
});
