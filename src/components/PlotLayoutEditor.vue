<template>
  <div class="plot-editor mb-4">
    <div class="d-flex align-center justify-space-between flex-wrap ga-2">
      <v-btn
        v-if="modelValue.length"
        variant="tonal"
        size="small"
        prepend-icon="mdi-tune-variant"
        :append-icon="editing ? 'mdi-chevron-up' : 'mdi-chevron-down'"
        :aria-expanded="editing"
        @click="editing = !editing"
      >
        Customize plots
      </v-btn>
      <strong v-else>No plots selected</strong>
      <slot />
    </div>
    <div v-if="editing || !modelValue.length" class="plot-controls mt-3">
      <p v-if="modelValue.length" class="text-body-medium text-medium-emphasis">
        Combine signals on up to two scales per plot.
      </p>
      <div v-for="(plot, index) in modelValue" :key="plot.id" class="plot-row">
        <v-text-field
          label="Plot title"
          :model-value="plot.title"
          :maxlength="titleLimit"
          variant="outlined"
          hide-details
          @change="edit(plot, { title: $event.target.value })"
          @keydown.enter="finishTitleEdit"
        />
        <v-select
          class="plot-signals"
          label="Signals"
          :model-value="plot.signalIds"
          :items="signalOptions(plot)"
          multiple
          chips
          closable-chips
          variant="outlined"
          hide-details
          @update:model-value="edit(plot, { signalIds: $event })"
        />
        <v-btn
          :aria-label="`Remove plot ${index + 1}`"
          title="Remove plot"
          icon="mdi-delete-outline"
          variant="text"
          color="error"
          size="small"
          @click="update(modelValue.filter((item) => item.id !== plot.id))"
        />
      </div>
      <div class="d-flex align-center flex-wrap ga-2">
        <v-btn
          prepend-icon="mdi-plus"
          variant="outlined"
          size="small"
          :disabled="modelValue.length >= plotLimit"
          @click="add"
        >
          Add plot
        </v-btn>
        <v-btn variant="text" size="small" @click="reset">Reset plots</v-btn>
      </div>
    </div>
    <p v-if="saveFailed" role="status" class="mt-2 text-error">
      This plot layout couldn't be saved on this computer.
    </p>
  </div>
</template>

<script>
import {
  PLOT_SIGNAL_DEFINITIONS,
  canAddSignalToUserPlot,
  createDefaultUserPlotDefinitions,
} from "@/modules/flightPlotModel.js";
import {
  MAX_PLOTS,
  MAX_TITLE_LENGTH,
  savePlotLayout,
} from "@/modules/plotLayout.js";

export default {
  name: "PlotLayoutEditor",
  props: {
    modelValue: { type: Array, required: true },
    flightLog: { type: Object, default: null },
  },
  emits: ["update:modelValue"],
  data() {
    return {
      editing: false,
      saveFailed: false,
      titleLimit: MAX_TITLE_LENGTH,
      plotLimit: MAX_PLOTS,
    };
  },
  methods: {
    finishTitleEdit(event) {
      // WebKit can report the IME confirmation key after compositionend.
      if (event.isComposing || event.keyCode === 229) return;
      event.target.blur();
    },
    signalOptions(plot) {
      const options = [];
      let group;
      for (const signal of PLOT_SIGNAL_DEFINITIONS) {
        if (signal.group !== group) {
          group = signal.group;
          options.push({ type: "subheader", title: group });
        }
        options.push({
          value: signal.id,
          title: signal.label,
          props: {
            disabled:
              !plot.signalIds.includes(signal.id) &&
              !canAddSignalToUserPlot(plot, signal.id),
            subtitle:
              this.flightLog && !this.flightLog[signal.stream]?.length
                ? "Not recorded"
                : undefined,
          },
        });
      }
      return options;
    },
    update(plots) {
      this.saveFailed = !savePlotLayout(plots);
      this.$emit("update:modelValue", plots);
    },
    edit(plot, changes) {
      this.update(
        this.modelValue.map((item) =>
          item.id === plot.id ? { ...item, ...changes } : item,
        ),
      );
    },
    add() {
      this.editing = true;
      this.update([
        ...this.modelValue,
        {
          id: crypto.randomUUID?.() ?? `plot-${Date.now()}`,
          title: "Custom plot",
          signalIds: ["estimated-altitude"],
        },
      ]);
    },
    reset() {
      this.update(createDefaultUserPlotDefinitions());
    },
  },
};
</script>

<style scoped>
.plot-editor {
  container-type: inline-size;
}

.plot-controls {
  display: grid;
  gap: 16px;
}

.plot-row {
  display: grid;
  grid-template-columns: minmax(240px, 1fr) minmax(0, 2fr) auto;
  align-items: center;
  gap: 8px;
}

@container (width < 740px) {
  .plot-row {
    grid-template-columns: minmax(0, 1fr) auto;
  }

  .plot-signals {
    grid-row: 2;
    grid-column: 1 / -1;
  }
}
</style>
