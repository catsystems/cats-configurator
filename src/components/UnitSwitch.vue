<template>
  <div class="d-flex align-center ga-4">
    <v-switch
      v-model="useImperialUnitsState"
      class="unit-switch"
      label="Use Imperial Units"
      role="switch"
      color="primary"
      hide-details
      inset
    />
    <v-tooltip location="top">
      <template #activator="{ props }">
        <v-icon color="muted" v-bind="props">
          mdi-information-variant-box-outline
        </v-icon>
      </template>
      <span
        >Vega stores settings in metric units. Imperial settings are rounded to
        the nearest whole metric unit when saved.</span
      >
    </v-tooltip>
  </div>
</template>

<script>
import { mapActions, mapState } from "pinia";
import { useAppStore } from "@/store";

export default {
  name: "UnitSwitch",
  computed: {
    ...mapState(useAppStore, ["useImperialUnits"]),
    useImperialUnitsState: {
      get() {
        return this.useImperialUnits;
      },
      set() {
        this.toggleUnitSystem();
      },
    },
  },
  methods: {
    ...mapActions(useAppStore, ["toggleUnitSystem"]),
  },
};
</script>
