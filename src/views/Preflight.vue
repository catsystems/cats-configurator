<template>
  <v-container fluid class="preflight-view pa-6">
    <v-card class="mb-4">
      <v-card-title class="d-flex align-center flex-wrap ga-3">
        <span>Preflight Check</span>
        <v-spacer />
        <v-btn color="primary" :loading="loading" @click="runPreflight">
          Run Preflight
        </v-btn>
      </v-card-title>
      <v-card-text>
        <v-alert type="info" variant="tonal">
          This is a read-only check. It simulates the configured event and timer
          sequence without enabling test mode or activating any output. Findings
          are advisory warnings and do not disable Configurator operations.
        </v-alert>
      </v-card-text>
    </v-card>

    <template v-if="report">
      <v-alert
        :type="reportAlertType"
        variant="elevated"
        class="preflight-result mb-4"
      >
        <div class="text-h5 font-weight-bold">{{ report.status }}</div>
        <div>{{ reportMessage }}</div>
        <div class="text-caption mt-1">
          {{ report.board.model || "Connected board" }}
          {{ report.board.firmwareVersion || "" }} ·
          {{ formatDate(report.generatedAt) }}
        </div>
      </v-alert>

      <v-row class="mb-2">
        <v-col cols="12" md="6">
          <v-card color="warning" variant="tonal">
            <v-card-text>
              <div class="text-h4">{{ report.summary.warningCount }}</div>
              <div>Warnings</div>
            </v-card-text>
          </v-card>
        </v-col>
        <v-col cols="12" md="6">
          <v-card color="success" variant="tonal">
            <v-card-text>
              <div class="text-h4">{{ report.summary.readyCount }}</div>
              <div>Ready checks</div>
            </v-card-text>
          </v-card>
        </v-col>
      </v-row>

      <v-row>
        <v-col cols="12" lg="7">
          <v-card height="100%">
            <v-card-title>Preflight Report</v-card-title>
            <v-card-text>
              <v-list class="preflight-checks" lines="three">
                <v-list-item
                  v-for="item in report.checks"
                  :key="item.id"
                  class="preflight-check mb-2"
                  :class="'preflight-check--' + item.status"
                >
                  <template #prepend>
                    <v-icon :color="checkColor(item.status)">
                      {{ checkIcon(item.status) }}
                    </v-icon>
                  </template>
                  <v-list-item-title class="font-weight-medium">
                    {{ item.title }}
                  </v-list-item-title>
                  <v-list-item-subtitle>
                    {{ item.category }} · {{ formatPreflightText(item.detail) }}
                  </v-list-item-subtitle>
                  <template #append>
                    <div class="d-flex align-center flex-wrap ga-2">
                      <v-chip :color="checkColor(item.status)" size="small">
                        {{ item.status }}
                      </v-chip>
                      <v-btn
                        v-if="item.status !== 'ready' && item.review"
                        :to="item.review.route"
                        size="small"
                        variant="text"
                      >
                        {{ item.review.label }}
                      </v-btn>
                    </div>
                  </template>
                </v-list-item>
              </v-list>
            </v-card-text>
          </v-card>
        </v-col>

        <v-col cols="12" lg="5">
          <v-card height="100%">
            <v-card-title>Event &amp; Timer Simulator</v-card-title>
            <v-card-subtitle>
              Flight events and independently triggered timer chains
            </v-card-subtitle>
            <v-card-text class="pt-4">
              <div class="text-subtitle-1 font-weight-medium mb-3">
                Flight Event Sequence
              </div>
              <div class="flight-timeline">
                <div
                  v-for="item in eventTimeline"
                  :key="item.id"
                  class="flight-timeline__entry"
                >
                  <div
                    class="flight-timeline__marker"
                    :class="'flight-timeline__marker--' + item.kind"
                  ></div>
                  <div class="flight-timeline__content">
                    <div class="d-flex align-center ga-2">
                      <strong>{{ item.title }}</strong>
                      <v-chip color="primary" size="x-small" variant="tonal">
                        event
                      </v-chip>
                    </div>
                    <div class="text-caption text-medium-emphasis mb-2">
                      {{ formatPreflightText(item.detail) }}
                    </div>
                    <div
                      v-if="item.settings?.length"
                      class="d-flex flex-wrap ga-1 mb-2"
                    >
                      <v-chip
                        v-for="setting in item.settings"
                        :key="setting"
                        color="info"
                        size="small"
                        variant="tonal"
                      >
                        {{ formatPreflightText(setting) }}
                      </v-chip>
                    </div>
                    <div
                      v-if="item.actions.length"
                      class="d-flex flex-wrap ga-1"
                    >
                      <v-chip
                        v-for="action in item.actions"
                        :key="action"
                        size="small"
                        variant="outlined"
                      >
                        {{ action }}
                      </v-chip>
                    </div>
                    <span v-else class="text-caption text-medium-emphasis">
                      No configured actions
                    </span>
                  </div>
                </div>
              </div>
              <v-divider class="my-5" />
              <div class="text-subtitle-1 font-weight-medium mb-3">
                Timer Chains
              </div>
              <div v-if="timerTimeline.length" class="flight-timeline">
                <div
                  v-for="item in timerTimeline"
                  :key="item.id"
                  class="flight-timeline__entry"
                >
                  <div
                    class="flight-timeline__marker flight-timeline__marker--timer"
                  ></div>
                  <div class="flight-timeline__content">
                    <div class="d-flex align-center ga-2">
                      <strong>{{ item.title }}</strong>
                      <v-chip color="info" size="x-small" variant="tonal">
                        timer
                      </v-chip>
                    </div>
                    <div class="text-caption text-medium-emphasis mb-2">
                      {{ formatPreflightText(item.detail) }}
                    </div>
                    <div class="d-flex flex-wrap ga-1">
                      <v-chip
                        v-for="action in item.actions"
                        :key="action"
                        size="small"
                        variant="outlined"
                      >
                        {{ action }}
                      </v-chip>
                    </div>
                  </div>
                </div>
              </div>
              <v-alert v-else type="info" variant="tonal" density="compact">
                No timers are active.
              </v-alert>
            </v-card-text>
          </v-card>
        </v-col>
      </v-row>
    </template>
  </v-container>
