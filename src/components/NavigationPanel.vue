<template>
  <v-navigation-drawer
    id="app-navigation"
    :model-value="modelValue"
    :mobile="compact"
    :retain-focus="compact"
    order="1"
    width="300"
    color="surface"
    :theme="navigationTheme"
    class="navigation-panel pb-4"
    @update:model-value="$emit('update:modelValue', $event)"
  >
    <v-alert
      v-if="!active"
      density="compact"
      variant="tonal"
      type="info"
      class="mx-2 mt-2 text-caption"
    >
      Connect a Vega to use board tools.
    </v-alert>
    <v-alert
      v-if="changedTab"
      class="unsaved-alert mx-2 mt-2 text-caption"
      density="compact"
      variant="tonal"
      type="warning"
    >
      <div class="d-flex justify-space-between align-center">
        <div>Unsaved changes.</div>
        <v-btn size="small" variant="text" @click="discard">discard</v-btn>
      </div>
    </v-alert>
    <v-card variant="flat" color="transparent">
      <v-list density="compact" nav tabindex="-1">
        <v-list-item
          v-for="item in items"
          :key="item.title"
          :to="item.link"
          :title="item.title"
          color="primary"
          :disabled="isItemDisabled(item)"
          :tabindex="isItemDisabled(item) ? -1 : 0"
          @keydown.enter.exact.prevent="enterPage(item)"
        />
        <v-list-item
          class="flights-link"
          tabindex="0"
          :href="flightsUrl"
          target="_blank"
          rel="noreferrer"
          @click.prevent="openFlights"
        >
          <template #title>
            <span>Flights</span>
            <span class="flights-link__arrow" aria-hidden="true">&nearr;</span>
          </template>
        </v-list-item>
        <v-list-item
          v-if="usbSetupAvailable"
          title="Enable CATS USB access"
          :disabled="firmwareBusy"
          :tabindex="firmwareBusy ? -1 : 0"
          @click="$emit('open-usb-access')"
        />
      </v-list>
    </v-card>
    <UnitSwitch class="unit-switch mb-2" />
    <v-select
      v-model="themePreference"
      :items="themeOptions"
      :menu-props="{ offset: 16 }"
      label="Color theme"
      class="theme-select mx-4"
      variant="outlined"
      density="compact"
      hide-details
    >
      <template #selection="{ item }">
        <v-icon :icon="item.icon" size="small" class="mr-2" />
        {{ item.title }}
      </template>
      <template #item="{ props, item }">
        <v-list-item v-bind="props" :prepend-icon="item.icon" />
      </template>
    </v-select>
  </v-navigation-drawer>
</template>

<script>
import { mapActions, mapState } from "pinia";
import { useAppStore } from "@/store";
import {
  navigationTheme,
  themeOptions,
  themePreference,
} from "@/plugins/vuetify.js";
import { getConfigs } from "@/services/configService";
import { getEvents } from "@/services/eventService";
import { getTimers } from "@/services/timerService";
import { getLogData } from "@/services/logService";
import { CATS_FLIGHTS_HOME_URL } from "@/shared/flights";
import UnitSwitch from "./UnitSwitch.vue";

export default {
  name: "NavigationPanel",
  components: {
    UnitSwitch,
  },
  props: {
    compact: Boolean,
    items: {
      type: Array,
      default: () => [],
    },
    modelValue: { type: Boolean, default: null },
    usbSetupAvailable: Boolean,
  },
  emits: ["update:modelValue", "open-usb-access", "enter-page"],
  setup() {
    return { navigationTheme, themeOptions, themePreference };
  },
  data() {
    return {
      flightsUrl: CATS_FLIGHTS_HOME_URL,
    };
  },
  computed: {
    ...mapState(useAppStore, ["active", "changedTab", "firmwareBusy"]),
  },
  methods: {
    ...mapActions(useAppStore, ["showErrorSnackbar"]),
    isItemDisabled(item) {
      return (
        this.firmwareBusy ||
        (item.requiresBoard && !this.active) ||
        (!!this.changedTab && this.$route.path !== item.link)
      );
    },
    enterPage(item) {
      if (!this.isItemDisabled(item)) this.$emit("enter-page", item.link);
    },
    async openFlights() {
      try {
        await window.cats.app.openExternal(this.flightsUrl);
      } catch (error) {
        this.showErrorSnackbar(error.message);
      }
    },
    discard() {
      switch (this.changedTab) {
        case "config":
          getConfigs();
          getLogData();
          break;
        case "events":
          getEvents();
          getTimers();
          break;
        case "logs":
          getLogData();
          break;
      }
    },
  },
};
</script>

<style scoped>
.navigation-panel :deep(.v-navigation-drawer__content) {
  display: flex;
  flex-direction: column;
}

.navigation-panel :deep(.v-navigation-drawer__content > *) {
  flex: 0 0 auto;
}

.navigation-panel :deep(.v-alert__content) {
  font-size: 12px;
  line-height: 20px;
}

.navigation-panel :deep(.v-list-item--active) {
  background: rgba(var(--v-theme-primary), 0.14);
}

.navigation-panel :deep(.v-list-item--active .v-list-item__overlay) {
  opacity: 0;
}

.navigation-panel.v-theme--light {
  border-inline-end-color: #dfded9;
}

.navigation-panel.v-theme--light :deep(.v-list-item--active) {
  background: #fff2e3;
  color: #22252b !important;
  box-shadow: inset 3px 0 #ff880a;
}

.navigation-panel.v-theme--light
  :deep(.v-list-item--active .v-list-item-title) {
  font-weight: 600;
}

.navigation-panel.v-theme--light .unit-switch :deep(.v-icon.text-primary) {
  color: #666c76 !important;
}

.navigation-panel.v-theme--light .unsaved-alert {
  background: #fff5df;
  color: #28282b !important;
}

.navigation-panel.v-theme--light .unsaved-alert :deep(.v-alert__underlay) {
  opacity: 0;
}

.navigation-panel.v-theme--light .unsaved-alert :deep(.v-icon) {
  color: #eb7700;
}

.navigation-panel.v-theme--light .unsaved-alert .v-btn {
  font-weight: 600;
  text-decoration: underline;
  text-underline-offset: 3px;
}

.flights-link__arrow {
  margin-inline-start: 3px;
}

.unit-switch {
  margin-top: auto;
}
</style>
