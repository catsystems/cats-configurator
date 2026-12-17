import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { flushPromises } from "@vue/test-utils";
import Plotly from "plotly.js-basic-dist-min";
import { createDefaultUserPlotDefinitions } from "@/modules/flightPlotModel.js";
import { createPlotViewer } from "@/modules/plots.js";

function flightLogFixture() {
  const samples = Array.from({ length: 3001 }, (_, i) => ({
    ts: i / 100,
    height: i === 1481 ? 100 : i / 100,
    velocity: 20,
  }));
  return {
    firstTs: 0,
    lastTs: 30,
    flightStates: [{ ts: 0, state: 2 }],
    flightInfo: samples,
    imu: [{ ts: 1, Ax: 1, Ay: 2, Az: 3 }],
    baro: [{ ts: 1, T: 20, P: 101665 }],
  };
}

describe("flight-log viewer with Plotly Basic", () => {
  let container, viewer, log, options;
  beforeEach(() => {
    container = document.createElement("div");
    Object.defineProperty(container, "clientWidth", { value: 1000 });
    document.body.append(container);
    log = flightLogFixture();
    options = {
      units: "metric",
      theme: "light",
      definitions: createDefaultUserPlotDefinitions(),
    };
    viewer = createPlotViewer(container, log);
  });
  afterEach(() => {
    viewer.destroy();
    container.remove();
  });

  it("shares zoom, re-samples original data and retains the range across theme and unit changes", async () => {
    viewer.update(options);
    const [height, imu, baro] = container.children;
    await flushPromises();
    await vi.waitFor(() =>
      expect(baro._fullLayout?.yaxis.title.text).toBe("Pressure [hPa]"),
    );
    expect(height._fullLayout.yaxis2.title.text).toBe("Velocity [m/s]");
    expect(imu._fullLayout.xaxis._length).toBe(
      height._fullLayout.xaxis._length,
    );
    expect(baro.data[0].y[0]).toBe(1016.65);
    expect(height.data[0].y.length).toBeLessThan(2000);
    expect(height.data[0].y).toContain(100);
    expect(height._context.showSendToCloud).toBe(false);
    await Plotly.relayout(height, {
      "xaxis.range[0]": 14,
      "xaxis.range[1]": 15,
      "yaxis.range": [10, 101],
    });
    await vi.waitFor(() =>
      expect(imu._fullLayout.xaxis.range).toEqual([14, 15]),
    );
    expect(height.data[0].x).toContain(14.81);
    expect(height.data[0].x.length).toBe(103);
    expect(height._fullLayout.yaxis.range).toEqual([10, 101]);
    await Plotly.relayout(imu, { "xaxis.range": [0, 5] });
    await vi.waitFor(() =>
      expect(height._fullLayout.yaxis.autorange).toBe(true),
    );
    expect(height._fullLayout.xaxis.range).toEqual([0, 5]);
    await Plotly.relayout(imu, { "xaxis.range": [14, 15] });
    viewer.update({ ...options, theme: "dark", units: "imperial" });
    await vi.waitFor(() =>
      expect(height._fullLayout.paper_bgcolor).toBe("#111214"),
    );
    expect(height._fullLayout.xaxis.range).toEqual([14, 15]);
    expect(Math.max(...height.data[0].y)).toBeCloseTo(328.084);
    expect(baro.data[0].y[0]).toBeCloseTo(14.74526, 5);
    expect(log.flightInfo[1481].height).toBe(100);
    await Plotly.relayout(imu, { "xaxis.autorange": true });
    await vi.waitFor(() =>
      expect(height._fullLayout.xaxis.range).toEqual([0, 30]),
    );
    expect(height.data[0].x.at(-1)).toBe(30);
  });

  it("shows isolated samples and resets to the full log span across streams", async () => {
    viewer.destroy();
    viewer = createPlotViewer(container, {
      firstTs: -1,
      lastTs: 3,
      flightStates: [{ ts: 0, state: 3 }],
      flightInfo: [
        { ts: -1, height: null },
        { ts: 1, height: 4 },
        { ts: 2, height: null },
      ],
      eventInfo: [{ ts: 3, event: 4 }],
    });
    viewer.update({ ...options, definitions: options.definitions.slice(0, 1) });
    const chart = container.firstChild;
    await flushPromises();
    expect(chart.querySelector(".traceestimated-altitude .point")).toBeTruthy();
    expect(chart._fullLayout.xaxis.range).toEqual([-1, 3]);
    expect(chart.data.at(-1).x).toEqual([3]);
    await Plotly.relayout(chart, { "xaxis.range": [0, 2] });
    await vi.waitFor(() => expect(chart.data).toHaveLength(1));
    viewer.reset();
    await vi.waitFor(() =>
      expect(chart._fullLayout.xaxis.range).toEqual([-1, 3]),
    );
    expect(chart.data.at(-1).x).toEqual([3]);
    const phases = chart.layout.shapes.filter((shape) => shape.type === "rect");
    expect(phases[0].x0).toBe(-1);
    expect(phases.at(-1).x1).toBe(3);
  });

  it("uses independent round ticks and retains precision on small ranges", async () => {
    log.flightInfo = [
      { ts: 0, height: 0, velocity: -31.07 },
      { ts: 2, height: 353.79, velocity: 250.71 },
      { ts: 14, height: 1237.55, velocity: -2.88 },
    ];
    viewer.update({ ...options, definitions: options.definitions.slice(0, 1) });
    const chart = container.firstChild;
    await flushPromises();
    const ticks = () =>
      Array.from(
        chart.querySelectorAll(".y2tick text"),
        (el) => el.textContent,
      );
    expect(ticks()).toEqual(
      expect.arrayContaining(["0", "50", "100", "150", "200", "250"]),
    );
    await Plotly.relayout(chart, { "yaxis2.range": [0, 0.06] });
    expect(ticks()).toContain("0.02");
    expect(chart.data[1].y).toEqual([-31.07, 250.71, -2.88]);
  });

  it("retains existing plots on edits, handles missing signals and restores the default order", async () => {
    const [first, second, third] = options.definitions;
    viewer.update({ ...options, definitions: [second, third] });
    const imu = container.firstChild;
    await vi.waitFor(() => expect(imu._fullLayout).toBeTruthy());
    viewer.update(options);
    expect(container.children[1]).toBe(imu);
    const height = container.children[0];
    viewer.update({
      ...options,
      definitions: [{ ...first, signalIds: ["battery-voltage"] }],
    });
    expect(container.children).toHaveLength(1);
    expect(container.textContent).toContain("No data recorded");
    expect(imu.data).toBeUndefined();
    expect(height.data).toBeUndefined();
    viewer.update({ ...options, definitions: [] });
    expect(container.children).toHaveLength(0);
  });
});
