<template>
  <span class="match-preview">
    <span v-if="snippet.section" class="match-section">{{
      snippet.section
    }}</span>
    <span class="match-context"
      >{{ snippet.before }}<mark>{{ snippet.match }}</mark
      >{{ snippet.after }}</span
    >
  </span>
</template>

<script setup>
defineProps({ snippet: { type: Object, required: true } });
</script>

<style scoped>
.match-preview {
  display: grid;
  gap: 2px;
  min-width: 0;
  line-height: 1.4;
  font-size: 14px;
  text-align: start;
}

.match-section {
  font-size: 12px;
  font-weight: 600;
  color: rgb(var(--v-theme-muted));
  overflow: hidden;
  white-space: nowrap;
  text-overflow: ellipsis;
}

.match-context {
  display: -webkit-box;
  -webkit-line-clamp: 2;
  -webkit-box-orient: vertical;
  overflow: hidden;
  overflow-wrap: anywhere;
}

mark {
  border-radius: 2px;
  background: rgba(var(--v-accent-soft));
  color: rgb(var(--v-theme-accent-text));
  font-weight: 600;
}
</style>
