import { computed, h, ref, watch } from "vue";
import { createVuetify } from "vuetify";
import { aliases, mdi } from "vuetify/iconsets/mdi-svg";
import {
  mdiAlert,
  mdiArrowRight,
  mdiBookOpenPageVariant,
  mdiBugOutline,
  mdiChartLine,
  mdiChatOutline,
  mdiCheckCircle,
  mdiChevronDown,
  mdiChevronRight,
  mdiChevronUp,
  mdiClose,
  mdiCloseCircle,
  mdiCog,
  mdiContentCopy,
  mdiDeleteOutline,
  mdiDockLeft,
  mdiEmailOutline,
  mdiFile,
  mdiForumOutline,
  mdiGithub,
  mdiHeadset,
  mdiHelpCircleOutline,
  mdiInformationVariantBoxOutline,
  mdiKeyboardReturn,
  mdiMagnifyMinusOutline,
  mdiMonitor,
  mdiOpenInNew,
  mdiPin,
  mdiPinOff,
  mdiPlus,
  mdiRefresh,
  mdiReload,
  mdiTuneVariant,
  mdiWeatherNight,
  mdiWeatherSunny,
} from "@mdi/js";
import { palettes } from "@/shared/palette.js";

// Keep the existing template names while bundling only these SVG paths.
const icons = {
  "mdi-alert": mdiAlert,
  "mdi-arrow-right": mdiArrowRight,
  "mdi-book-open-page-variant": mdiBookOpenPageVariant,
  "mdi-bug-outline": mdiBugOutline,
  "mdi-chart-line": mdiChartLine,
  "mdi-chat-outline": mdiChatOutline,
  "mdi-check-circle": mdiCheckCircle,
  "mdi-chevron-down": mdiChevronDown,
  "mdi-chevron-right": mdiChevronRight,
  "mdi-chevron-up": mdiChevronUp,
  "mdi-close": mdiClose,
  "mdi-close-circle": mdiCloseCircle,
  "mdi-cog": mdiCog,
  "mdi-content-copy": mdiContentCopy,
  "mdi-delete-outline": mdiDeleteOutline,
  "mdi-dock-left": mdiDockLeft,
  "mdi-email-outline": mdiEmailOutline,
  "mdi-file": mdiFile,
  "mdi-forum-outline": mdiForumOutline,
  "mdi-github": mdiGithub,
  "mdi-headset": mdiHeadset,
  "mdi-help-circle-outline": mdiHelpCircleOutline,
  "mdi-information-variant-box-outline": mdiInformationVariantBoxOutline,
  "mdi-keyboard-return": mdiKeyboardReturn,
  "mdi-magnify-minus-outline": mdiMagnifyMinusOutline,
  "mdi-monitor": mdiMonitor,
  "mdi-open-in-new": mdiOpenInNew,
  "mdi-pin": mdiPin,
  "mdi-pin-off": mdiPinOff,
  "mdi-plus": mdiPlus,
  "mdi-refresh": mdiRefresh,
  "mdi-reload": mdiReload,
  "mdi-tune-variant": mdiTuneVariant,
  "mdi-weather-night": mdiWeatherNight,
  "mdi-weather-sunny": mdiWeatherSunny,
};

const THEME_KEY = "cats-configurator-theme";
export const themeOptions = [
  { title: "System", value: "system", icon: "mdi-monitor" },
  { title: "Light", value: "light", icon: "mdi-weather-sunny" },
  { title: "Dark", value: "dark", icon: "mdi-weather-night" },
  { title: "Classic", value: "classic", icon: "mdi-dock-left" },
];

function storedTheme() {
  try {
    const saved = window.localStorage.getItem(THEME_KEY);
    return themeOptions.some((option) => option.value === saved)
      ? saved
      : "system";
  } catch {
    return "system";
  }
}

export const themePreference = ref(storedTheme());
// Classic uses the light workspace (including plots) with dark navigation.
export const navigationTheme = computed(() =>
  themePreference.value === "classic" ? "dark" : undefined,
);
const workspaceTheme = computed(() =>
  themePreference.value === "classic" ? "light" : themePreference.value,
);

function appTheme(palette) {
  return {
    colors: {
      background: palette.background,
      "on-background": palette.text,
      surface: palette.surface,
      "on-surface": palette.text,
      "surface-light": palette.surfaceSoft,
      "surface-raised": palette.surfaceRaised,
      muted: palette.muted,
      primary: palette.accent,
      "on-primary": "#17120a",
      "accent-text": palette.accentText,
      error: palette.danger,
      "on-error": palette.surface,
      info: palette.blue,
      success: palette.green,
      warning: palette.warning,
    },
    variables: {
      "accent-soft": palette.accentSoft,
      "border-color": palette.border,
      "border-opacity": 1,
      "high-emphasis-opacity": 1,
    },
  };
}

const vuetify = createVuetify({
  icons: {
    defaultSet: "app",
    aliases,
    sets: {
      app: {
        component: (props) =>
          h(mdi.component, { ...props, icon: icons[props.icon] }),
      },
    },
  },
  display: {
    thresholds: {
      xs: 0,
      sm: 600,
      md: 960,
      lg: 1264,
      xl: 1904,
      xxl: 2560,
    },
  },
  theme: {
    defaultTheme: workspaceTheme.value,
    themes: {
      light: appTheme(palettes.light),
      dark: appTheme(palettes.dark),
    },
  },
  defaults: {
    VBtn: {
      style: "text-transform: capitalize",
    },
    VSelect: {
      density: "compact",
      variant: "solo",
    },
    VTextField: {
      density: "compact",
      variant: "solo",
    },
  },
});

watch(themePreference, (value) => {
  vuetify.theme.change(workspaceTheme.value);
  try {
    window.localStorage.setItem(THEME_KEY, value);
  } catch {
    // The selection still applies for this session if storage is unavailable.
  }
});

export default vuetify;
