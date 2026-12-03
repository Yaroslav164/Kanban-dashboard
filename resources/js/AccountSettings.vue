<script setup lang="ts">
import { onMounted, ref } from 'vue'
import { request } from './api'
import type { User } from './board'

interface Profile extends User {
  github_linked: boolean
  has_password: boolean
}

const props = defineProps<{ notice: string; linked: boolean }>()
const emit = defineEmits<{ close: []; saved: [user: User] }>()
const dialog = ref<HTMLDialogElement>()
const profile = ref<Profile>()
const name = ref('')
const error = ref('')
const saved = ref(false)
const busy = ref(false)

async function loadProfile() {
  error.value = ''
  busy.value = true
  try {
    profile.value = await request<Profile>('/api/auth/me')
    name.value = profile.value.name
  } catch {
    error.value = 'Не удалось загрузить настройки аккаунта.'
  } finally {
    busy.value = false
  }
}

onMounted(() => {
  dialog.value?.showModal()
  void loadProfile()
})

async function save() {
  if (busy.value || !name.value.trim()) return
  busy.value = true
  error.value = ''
  saved.value = false
  try {
    profile.value = await request<Profile>('/api/auth/me', 'PATCH', { name: name.value.trim() })
    name.value = profile.value.name
    emit('saved', profile.value)
    saved.value = true
  } catch {
    error.value = 'Не удалось сохранить имя. Попробуйте ещё раз.'
  } finally {
    busy.value = false
  }
}
</script>

<template>
  <dialog ref="dialog" aria-labelledby="account-settings-title" @close="emit('close')">
    <div class="card-quick-dialog-head">
      <h2 id="account-settings-title">Настройки аккаунта</h2>
      <button
        type="button"
        class="secondary"
        aria-label="Закрыть"
        autofocus
        @click="dialog?.close()"
      >
        ×
      </button>
    </div>
    <p v-if="props.notice" :role="props.linked ? 'status' : 'alert'">{{ props.notice }}</p>
    <p v-if="error" class="error" role="alert">{{ error }}</p>
    <p v-if="busy && !profile" role="status">Загрузка…</p>
    <button v-if="error && !profile" type="button" class="secondary" @click="loadProfile">
      Повторить
    </button>
    <template v-if="profile">
      <form class="account-settings-form" @submit.prevent="save">
        <label>Имя<input v-model="name" autocomplete="name" maxlength="255" required /></label>
        <label>Электронная почта<input :value="profile.email" type="email" readonly /></label>
        <div class="actions">
          <button class="primary" :disabled="busy || !name.trim() || name.trim() === profile.name">
            Сохранить имя
          </button>
        </div>
        <p v-if="saved" role="status">Имя сохранено.</p>
      </form>
      <section class="account-login-methods" aria-labelledby="account-login-title">
        <h3 id="account-login-title">Способы входа</h3>
        <p>Пароль {{ profile.has_password ? 'установлен' : 'не установлен' }}</p>
        <p v-if="profile.github_linked">GitHub подключён</p>
        <a v-else class="secondary" href="/auth/github/redirect?intent=link">Привязать GitHub</a>
      </section>
    </template>
  </dialog>
</template>
