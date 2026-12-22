<script setup lang="ts">
import { priorityLabels, type Priority } from './board'
defineProps<{ value?: Priority | null }>()
</script>
<template>
  <span v-if="value" class="priority" :class="value">{{ priorityLabels[value] }} ���������</span>
</template>
<style scoped>
.priority {
  display: inline-block;
  font-size: 0.73rem;
  font-weight: 650;
  line-height: 1.45;
  color: var(--ink);
  border-radius: 6px;
  padding: 2px 6px;
  margin-block: 3px;
  overflow-wrap: anywhere;
}
.high {
  background: #ffcabb;
}
.medium {
  background: var(--yellow);
}
.low {
  background: var(--blue);
}
</style>
