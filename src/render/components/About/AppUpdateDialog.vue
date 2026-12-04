<template>
  <el-dialog
    v-model="AppUpdate.visible"
    :title="I18nT('update.checkForUpdates')"
    width="min(460px, calc(100vw - 32px))"
    :close-on-click-modal="false"
    :show-close="AppUpdate.phase !== 'closing'"
    :close-on-press-escape="AppUpdate.phase !== 'closing'"
  >
    <div class="flex flex-col gap-3" aria-live="polite">
      <strong v-if="AppUpdate.version">FlyEnv {{ AppUpdate.version }}</strong>
      <p v-if="AppUpdate.phase !== 'idle' && status">{{ status }}</p>
      <el-progress
        v-if="AppUpdate.phase === 'downloading' || AppUpdate.phase === 'verifying'"
        :percentage="AppUpdate.percent"
        :indeterminate="AppUpdate.phase === 'verifying'"
      />
      <el-alert
        v-if="AppUpdate.error"
        :title="I18nT('update.update-error-message')"
        :description="AppUpdate.error"
        type="error"
        :closable="false"
      />
    </div>

    <template #footer>
      <el-button v-if="AppUpdate.phase !== 'closing'" @click="AppUpdate.visible = false">
        {{ I18nT('update.dismiss') }}
      </el-button>
      <el-button v-if="AppUpdate.phase === 'available'" text @click="showReleaseNotes">
        {{ I18nT('update.view-update-log') }}
      </el-button>
      <el-button v-if="AppUpdate.phase === 'idle'" type="primary" @click="AppUpdate.check()">
        {{ I18nT('update.checkForUpdates') }}
      </el-button>
      <el-button
        v-if="AppUpdate.phase === 'available'"
        type="primary"
        @click="AppUpdate.download()"
      >
        {{ I18nT('update.download-new-version') }}
      </el-button>
      <el-button v-if="AppUpdate.phase === 'ready'" type="primary" @click="AppUpdate.install()">
        {{ I18nT('update.installUpdate') }}
      </el-button>
    </template>
  </el-dialog>
</template>

<script lang="ts" setup>
  import { computed } from 'vue'
  import { I18nT } from '@lang/index'
  import { shell } from '@/util/NodeFn'
  import { AppUpdate } from './AppUpdate'

  const statusKeys = {
    idle: '',
    checking: 'update.checking',
    current: 'update.update-not-available-message',
    available: 'update.update-available-message',
    downloading: 'update.downloading',
    verifying: 'update.verifying',
    ready: 'update.verified',
    confirming: 'update.closeToInstall',
    closing: 'update.closing'
  }
  const status = computed(() => {
    const key = statusKeys[AppUpdate.phase]
    return key ? I18nT(key) : ''
  })

  const showReleaseNotes = () => {
    shell.openExternal(`https://github.com/wkongxiaojie/FlyEnv/releases/tag/v${AppUpdate.version}`)
  }
</script>