</template>

<script>
import { mapActions, mapState } from "pinia";
import { useAppStore } from "@/store";
import { getDisplayValue } from "@/utils/unitConversions.js";

export default {
  name: "PreflightView",
  data() {
    return {
      loading: false,
    };
  },
  computed: {
    ...mapState(useAppStore, ["preflightReport", "useImperialUnits"]),
    report() {
      return this.preflightReport;
    },
    eventTimeline() {
      return this.report?.timeline.filter(({ kind }) => kind === "event") ?? [];
    },
    timerTimeline() {
      return this.report?.timeline.filter(({ kind }) => kind === "timer") ?? [];
    },
    reportAlertType() {
      return {
        READY: "success",
        WARNING: "warning",
      }[this.report?.status];
    },
    reportMessage() {
      return {
        READY: "All required safety checks passed.",
        WARNING: "Review the warnings before flight.",
      }[this.report?.status];
    },
  },
  mounted() {
    if (!this.report) this.runPreflight();
  },
  methods: {
    ...mapActions(useAppStore, ["setPreflightReport", "showErrorSnackbar"]),
    async runPreflight() {
      this.loading = true;
      try {
        this.setPreflightReport(await window.cats.preflight.run());
      } catch (error) {
        this.showErrorSnackbar(error.message);
      } finally {
        this.loading = false;
      }
    },
    checkColor(status) {
      return {
        ready: "success",
        warning: "warning",
      }[status];
    },
    checkIcon(status) {
      return {
        ready: "mdi-check-circle",
        warning: "mdi-alert",
      }[status];
    },
    formatPreflightText(value) {
      if (!this.useImperialUnits) return value;
      const convert = (number, parameter) =>
        getDisplayValue(number, parameter, {
          numeric: false,
          decimals: 0,
        });
      return String(value)
        .replace(/(-?\d+(?:\.\d+)?)\s*m\/s²/g, (_, number) =>
          convert(number, "acceleration"),
        )
        .replace(/(-?\d+(?:\.\d+)?)\s*m(?![a-zA-Z/²])/g, (_, number) =>
          convert(number, "altitude"),
        );
    },
    formatDate(value) {
      const date = new Date(value);
      return Number.isNaN(date.valueOf()) ? value : date.toLocaleString();
    },
  },
};
</script>

<style scoped>
.preflight-view {
  max-width: 1600px;
}

.preflight-result {
  border-left: 6px solid currentColor;
}

.preflight-check {
  border-left: 4px solid transparent;
  border-radius: 6px;
}

.preflight-checks {
  container-type: inline-size;
}

.preflight-check :deep(.v-list-item-title),
.preflight-check :deep(.v-list-item-subtitle) {
  white-space: normal;
  -webkit-line-clamp: unset;
}

@container (width < 460px) {
  .preflight-check {
    grid-template-areas: "prepend content" ". append";
    grid-template-columns: max-content minmax(0, 1fr);
    row-gap: 6px;
  }
}

.preflight-check--ready {
  border-left-color: rgb(var(--v-theme-success));
}

.preflight-check--warning {
  border-left-color: rgb(var(--v-theme-warning));
}

.flight-timeline {
  position: relative;
  padding-left: 28px;
}

.flight-timeline::before {
  position: absolute;
  top: 10px;
  bottom: 10px;
  left: 8px;
  width: 2px;
  content: "";
  background: rgba(var(--v-theme-on-surface), 0.2);
}

.flight-timeline__entry {
  position: relative;
  padding-bottom: 22px;
}

.flight-timeline__marker {
  position: absolute;
  top: 5px;
  left: -27px;
  z-index: 1;
  width: 16px;
  height: 16px;
  border: 3px solid rgb(var(--v-theme-surface));
  border-radius: 50%;
  background: rgb(var(--v-theme-primary));
}

.flight-timeline__marker--timer {
  background: rgb(var(--v-theme-info));
}

.flight-timeline__content {
  min-width: 0;
}
</style>
