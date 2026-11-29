<template>
  <v-container fluid>
    <v-row>
      <v-col>
        <v-card class="home-card">
          <v-card-title>Welcome to the CATS configurator</v-card-title>
          <v-card-text>
            <p>
              Connect your board and get started. <br />
              If you are having issues connecting, please refer to the getting
              started guide in the
              <a
                href="https://catsystems.io/manual#loc-21"
                @click.prevent="openDocumentation"
              >
                CATS User Manual
              </a>
            </p>
          </v-card-text>
        </v-card>
      </v-col>
    </v-row>
    <FlightLogWorkspace />
  </v-container>
</template>

<script>
import FlightLogWorkspace from "@/components/FlightLogWorkspace.vue";

export default {
  name: "Home",
  components: {
    FlightLogWorkspace,
  },
  methods: {
    openDocumentation(event) {
      return window.cats.app.openExternal(event.currentTarget.href);
    },
  },
};
</script>

<style scoped>
.home-card :deep(.v-card-title) {
  min-height: 56px;
  white-space: normal;
}
</style>
