import "@fontsource-variable/inter/wght.css";
import "@fontsource-variable/space-grotesk/wght.css";
import "vuetify/styles";
import "@/assets/style/main.scss";
import "@/host.js";
import { createPinia } from "pinia";
import { createApp } from "vue";
import App from "./App.vue";
import vuetify from "./plugins/vuetify.js";
import router from "./router/index.js";

const application = createApp(App);

application.use(createPinia());
application.use(router);
application.use(vuetify);
application.mount("#app");

// Keep the manual and update checks off the startup path.
setTimeout(async () => {
  const { scheduleManualUpdates } = await import("./modules/userManual.js");
  scheduleManualUpdates();
}, 10000);
