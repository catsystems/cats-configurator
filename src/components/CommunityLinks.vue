<template>
  <div class="community-links">
    <div class="link-list">
      <a
        v-for="link in links"
        :key="link.href"
        :href="link.href"
        :aria-label="`${link.label} (opens in browser)`"
        target="_blank"
        rel="noreferrer"
        @click.prevent="open(link.href)"
      >
        <v-icon :icon="link.icon" size="18" />
        {{ link.label }}
        <v-icon icon="mdi-open-in-new" size="14" />
      </a>
      <div class="support-email">
        <a
          :href="`mailto:${email}`"
          :aria-label="`${email} (opens in mail app)`"
          @click.prevent="open($event.currentTarget.href)"
        >
          <v-icon icon="mdi-email-outline" size="18" />
          <span ref="email">{{ email }}</span>
        </a>
        <v-btn
          icon="mdi-content-copy"
          variant="text"
          size="x-small"
          title="Copy support email address"
          aria-label="Copy support email address"
          @click="copyEmail"
        />
      </div>
    </div>
  </div>
</template>

<script>
import { mapActions } from "pinia";
import { CATS_FLIGHTS_HOME_URL } from "@/shared/flights";
import { useAppStore } from "@/store";

export default {
  name: "CommunityLinks",
  data() {
    return {
      email: "info@catsystems.io",
      links: [
        {
          label: "CATS Flights",
          icon: "mdi-chart-line",
          href: CATS_FLIGHTS_HOME_URL,
        },
        {
          label: "Join Discord",
          icon: "mdi-chat-outline",
          href: "https://discord.gg/r7ErmSNvsy",
        },
        {
          label: "View on GitHub",
          icon: "mdi-github",
          href: "https://github.com/catsystems",
        },
        {
          label: "Report an Issue",
          icon: "mdi-bug-outline",
          href: "https://github.com/catsystems/cats-configurator/issues",
        },
        {
          label: "Contact Us",
          icon: "mdi-headset",
          href: "https://catsystems.io/contact",
        },
      ],
    };
  },
  methods: {
    ...mapActions(useAppStore, ["showErrorSnackbar", "showSuccessSnackbar"]),
    async open(url) {
      try {
        await window.cats.app.openExternal(url);
      } catch (error) {
        this.showErrorSnackbar(error.message);
      }
    },
    async copyEmail() {
      try {
        await navigator.clipboard.writeText(this.email);
        this.showSuccessSnackbar("Support email address copied.");
      } catch {
        window.getSelection()?.selectAllChildren(this.$refs.email);
        this.showErrorSnackbar("Copy the selected email address manually.");
      }
    },
  },
};
</script>

<style scoped>
.community-links {
  container-type: inline-size;
}

.link-list {
  display: grid;
  gap: 2px 16px;
}

@container (width >= 480px) {
  .link-list {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }
}

@container (width >= 800px) {
  .link-list {
    grid-template-columns: repeat(3, minmax(0, 1fr));
  }
}

.support-email {
  display: flex;
  align-items: center;
}

.link-list .v-icon:first-child {
  margin-inline-end: 5px;
}

.community-links a {
  display: flex;
  align-items: center;
  gap: 5px;
  padding: 4px 8px;
  min-height: 40px;
  border-radius: 4px;
  color: rgb(var(--v-theme-on-surface));
  text-decoration: none;
  font-weight: 500;
  font-size: 14px;
}

.community-links a .v-icon,
.support-email {
  color: rgb(var(--v-theme-muted));
}

.community-links a:is(:hover, :focus-visible) {
  background: rgb(var(--v-theme-surface-light));
  color: rgb(var(--v-theme-accent-text));
}

.community-links a:is(:hover, :focus-visible) .v-icon {
  color: inherit;
}

.support-email span {
  overflow-wrap: anywhere;
  user-select: all;
}
</style>
